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
process.env.MAIL_MODE = 'log';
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

test('people can sign up, recover and return without dead ends', { skip: !uri, timeout: 120_000 }, async t => {
  const { app, models } = await start(t, 'auth_flows');
  const { User, SecurityEvent, IpBlock, VerificationToken } = models;

  await t.test('form mistakes are explained in plain words', async () => {
    const agent = request.agent(app);
    for (const [change, message] of [
      [{ acceptTerms: undefined }, /Accept the Terms of Service/], [{ email: 'nope' }, /Enter a valid email address/],
      [{ phone: '0772' }, /Enter your full phone number/], [{ confirmPassword: 'different words entirely' }, /Passwords do not match/],
    ]) {
      const page = await submit(agent, '/signup', '/signup', { ...person(), ...change });
      assert.equal(page.status, 422);
      assert.match(page.text, message);
      assert.match(page.text, /value="Grace Nakato"/);
      assert.doesNotMatch(page.text, /Invalid (input|string)|invalid_format|expected/);
    }
    const login = await submit(agent, '/login', '/login', { email: 'nope', password: 'x' });
    assert.equal(login.status, 422);
    assert.match(login.text, /Enter a valid email address/);
    assert.doesNotMatch(login.text, /invalid_format/);
    const forgot = await submit(agent, '/forgot-password', '/forgot-password', { identity: '' });
    assert.equal(forgot.status, 422);
    assert.match(forgot.text, /id="forgotPasswordForm"/);
  });

  await t.test('a passphrase, a spaced code and a corrected email address all work', async () => {
    const agent = request.agent(app), taken = person(), shopper = person(), correct = person().email;
    assert.equal((await submit(request.agent(app), '/signup', '/signup', taken)).headers.location, '/verify-email');
    assert.equal((await submit(agent, '/signup', '/signup', shopper)).headers.location, '/verify-email');
    const first = (await agent.get('/verify-email')).text.match(/verification code: (\d{6})/)[1];
    const early = await submit(agent, '/verify-email', '/verify-email/resend', {});
    assert.equal(early.status, 429);
    assert.match(early.text, /Wait one minute[\s\S]*name="code"|name="code"[\s\S]*Wait one minute/);
    const duplicate = await submit(agent, '/verify-email', '/verify-email/change', { email: taken.email });
    assert.equal(duplicate.status, 409);
    assert.equal((await submit(agent, '/verify-email', '/verify-email/change', { email: correct })).headers.location, '/verify-email');
    const page = await agent.get('/verify-email').expect(200);
    const code = page.text.match(/verification code: (\d{6})/)[1];
    assert.equal((await submit(agent, '/verify-email', '/verify-email', { code: first })).status, 422, 'the code for the wrong address is dead');
    assert.equal((await submit(agent, '/verify-email', '/verify-email', { code: `${code.slice(0, 3)} ${code.slice(3)}` })).headers.location, '/onboarding');
    const user = await User.findOne({ emailNormalized: correct });
    assert.ok(user.emailVerifiedAt);
    await submit(agent, '/onboarding', '/verify-email/change', { email: person().email });
    assert.equal((await User.findById(user._id)).email, correct, 'a verified address cannot be replaced here');
  });

  await t.test('password reset accepts the number as people dial it and signs in with the new password', async () => {
    const shopper = person();
    await submit(request.agent(app), '/signup', '/signup', shopper);
    const national = shopper.phone.slice(1);
    let password = shopper.password;
    for (const [index, identity] of [shopper.phone, `256${national}`, `+256 ${national}`, shopper.email.toUpperCase()].entries()) {
      const agent = request.agent(app);
      assert.equal((await submit(agent, '/forgot-password', '/forgot-password', { identity })).headers.location, '/reset-password');
      const page = await agent.get('/reset-password').expect(200);
      const code = page.text.match(/reset code: (\d{6})/)?.[1];
      assert.ok(code, `no code for ${identity}`);
      password = `quiet lantern field ${['north', 'south', 'east', 'west'][index]}`;
      const weak = await submit(agent, '/reset-password', '/reset-password', { code, password: 'password2026!', confirmPassword: 'password2026!' });
      assert.match(weak.text, /too common/);
      assert.equal((await submit(agent, '/reset-password', '/reset-password', { code, password, confirmPassword: password })).headers.location, '/login');
      assert.equal((await submit(agent, '/login', '/login', { email: shopper.email, password })).headers.location, '/verify-email');
      await VerificationToken.deleteMany({ purpose: 'password_reset' });
    }
  });

  await t.test('a reset request says the same for known and unknown accounts', async () => {
    const shopper = person();
    await submit(request.agent(app), '/signup', '/signup', shopper);
    const words = async identity => {
      const agent = request.agent(app);
      await submit(agent, '/forgot-password', '/forgot-password', { identity });
      return (await agent.get('/reset-password').expect(200)).text.match(/id="authMessage"[^>]*>([\s\S]*?)<\/p>/)[1].replace(/Development reset code: \d{6}/, '');
    };
    await words(shopper.phone); // The next request inside a minute reuses this code.
    assert.equal(await words(shopper.phone), await words('0700000001'));
    assert.doesNotMatch(await words(shopper.phone), /@/);
  });

  await t.test('an expired form reopens, and a sign-in ended elsewhere leaves a working login form', async () => {
    const agent = request.agent(app), shopper = person();
    const expired = await agent.post('/login').type('form').send({ email: shopper.email, password: shopper.password, next: '/orders', _csrf: 'old' }).expect(303);
    assert.equal(expired.headers.location, '/login?next=%2Forders');
    assert.match((await agent.get('/login')).text, /open too long/);
    await submit(agent, '/signup', '/signup', shopper);
    await User.updateOne({ emailNormalized: shopper.email }, { $inc: { 'security.tokenVersion': 1 } });
    assert.equal((await submit(agent, '/login', '/login', { email: shopper.email, password: shopper.password })).headers.location, '/verify-email');
  });

  await t.test('forgetting a password never shuts the network out of the site', async () => {
    const shopper = person();
    await submit(request.agent(app), '/signup', '/signup', shopper);
    const agent = request.agent(app);
    for (let attempt = 0; attempt < 5; attempt += 1) assert.equal((await submit(agent, '/login', '/login', { email: shopper.email, password: 'wrong' })).status, 401);
    let page;
    for (let attempt = 0; attempt < 35; attempt += 1) page = await submit(agent, '/login', '/login', { email: shopper.email, password: 'wrong' });
    assert.equal(page.status, 429);
    assert.match(page.text, /Too many attempts/);
    assert.match(page.text, /id="signInForm"/);
    for (let wait = 0; wait < 50 && await SecurityEvent.countDocuments({ type: 'identity.form_failure', statusCode: 429 }) < 30; wait += 1) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(await SecurityEvent.countDocuments({ type: 'identity.form_failure' }) >= 30, 'failures stay on record');
    assert.equal(await IpBlock.countDocuments(), 0);
    await agent.get('/forgot-password').expect(200);
    assert.equal((await submit(agent, '/forgot-password', '/forgot-password', { identity: shopper.email })).headers.location, '/reset-password');
  });
});
