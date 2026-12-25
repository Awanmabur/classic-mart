import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.PRIVILEGED_MFA_REQUIRED = 'false';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
process.env.MAIL_MODE = 'smtp';
Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_USER: 'fixture', SMTP_PASSWORD: 'fixture', SMTP_FROM: 'fixture@example.com' });
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const csrf = html => html.match(/name="_csrf"[^>]*value="([^"]+)"/)[1];
const suffix = crypto.randomBytes(6).toString('hex');
let sequence = 0;
const person = () => ({ name: 'Grace Nakato', email: `auth-${suffix}-${++sequence}@example.com`, phoneCountry: 'UG',
  phone: '07' + crypto.randomInt(10000000, 99999999), password: 'river stones at dusk', confirmPassword: 'river stones at dusk', acceptTerms: 'on' });
async function submit(agent, page, path, fields) {
  const form = await agent.get(page).expect(200);
  return agent.post(path).type('form').send({ ...fields, _csrf: csrf(form.text) });
}
async function start(t, name) {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  await mongoose.connect(uri, { dbName: `classicmart_${name}_test_${suffix}` });
  t.after(async () => { try { await mongoose.connection.dropDatabase(); } finally { await mongoose.disconnect(); } });
  const { createApp } = await import('../src/app.js');
  const models = await import('../src/models/index.js');
  await Promise.all([models.User.init(), models.VerificationToken.init()]);
  await models.CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
  return { app: createApp(null), models };
}

test('an email outage does not strand a new account', { skip: !uri, timeout: 60_000 }, async t => {
  const { app, models } = await start(t, 'auth_mail_outage');
  const agent = request.agent(app), shopper = person();
  assert.equal((await submit(agent, '/signup', '/signup', shopper)).headers.location, '/verify-email');
  assert.match((await agent.get('/verify-email').expect(200)).text, /could not send the email code/);
  assert.equal(await models.VerificationToken.countDocuments({ consumedAt: null }), 0);
  const resend = await submit(agent, '/verify-email', '/verify-email/resend', {});
  assert.equal(resend.status, 503);
  assert.match(resend.text, /Email delivery failed[\s\S]*Send a New Code/);
  const correct = person().email;
  assert.equal((await submit(agent, '/verify-email', '/verify-email/change', { email: correct })).headers.location, '/verify-email');
  assert.ok(await models.User.exists({ emailNormalized: correct }));
  const forgot = await submit(request.agent(app), '/forgot-password', '/forgot-password', { identity: correct });
  assert.equal(forgot.status, 503);
  assert.match(forgot.text, /id="forgotPasswordForm"/);
});
