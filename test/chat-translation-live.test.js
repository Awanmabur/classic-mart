import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';

// A stand-in AI provider on loopback: it "translates" by tagging the text with
// the requested language, so every answer can be checked exactly.
const providerCalls = [];
let providerMode = 'ok';
const provider = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    providerCalls.push({ path: req.url, body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/moderations') return res.end(JSON.stringify({ results: [{ flagged: false, categories: {} }] }));
    if (providerMode === 'down') { res.statusCode = 503; return res.end(JSON.stringify({ error: { message: 'down' } })); }
    const input = JSON.parse(body.input);
    const value = providerMode === 'same' ? { text: input.message, alreadyInTarget: true } : { text: `[${input.requestedLanguage}] ${input.message}`, alreadyInTarget: false };
    return res.end(JSON.stringify({ output_text: JSON.stringify(value), usage: { input_tokens: 20, output_tokens: 10 } }));
  });
});
const translations = () => providerCalls.filter(call => call.path === '/v1/responses');

const suffix = crypto.randomBytes(8).toString('hex');
process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.PRIVILEGED_MFA_REQUIRED = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
process.env.AI_PROVIDER = 'openai';
process.env.AI_API_KEY = 'x'.repeat(16);
process.env.AI_CHAT_MODEL = 'loopback-chat';
process.env.AI_MODERATION_MODEL = 'loopback-moderation';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const csrf = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

