import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.DATA_ENCRYPTION_KEY ||= crypto.randomBytes(32).toString('hex');

const b64 = value => Buffer.from(value).toString('base64url');
const unb64 = value => Buffer.from(value, 'base64url');

// What a browser does with the message: RFC 8291 decryption with its own key.
function decryptAsBrowser(body, browser, authSecret) {
  const salt = body.subarray(0, 16), recordSize = body.readUInt32BE(16), keyLength = body[20];
  const serverKey = body.subarray(21, 21 + keyLength), data = body.subarray(21 + keyLength);
  assert.equal(recordSize, 4096);
  const shared = browser.computeSecret(serverKey);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), serverKey]), 32));
  const key = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2, 'a single, final record');
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

test('phone alert encryption matches the RFC 8291 worked example byte for byte', async () => {
  const { encryptPushMessage } = await import('../src/services/web-push.js');
  const server = crypto.createECDH('prime256v1');
  server.setPrivateKey(unb64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  const body = encryptPushMessage(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    'When I grow up, I want to be a watermelon',
    { salt: unb64('DGv6ra1nlYgDCS1FRnbzlw'), serverECDH: server },
  );
  assert.equal(b64(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');

  // A fresh message decrypts with the browser's private key, and only with it.
  const browser = crypto.createECDH('prime256v1');
  browser.generateKeys();
  const auth = crypto.randomBytes(16);
  const fresh = encryptPushMessage({ p256dh: b64(browser.getPublicKey()), auth: b64(auth) }, 'Oda yako iko njiani');
  assert.equal(decryptAsBrowser(fresh, browser, auth), 'Oda yako iko njiani');
  assert.throws(() => decryptAsBrowser(fresh, browser, crypto.randomBytes(16)));
  assert.throws(() => encryptPushMessage({ p256dh: b64(browser.getPublicKey()), auth: b64(auth) }, 'x'.repeat(4000)), error => error.code === 'WEB_PUSH_PAYLOAD_TOO_LARGE');
  assert.throws(() => encryptPushMessage({ p256dh: 'short', auth: b64(auth) }, 'hi'), error => error.code === 'WEB_PUSH_SUBSCRIPTION_INVALID');
});

test('the server signs each push request with its own key (RFC 8292)', async () => {
  const { generateVapidKeys, vapidAuthorization } = await import('../src/services/web-push.js');
  const generated = generateVapidKeys();
  assert.equal(unb64(generated.publicKey).length, 65);
  assert.equal(unb64(generated.privateKey).length, 32);
  const raw = unb64(generated.publicKey);
  const jwk = { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) };
  const keys = { publicKey: generated.publicKey, privateKey: crypto.createPrivateKey({ key: { ...jwk, d: generated.privateKey }, format: 'jwk' }) };
  const now = Date.parse('2026-12-22T10:00:00Z');
  const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc123', keys, { subject: 'mailto:alerts@classic-mart.com', now });
  const [, token, key] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, generated.publicKey);
  const [head, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(unb64(head)), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(unb64(claims)), { aud: 'https://fcm.googleapis.com', exp: now / 1000 + 12 * 3600, sub: 'mailto:alerts@classic-mart.com' });
  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  assert.equal(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, unb64(signature)), true);
});

test('alerts only go to the push services browsers really use', async () => {
  const { pushEndpointAllowed } = await import('../src/services/web-push.js');
  for (const endpoint of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QGx', 'https://wns2-par02p.notify.windows.com/w/?token=abc']) assert.equal(pushEndpointAllowed(endpoint), true, endpoint);
  for (const endpoint of ['http://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com:8443/x', 'https://user:pw@fcm.googleapis.com/x',
    'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://evil.example/fcm.googleapis.com', 'not a url', '',
    `https://fcm.googleapis.com/${'a'.repeat(1000)}`]) assert.equal(pushEndpointAllowed(endpoint), false, endpoint);
});

test('a phone alert is sent in the language the phone chose, and a dropped phone is reported as gone', async () => {
  const { deliverWebPush, generateVapidKeys } = await import('../src/services/web-push.js');
  const { encryptSensitive } = await import('../src/core/sensitive.js');
  const { translateSiteText } = await import('../src/i18n/site-language.js');
  const generated = generateVapidKeys();
  const raw = unb64(generated.publicKey);
  const keys = { publicKey: generated.publicKey, privateKey: crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)), d: generated.privateKey }, format: 'jwk' }) };
  const browser = crypto.createECDH('prime256v1');
  browser.generateKeys();
  const auth = crypto.randomBytes(16);
  const endpoint = 'https://fcm.googleapis.com/fcm/send/device-1';
  const device = { language: 'sw', subscriptionEncrypted: encryptSensitive(JSON.stringify({ endpoint, keys: { p256dh: b64(browser.getPublicKey()), auth: b64(auth) } })) };
  const payload = { title: 'Your order is on the way', body: 'Your parcel is on its way. Keep your phone near you for the rider.', url: '/track-order?order=ord_abc', tag: 'order-ord_abc', notificationCategory: 'orders' };
  let seen = null;
  const outcome = await deliverWebPush(device, payload, { keys, fetchImpl: async (url, init) => { seen = { url, init }; return new Response(null, { status: 201 }); } });
  assert.equal(outcome, 'sent');
  assert.equal(seen.url, endpoint);
  assert.equal(seen.init.redirect, 'error');
  assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(seen.init.headers.Urgency, 'high');
  assert.equal(seen.init.headers.Topic, 'order-ord_abc');
  assert.match(seen.init.headers.Authorization, /^vapid t=.+, k=/);
  const message = JSON.parse(decryptAsBrowser(seen.init.body, browser, auth));
  assert.deepEqual(message, { title: 'Oda yako iko njiani', body: 'Kifurushi chako kiko njiani. Weka simu yako karibu kwa ajili ya msafirishaji.', deepLink: '/track-order?order=ord_abc', tag: 'order-ord_abc', lang: 'sw' });
  assert.equal(translateSiteText('fr', 'Price drop: Pishori Rice 5kg'), 'Baisse de prix : Pishori Rice 5kg');
  assert.equal(translateSiteText('ar', 'Your order was delivered'), 'تم تسليم طلبك');
  assert.equal(translateSiteText('en', 'Your order was delivered'), 'Your order was delivered');

  for (const [status, expected] of [[410, 'gone'], [404, 'gone'], [413, 'rejected'], [403, 'rejected']]) {
    assert.equal(await deliverWebPush(device, payload, { keys, fetchImpl: async () => new Response(null, { status }) }), expected, String(status));
  }
  await assert.rejects(deliverWebPush(device, payload, { keys, fetchImpl: async () => new Response(null, { status: 503 }) }), /503/);
  const elsewhere = { language: 'en', subscriptionEncrypted: encryptSensitive(JSON.stringify({ endpoint: 'https://evil.example/x', keys: { p256dh: b64(browser.getPublicKey()), auth: b64(auth) } })) };
  assert.equal(await deliverWebPush(elsewhere, payload, { keys, fetchImpl: async () => assert.fail('never posts to an unknown host') }), 'gone');
});
