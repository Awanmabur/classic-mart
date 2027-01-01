import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

const b64 = value => Buffer.from(value).toString('base64url');

// A pretend phone: its own key pair, as a browser makes when alerts are turned on.
function phone(name) {
  const keys = crypto.createECDH('prime256v1');
  keys.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    keys, auth, endpoint: `https://fcm.googleapis.com/fcm/send/${name}-${crypto.randomBytes(6).toString('hex')}`,
    subscription() { return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: b64(keys.getPublicKey()), auth: b64(auth) } }; },
    read(body) {
      const salt = body.subarray(0, 16), length = body[20], serverKey = body.subarray(21, 21 + length), data = body.subarray(21 + length);
      const ikm = Buffer.from(crypto.hkdfSync('sha256', keys.computeSecret(serverKey), auth, Buffer.concat([Buffer.from('WebPush: info\0'), keys.getPublicKey(), serverKey]), 32));
      const decipher = crypto.createDecipheriv('aes-128-gcm', Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)),
        Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)));
      decipher.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
      return JSON.parse(plain.subarray(0, -1).toString('utf8'));
    },
  };
}

test('phone alerts: guests and accounts turn them on, orders and price drops reach the right phones in their language', { skip: !uri, timeout: 120_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_web_push_test_${suffix}` });
  try {
    const models = await import('../src/models/index.js');
    const { User, CountrySetting, Store, Category, Product, ProductVariant, Warehouse, StockItem, Order, Notification, OutboxEvent, WebPushSubscription, WebPushKey, GuestProductAlert } = models;
    const webPush = await import('../src/services/web-push.js');
    const { subscribeWebPush, queueWebPush, processWebPushOutbox, alertOrderProgress, webPushDeviceStatus, unsubscribeWebPush, resetVapidKeyCache } = webPush;
    const { createGuestAlert, evaluateGuestProductAlerts } = await import('../src/services/guest-alerts.js');
    const { queuePushNotification } = await import('../src/services/stage11.js');
    const { createApp } = await import('../src/app.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const now = new Date();
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' });
    let sequence = 0;
    async function customer(name, notifications = {}) {
      const number = ++sequence, email = `webpush-${suffix}-${number}@example.com`, phoneNumber = `+25672${String(number).padStart(7, '0')}`;
      return User.create({ publicId: `usr_webpush_${suffix}_${number}`, name, email, emailNormalized: email, phone: phoneNumber, phoneNormalized: phoneNumber,
        passwordHash: 'unused', role: 'customer', country: 'UG', currency: 'UGX', locale: 'en-UG', emailVerifiedAt: now, phoneVerifiedAt: now,
        onboardingCompletedAt: now, consents: { terms: true, privacy: true, recordedAt: now }, preferences: { notifications } });
    }
    const shopper = await customer('Amina Buyer'), quiet = await customer('Quiet Buyer', { orders: false, push: false });
    let orderNumber = 0;
    async function order(user, sessionKey) {
      orderNumber += 1;
      const doc = { publicId: `ord_webpush_${suffix}_${orderNumber}`, sessionKey, idempotencyKey: `idem_${suffix}_${orderNumber}`, userId: user?._id || null, country: 'UG',
        paymentState: 'paid', status: 'paid', createdAt: now, updatedAt: now, totals: { currency: 'UGX', totalMinor: 1 }, items: [] };
      await Order.collection.insertOne(doc);
      return Order.findOne({ publicId: doc.publicId }).lean();
    }
    const guestOrder = await order(null, 'ses_guest_phone'), shopperOrder = await order(shopper, 'ses_shopper'), quietOrder = await order(quiet, 'ses_quiet');

    // Turning alerts on: the key and a CSRF token come first, and only real push services are accepted.
    const app = createApp();
    const guest = request.agent(app);
    const key = await guest.get('/api/v1/web-push/key').expect(200);
    assert.equal(Buffer.from(key.body.publicKey, 'base64url').length, 65);
    assert.equal(key.body.signedIn, false);
    assert.equal(await WebPushKey.countDocuments(), 1, 'the server made and stored its own key pair');
    assert.doesNotMatch(JSON.stringify(await WebPushKey.findOne().select('+privateKeyEncrypted').lean()), /"d"/);
    resetVapidKeyCache();
    assert.equal((await guest.get('/api/v1/web-push/key').expect(200)).body.publicKey, key.body.publicKey, 'the same key after a restart');
    const send = (path, body, token = key.body.csrfToken) => guest.post(path).set('Accept', 'application/json').set('x-csrf-token', token).send(body);
    const guestPhone = phone('guest');
    await guest.post('/api/v1/web-push/subscriptions').set('Accept', 'application/json').send({ subscription: guestPhone.subscription() }).expect(403);
    assert.equal((await send('/api/v1/web-push/subscriptions', { subscription: { ...guestPhone.subscription(), endpoint: 'https://evil.example/push' } })).status, 422);
    assert.equal((await send('/api/v1/web-push/subscriptions', { subscription: { ...guestPhone.subscription(), keys: { p256dh: b64(Buffer.alloc(65, 4)), auth: b64(guestPhone.auth) } } })).status, 422, 'a key that is not on the curve');
    assert.equal((await send('/api/v1/web-push/subscriptions', { subscription: guestPhone.subscription(), orderId: shopperOrder.publicId })).status, 404, 'a stranger cannot follow someone else\'s order');
    const created = await send('/api/v1/web-push/subscriptions', { subscription: guestPhone.subscription(), language: 'sw' }).expect(201);
    assert.deepEqual({ ...created.body, id: undefined }, { id: undefined, account: false, orders: 0, language: 'sw' });
    const stored = await WebPushSubscription.findOne({ publicId: created.body.id }).select('+subscriptionEncrypted').lean();
    assert.doesNotMatch(stored.subscriptionEncrypted, /fcm\.googleapis/, 'the device address is stored encrypted');
    assert.equal(stored.endpointHost, 'fcm.googleapis.com');
    assert.equal((await send('/api/v1/web-push/subscriptions/status', { endpoint: guestPhone.endpoint }).expect(200)).body.active, true);
    assert.equal((await send('/api/v1/web-push/subscriptions/status', { endpoint: guestPhone.endpoint, orderId: guestOrder.publicId }).expect(200)).body.following, false);
    assert.equal((await send('/api/v1/web-push/subscriptions/status', { endpoint: 'https://fcm.googleapis.com/fcm/send/unknown' }).expect(200)).body.active, false);

    // The guest follows their own order (the checkout session owns it); the language follows the latest choice.
    const followed = await subscribeWebPush({ session: { cartKey: 'ses_guest_phone' }, country: { code: 'UG' } }, { subscription: guestPhone.subscription(), orderId: guestOrder.publicId, language: 'sw' });
    assert.equal(followed.orders, 1);
    assert.equal(followed.id, created.body.id, 'one row per phone');
    assert.equal((await send('/api/v1/web-push/subscriptions/status', { endpoint: guestPhone.endpoint, orderId: guestOrder.publicId }).expect(200)).body.following, true);
    await assert.rejects(subscribeWebPush({ session: { cartKey: 'ses_other' } }, { subscription: guestPhone.subscription(), orderId: quietOrder.publicId }), error => error.code === 'ORDER_NOT_FOUND');

    // Account phones: one that wants order alerts and one whose owner switched them off.
    const shopperPhone = phone('shopper'), quietPhone = phone('quiet');
    await subscribeWebPush({ user: { _id: shopper._id }, session: {} }, { subscription: shopperPhone.subscription(), language: 'fr' });
    await subscribeWebPush({ user: { _id: quiet._id }, session: { cartKey: 'ses_quiet' } }, { subscription: quietPhone.subscription(), orderId: quietOrder.publicId, language: 'ar' });
    assert.equal((await webPushDeviceStatus({ user: { _id: shopper._id } }, { endpoint: shopperPhone.endpoint })).account, true);
    assert.equal((await webPushDeviceStatus({ user: { _id: quiet._id } }, { endpoint: shopperPhone.endpoint })).account, false);

    // Nothing is queued when no phone asked.
    const nobody = await customer('No Phone');
    assert.equal(await queueWebPush({ userId: nobody._id, title: 'Hello', body: 'Nobody listens' }), null);
    assert.equal(await queueWebPush({ orderPublicId: 'ord_nobody_follows', title: 'Hello' }), null);

    const deliveries = [];
    const pushService = async (url, init) => { deliveries.push({ url, init }); return new Response(null, { status: 201 }); };
    const readFor = device => deliveries.filter(row => row.url === device.endpoint).map(row => device.read(row.init.body));

    // Order progress: an account notice, and alerts in each phone's own language.
    await alertOrderProgress(guestOrder._id, 'in_transit');
    await alertOrderProgress(shopperOrder._id, 'delivered');
    await alertOrderProgress(quietOrder._id, 'ready', { notify: false });
    assert.equal(await Notification.countDocuments({ userId: shopper._id, type: 'order.delivery' }), 1);
    assert.equal(await Notification.countDocuments({ userId: quiet._id }), 0, 'notify:false leaves the in-app notice to the caller');
    assert.equal(await alertOrderProgress(shopperOrder._id, 'not_a_stage'), null);
    const result = await processWebPushOutbox({ fetchImpl: pushService });
    assert.equal(result.processed, 3);
    assert.deepEqual(readFor(guestPhone), [{ title: 'Oda yako iko njiani', body: 'Kifurushi chako kiko njiani. Weka simu yako karibu kwa ajili ya msafirishaji.',
      deepLink: `/track-order?order=${guestOrder.publicId}`, tag: `order-${guestOrder.publicId}`.slice(0, 32), lang: 'sw' }]);
    assert.deepEqual(readFor(shopperPhone).map(row => [row.title, row.lang]), [['Votre commande a été livrée', 'fr']]);
    // The quiet shopper switched account alerts off, but this phone asked to follow this one order.
    assert.deepEqual(readFor(quietPhone).map(row => [row.title, row.lang]), [['تم تغليف طلبك', 'ar']]);
    assert.ok(deliveries.every(row => /^vapid t=/.test(row.init.headers.Authorization)));

    // Account alerts respect the account's choices; a phone's own order still reaches it.
    deliveries.length = 0;
    await queuePushNotification({ userId: quiet._id, category: 'orders', title: 'Your order is packed', body: 'x', deepLink: '/orders' });
    await queuePushNotification({ userId: shopper._id, category: 'wishlist', title: 'Classic Mart price alert', body: 'A product you follow has reached your price alert.', deepLink: '/open/product/prd_x' });
    await processWebPushOutbox({ fetchImpl: pushService });
    assert.equal(readFor(quietPhone).length, 0, 'switched-off account alerts are not sent');
    assert.deepEqual(readFor(shopperPhone).map(row => row.title), ['Alerte prix Classic Mart']);

    // A failing push service is retried without sending twice to phones that already got it.
    deliveries.length = 0;
    let flaky = true;
    await alertOrderProgress(shopperOrder._id, 'rescheduled');
    await subscribeWebPush({ session: { cartKey: 'ses_shopper' } }, { subscription: guestPhone.subscription(), orderId: shopperOrder.publicId });
    const unstable = async (url, init) => {
      if (url === shopperPhone.endpoint && flaky) { flaky = false; return new Response(null, { status: 503 }); }
      return pushService(url, init);
    };
    assert.equal((await processWebPushOutbox({ fetchImpl: unstable })).failed, 1);
    await OutboxEvent.updateMany({ type: 'web.push', status: 'failed' }, { $set: { availableAt: new Date(0) } });
    assert.equal((await processWebPushOutbox({ fetchImpl: unstable })).processed, 1);
    assert.equal(readFor(guestPhone).length, 1, 'the phone that got it first is not sent it again');
    assert.equal(readFor(shopperPhone).length, 1);

    // A phone the browser dropped stops getting alerts.
    deliveries.length = 0;
    await alertOrderProgress(guestOrder._id, 'delivered');
    await processWebPushOutbox({ fetchImpl: async (url, init) => (url === guestPhone.endpoint ? new Response(null, { status: 410 }) : pushService(url, init)) });
    assert.equal((await WebPushSubscription.findOne({ publicId: created.body.id }).lean()).status, 'invalid');
    assert.equal(await queueWebPush({ orderPublicId: guestOrder.publicId, title: 'x' }), null);

    // Guest price alerts can reach this phone too, with no account.
    const sellerId = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: `sto_${suffix}`, ownerUserId: sellerId, name: 'Daily Needs', slug: `daily-needs-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_${suffix}`, name: 'Groceries', slug: `groceries-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_${suffix}`, storeId: store._id, ownerUserId: sellerId, name: 'Main', country: 'UG', city: 'Kampala', address: 'Plot 1 Market Street', active: true });
    const product = await Product.create({ publicId: `prd_${suffix}`, storeId: store._id, ownerUserId: sellerId, categoryId: category._id, title: 'Pishori Rice 5kg', slug: `rice-${suffix}`,
      description: 'Pishori rice for the whole family, packed fresh every week.', countries: ['UG'], status: 'published', publishedAt: now });
    const variant = await ProductVariant.create({ publicId: `var_${suffix}`, productId: product._id, storeId: store._id, sku: `SKU-${suffix}`, title: 'Standard', priceMinor: 12000, currency: 'UGX', active: true });
    await StockItem.create({ publicId: `stk_${suffix}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 5 });
    const alertPhone = phone('alert');
    await subscribeWebPush({ session: {} }, { subscription: alertPhone.subscription(), language: 'lg' });
    const alert = await createGuestAlert({ country: { code: 'UG' } }, product, { email: `watch-${suffix}@example.com`, type: 'price_drop', device: alertPhone.endpoint });
    assert.equal(alert.phone, true);
    const emailOnly = await createGuestAlert({ country: { code: 'UG' } }, product, { email: `other-${suffix}@example.com`, type: 'price_drop', device: 'https://fcm.googleapis.com/fcm/send/unknown' });
    assert.equal(emailOnly.phone, false, 'an unknown phone is ignored');
    await ProductVariant.updateOne({ _id: variant._id }, { $set: { priceMinor: 9000 } });
    assert.equal((await evaluateGuestProductAlerts()).triggered, 2);
    deliveries.length = 0;
    await processWebPushOutbox({ fetchImpl: pushService });
    const [priceAlert] = readFor(alertPhone);
    assert.equal(priceAlert.title, 'Ebbeeyi ekise: Pishori Rice 5kg');
    assert.match(priceAlert.body, /^Kati UGX\s?9,000\./);
    assert.equal(priceAlert.deepLink, `/products/${product.publicId}?country=UG`);
    assert.equal(deliveries.length, 1, 'only the phone that asked');
    assert.equal((await GuestProductAlert.findOne({ publicId: alert.id }).lean()).status, 'triggered');

    // Turning alerts off stops them.
    assert.deepEqual(await unsubscribeWebPush({ endpoint: alertPhone.endpoint }), { stopped: true });
    assert.deepEqual(await unsubscribeWebPush({ endpoint: alertPhone.endpoint }), { stopped: false });
    assert.equal((await send('/api/v1/web-push/subscriptions/stop', { endpoint: shopperPhone.endpoint }).expect(200)).body.stopped, true);
    assert.equal(await queueWebPush({ userId: shopper._id, title: 'x' }), null);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