test('chat with sellers, translated: each side reads the other in its own language', { skip: !uri, timeout: 180_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  // The stand-in provider only runs while this test does, so a skipped run exits at once.
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  process.env.AI_BASE_URL = `http://127.0.0.1:${provider.address().port}`;
  await mongoose.connect(uri, { dbName: `classicmart_chat_translation_test_${suffix}` });
  const transports = [];
  try {
    const { createApp } = await import('../src/app.js');
    const { User, Store, CountrySetting, SellerContactRequest, PrivacyRequest, AiUsage } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { pendingMfaEnrollment, totpCode } = await import('../src/services/mfa.js');
    const { writerLanguage } = await import('../src/services/chat-language.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
    const app = createApp(null);
    const password = `Chat-${suffix}A1!`;
    let sequence = 0;
    async function actor(role) {
      const index = sequence++, email = `chat-${suffix}-${index}@example.com`, phone = '+2567' + crypto.randomInt(10000000, 99999999);
      const user = await User.create({ publicId: `usr_chat_${suffix}_${index}`, name: `Chat User ${index}`, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash: await hashPassword(password), role, country: 'UG', currency: 'UGX', emailVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
        consents: { terms: true, privacy: true, recordedAt: new Date() } });
      const transport = new http.Agent({ localAddress: `127.0.0.${index + 2}`, keepAlive: false });
      transports.push(transport);
      const agent = request.agent(app).use(req => req.agent(transport));
      const login = await agent.get('/login').expect(200);
      await agent.post('/login').type('form').send({ email, password, _csrf: csrf(login.text) }).expect(302);
      if (role === 'seller') {
        const security = await agent.get('/account/security').expect(200);
        await agent.post('/account/mfa/begin').type('form').send({ currentPassword: password, _csrf: csrf(security.text) }).expect(302);
        const pending = await pendingMfaEnrollment(user._id);
        await agent.post('/account/mfa/confirm').type('form').send({ code: totpCode(pending.secret), _csrf: csrf((await agent.get('/account/security')).text) }).expect(302);
      }
      return { user: await User.findById(user._id), agent };
    }
    const seller = await actor('seller');
    // The first visit to the seller workspace opens the seller's store.
    await seller.agent.get('/seller/messages').expect(200);
    const store = await Store.findOneAndUpdate({ ownerUserId: seller.user._id }, { $set: { status: 'verified' } }, { new: true });
    assert.ok(store);
    const shopper = await actor('customer');
    const stranger = await actor('customer');
    const thread = await SellerContactRequest.create({ publicId: `contact_chat_${suffix}`, customerUserId: shopper.user._id, storeId: store._id, country: 'UG',
      subject: 'Shoes', message: 'Olina engatto za sayizi 42?', lang: 'lg' });
    const token = async agent => csrf((await agent.get('/account/messages').expect(200)).text);
    const translate = async (agent, body, status = 200) => (await agent.post(`/api/v1/messages/${thread.publicId}/translate`)
      .set('x-csrf-token', await token(agent)).set('Accept', 'application/json').send(body).expect(status)).body;

    await t.test('the writer\'s language comes from the reply form, then the site language cookie', () => {
      assert.equal(writerLanguage({ body: { lang: 'sw' }, headers: { cookie: 'cm_lang=fr' } }), 'sw');
      assert.equal(writerLanguage({ body: {}, headers: { cookie: 'other=1; cm_lang=fr' } }), 'fr');
      assert.equal(writerLanguage({ body: { lang: 'xx' }, headers: { cookie: 'cm_lang=de' } }), '');
      assert.equal(writerLanguage({ body: {}, headers: {} }), '');
    });

    await t.test('the seller reads the shopper\'s Luganda message in English, made once and then kept', async () => {
      const page = await seller.agent.get(`/seller/messages?thread=${thread.publicId}`).expect(200);
      assert.match(page.text, /data-chat-message data-thread="contact_chat_[0-9a-f]+" data-index="0" data-lang="lg" data-mine="false"/);
      assert.match(page.text, /<span data-chat-text translate="no">Olina engatto za sayizi 42\?<\/span>/);
      assert.match(page.text, /\/chat-translate\.js/);
      assert.match(page.text, /name="lang" value="" data-chat-lang/);
      const first = await translate(seller.agent, { index: 0, to: 'en' });
      assert.deepEqual(first, { text: '[English] Olina engatto za sayizi 42?', translated: true, from: 'lg', fromName: 'Luganda', to: 'en', toName: 'English' });
      assert.equal(translations().length, 1);
      const call = translations()[0].body;
      assert.equal(call.model, 'loopback-chat');
      assert.match(call.instructions, /Keep names, numbers, prices/);
      assert.equal(JSON.parse(call.input).writerAppLanguage, 'Luganda');
      const again = await translate(seller.agent, { index: 0, to: 'en' });
      assert.equal(again.text, first.text);
      assert.equal(translations().length, 1, 'the kept translation is used');
      const saved = await SellerContactRequest.findById(thread._id).lean();
      assert.deepEqual(saved.translations.map(row => [row.lang, row.body]), [['en', '[English] Olina engatto za sayizi 42?']]);
      assert.equal(saved.message, 'Olina engatto za sayizi 42?', 'the original is never changed');
      assert.equal(await AiUsage.countDocuments({ feature: 'chat_translation', actorUserId: seller.user._id, outcome: 'success' }), 1);
    });

    await t.test('replies record the language each side wrote in', async () => {
      const page = await seller.agent.get(`/seller/messages?thread=${thread.publicId}`).expect(200);
      const version = page.text.match(/name="version" value="(\d+)"/)[1];
      await seller.agent.post(`/seller/messages/${thread.publicId}/reply`).type('form')
        .send({ _csrf: csrf(page.text), version, message: 'Yes, size 42 is in stock in black.', lang: 'en' }).expect(302);
      await shopper.agent.post(`/account/messages/${thread.publicId}/reply`).type('form').set('Cookie', 'cm_lang=lg')
        .send({ _csrf: await token(shopper.agent), message: 'Weebale nnyo!' }).expect(302);
      const saved = await SellerContactRequest.findById(thread._id).lean();
      assert.deepEqual(saved.replies.map(reply => [reply.sender, reply.lang]), [['seller', 'en'], ['customer', 'lg']]);
      const mine = await shopper.agent.get('/account/messages').expect(200);
      assert.match(mine.text, /data-index="1" data-lang="en" data-mine="false"><strong>Seller:<\/strong> <span data-chat-text translate="no">Yes, size 42 is in stock in black\.<\/span>/);
      assert.match(mine.text, /data-index="2" data-lang="lg" data-mine="true">/);
      assert.match(mine.text, /Write in your own language\. The seller reads it in theirs\./);
      assert.match(mine.text, /\/chat-translate\.js/);
    });

    await t.test('the shopper reads the seller\'s English reply in Luganda; their own language needs no translation', async () => {
      const reply = await translate(shopper.agent, { index: 1, to: 'lg' });
      assert.equal(reply.text, '[Luganda] Yes, size 42 is in stock in black.');
      assert.equal(reply.fromName, 'English');
      const before = translations().length;
      const own = await translate(shopper.agent, { index: 2, to: 'lg' });
      assert.deepEqual([own.text, own.translated], ['Weebale nnyo!', false]);
      assert.equal(translations().length, before, 'no AI call for a message already in the reader\'s language');
    });

    await t.test('a message already in the reader\'s language is kept as written', async () => {
      providerMode = 'same';
      const result = await translate(shopper.agent, { index: 1, to: 'fr' });
      assert.deepEqual([result.text, result.translated], ['Yes, size 42 is in stock in black.', false]);
      providerMode = 'ok';
    });

    await t.test('when the AI service is down nothing is kept and the page shows the original', async () => {
      providerMode = 'down';
      const failed = await translate(seller.agent, { index: 2, to: 'ar' }, 503);
      assert.equal(failed.error.code, 'AI_PROVIDER_ERROR');
      providerMode = 'ok';
      const saved = await SellerContactRequest.findById(thread._id).lean();
      assert.deepEqual(saved.replies[1].translations, []);
    });

    await t.test('only the two sides of the conversation can ask, and only for real messages', async () => {
      const hidden = await translate(stranger.agent, { index: 0, to: 'en' }, 404);
      assert.equal(hidden.error.code, 'CONTACT_NOT_FOUND');
      await request(app).post(`/api/v1/messages/${thread.publicId}/translate`).set('Accept', 'application/json').send({ index: 0, to: 'en' }).expect(403);
      assert.equal((await translate(shopper.agent, { index: 9, to: 'en' }, 404)).error.code, 'MESSAGE_NOT_FOUND');
      await translate(shopper.agent, { index: 1, to: 'de' }, 422);
      await translate(shopper.agent, { index: -1, to: 'en' }, 422);
    });

    await t.test('a writer who restricted optional processing keeps their words out of AI', async () => {
      await PrivacyRequest.create({ publicId: `prv_chat_${suffix}`, userId: shopper.user._id, userPublicId: shopper.user.publicId, country: 'UG', type: 'restriction',
        identityVerifiedAt: new Date(), restrictionActive: true, details: 'Restrict optional processing.' });
      const before = translations().length;
      const blocked = await translate(seller.agent, { index: 2, to: 'fr' }, 409);
      assert.equal(blocked.error.code, 'TRANSLATION_NOT_ALLOWED');
      assert.equal(translations().length, before);
      // Translations made before the restriction are not shown either.
      assert.equal((await translate(seller.agent, { index: 0, to: 'en' }, 409)).error.code, 'TRANSLATION_NOT_ALLOWED');
      // The shopper can still read the seller's reply that was already translated for them,
      // but nothing new is sent to AI on their behalf.
      assert.equal((await translate(shopper.agent, { index: 1, to: 'lg' })).text, '[Luganda] Yes, size 42 is in stock in black.');
      assert.equal((await translate(shopper.agent, { index: 1, to: 'sw' }, 403)).error.code, 'PRIVACY_PROCESSING_RESTRICTED');
      assert.equal(translations().length, before);
    });
  } finally {
    transports.forEach(transport => transport.destroy());
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    provider.close();
  }
});
