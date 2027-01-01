import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.PRIVILEGED_MFA_REQUIRED = 'true';
process.env.MFA_PAUSED = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const csrf = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

test('paused MFA signs people in with a password but never leaves a verified session behind', { skip: !uri, timeout: 90_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  const suffix = crypto.randomBytes(6).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_mfa_paused_test_${suffix}` });
  t.after(async () => { try { await mongoose.connection.dropDatabase(); } finally { await mongoose.disconnect(); } });
  const { createApp } = await import('../src/app.js');
  const { User, PlatformGrant, CountrySetting, SecurityEvent } = await import('../src/models/index.js');
  const { hashPassword } = await import('../src/core/crypto.js');
  const { enrollFixtureTotp } = await import('./helpers/mfa-fixtures.js');
  const { requireSuperAdminStepUp } = await import('../src/services/super-admin-access.js');
  const { strongSessionMethod } = await import('../src/services/mfa-assurance.js');
  await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
  const password = `Paused-${suffix}-A1!`, passwordHash = await hashPassword(password);
  async function account(index, role, managed) {
    const email = `paused-${suffix}-${index}@example.com`, phone = `+25670000000${index}`;
    const user = await User.create({ publicId: `usr_paused_${suffix}_${index}`, name: 'Paused fixture', email, emailNormalized: email, phone, phoneNormalized: phone,
      passwordHash, role, status: 'active', country: 'UG', currency: 'UGX', locale: 'en-UG', emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(),
      onboardingCompletedAt: new Date(), ...(managed ? { platformAccessManagedAt: new Date() } : {}), consents: { terms: true, privacy: true, recordedAt: new Date() } });
    if (managed) await PlatformGrant.create({ publicId: `pgr_paused_${suffix}_${index}`, userId: user._id, role, operationalCountries: ['*'],
      startsAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 86_400_000), status: 'active', reason: 'Isolated paused MFA verification.',
      approvalPublicId: `apr_paused_${suffix}_${index}`, approvedByUserId: new mongoose.Types.ObjectId() });
    return user;
  }
  const app = createApp(null);
  async function signIn(user, attempt = password) {
    const client = request.agent(app), form = await client.get('/login').expect(200);
    return { client, response: await client.post('/login').type('form').send({ email: user.email, password: attempt, _csrf: csrf(form.text) }) };
  }

  const enrolled = await account(1, 'super_admin', true), fresh = await account(2, 'super_admin', true), customer = await account(3, 'customer', false);
  await enrollFixtureTotp(enrolled, password);
  for (const user of [enrolled, fresh]) {
    const { client, response } = await signIn(user);
    assert.equal(response.status, 302);
    assert.notEqual(response.headers.location, '/mfa');
    await client.get('/super/overview?country=UG').expect(200);
  }
  assert.equal((await User.findById(enrolled._id)).security.mfaEnabled, true, 'the saved factor is kept');
  assert.equal((await signIn(enrolled, 'wrong password')).response.status, 401, 'the password is still required');
  await (await signIn(customer)).client.get('/super/overview').expect(403);
  await requireSuperAdminStepUp({ session: {} });
  assert.equal(strongSessionMethod({ session: { mfaVerifiedMethod: 'paused' } }), false, 'no proof once MFA is back on');
  assert.equal(await SecurityEvent.countDocuments({ type: 'mfa.challenge_started' }), 0);
});
