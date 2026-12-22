import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.PRIVILEGED_MFA_REQUIRED = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const csrf = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

test('the shared trip day follows the area weekdays, the cut-off hour and the country time zone', async () => {
  const { nextSharedRun, sharedDeliveryQuote, endOfLocalDay, minorFromMajor } = await import('../src/services/shared-delivery.js');
  const zone = { sharedDelivery: { enabled: true, feeMinor: 2000, weekdays: [2, 4], cutoffHour: 18 } };
  // Tuesday 22 December 2026, 13:00 in Kampala (UTC+3): Thursday is the next trip day.
  assert.equal(nextSharedRun(zone, 'Africa/Kampala', new Date('2026-12-22T10:00:00Z')), '2026-12-24');
  // Wednesday 13:00: tomorrow's Thursday trip is still open.
  assert.equal(nextSharedRun(zone, 'Africa/Kampala', new Date('2026-12-23T10:00:00Z')), '2026-12-24');
  // Wednesday 19:00, after the cut-off: the order joins the following Tuesday.
  assert.equal(nextSharedRun(zone, 'Africa/Kampala', new Date('2026-12-23T16:00:00Z')), '2026-12-29');
  // 22:30 UTC on Wednesday is already Thursday 01:30 in Kampala.
  assert.equal(nextSharedRun(zone, 'Africa/Kampala', new Date('2026-12-23T22:30:00Z')), '2026-12-29');
  assert.equal(endOfLocalDay('2026-12-24', 'Africa/Kampala').toISOString(), '2026-12-24T20:59:00.000Z');
  const quote = sharedDeliveryQuote({ zone, timeZone: 'Africa/Kampala', standardFeeMinor: 5000, now: new Date('2026-12-22T10:00:00Z') });
  assert.deepEqual({ ...quote, slaHours: undefined }, { runDate: '2026-12-24', feeMinor: 2000, standardFeeMinor: 5000, slaHours: undefined });
  assert.equal(quote.slaHours, 59);
  // Never offered where it would not save anything, or where it is off.
  assert.equal(sharedDeliveryQuote({ zone, timeZone: 'Africa/Kampala', standardFeeMinor: 2000 }), null);
  assert.equal(sharedDeliveryQuote({ zone, timeZone: 'Africa/Kampala', standardFeeMinor: 0 }), null);
  assert.equal(sharedDeliveryQuote({ zone: { sharedDelivery: { ...zone.sharedDelivery, enabled: false } }, timeZone: 'Africa/Kampala', standardFeeMinor: 5000 }), null);
  assert.equal(sharedDeliveryQuote({ zone: { sharedDelivery: { ...zone.sharedDelivery, weekdays: [] } }, timeZone: 'Africa/Kampala', standardFeeMinor: 5000 }), null);
  assert.equal(minorFromMajor('2,500', 'UGX'), 2500);
  assert.equal(minorFromMajor('12.50', 'KES'), 1250);
  assert.ok(Number.isNaN(minorFromMajor('-1', 'UGX')));
});

test('share delivery with neighbours: a lower fee fixed at checkout, one trip day, and the warehouse loads the trip', { skip: !uri, timeout: 240_000 }, async t => {
  const target = new URL(uri); assert.equal(target.hostname, '127.0.0.1'); assert.match(target.pathname, /verification|test/i);
  const suffix = crypto.randomBytes(7).toString('hex');
  await mongoose.connect(uri, { dbName: 'classicmart_shared_delivery_test_' + suffix });
  const transports = [];
  try {
    const { createApp } = await import('../src/app.js');
    const { User, PlatformGrant, CountrySetting, ShippingZone, Store, Category, Brand, Product, ProductVariant, Warehouse, StockItem, Order, Shipment, AuditLog } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { beginMfaEnrollment, confirmMfaEnrollment, totpCode } = await import('../src/services/mfa.js');
    const { ensureShipmentForOrder } = await import('../src/services/logistics.js');
    const { localDay } = await import('../src/services/delivery-estimate.js');
    const { endOfLocalDay } = await import('../src/services/shared-delivery.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = createApp(null), password = 'Shared-' + suffix + '-A1!', passwordHash = await hashPassword(password);
    let sequence = 0;
    const id = prefix => `${prefix}_${suffix}_${++sequence}`;
    async function actor(role, { grant = '' } = {}) {
      const index = ++sequence, email = `shared-${suffix}-${index}@example.com`, phone = '+25674' + String(index).padStart(7, '0');
      let user = await User.create({ publicId: id('usr'), name: role + ' shared ' + index, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash, role, country: 'UG', currency: 'UGX', locale: 'en-UG', operationalCountries: ['UG'], emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
        platformAccessManagedAt: grant ? new Date() : undefined, consents: { terms: true, privacy: true, recordedAt: new Date() } });
      if (grant) await PlatformGrant.create({ publicId: id('pgr'), userId: user._id, role: grant, operationalCountries: ['UG'], status: 'active', startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 86400_000), reason: 'Isolated shared delivery authorization', approvalPublicId: id('apr'), approvedByUserId: new mongoose.Types.ObjectId() });
      const pending = await beginMfaEnrollment(user._id, password), confirmed = await confirmMfaEnrollment(user._id, totpCode(pending.secret));
      user = confirmed.user;
      const transport = new http.Agent({ localAddress: '127.0.0.' + (60 + (index % 90)), keepAlive: false }); transports.push(transport);
      const client = request.agent(app).use(req => req.agent(transport));
      const form = await client.get('/login').expect(200);
      await client.post('/login').type('form').send({ email, password, _csrf: csrf(form.text) }).expect(302);
      const challenge = await client.get('/mfa').expect(200);
      await client.post('/mfa').type('form').send({ code: confirmed.codes[0], _csrf: csrf(challenge.text) }).expect(302);
      return { user, client };
    }

    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true, taxBps: 0,
      freeStandardShippingThresholdMinor: 100_000, growth: { loyaltyEnabled: false, referralEnabled: false } });
    const zone = await ShippingZone.create({ publicId: id('zone'), country: 'UG', name: 'Kampala Central', cities: ['Kampala', 'Ntinda'], standardFeeMinor: 5000, expressFeeMinor: 9000, currency: 'UGX' });
    const sellerEmail = id('seller') + '@example.com';
    const owner = await User.create({ publicId: id('usr'), name: 'Shared seller', email: sellerEmail, emailNormalized: sellerEmail, phone: '+256759000001', phoneNormalized: '+256759000001',
      passwordHash, role: 'seller', country: 'UG', currency: 'UGX', consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const reviewerA = new mongoose.Types.ObjectId(), reviewerB = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: id('sto'), ownerUserId: owner._id, name: 'Shared supplier', slug: id('supplier'), country: 'UG', currency: 'UGX', status: 'verified', verifiedAt: new Date() });
    const warehouse = await Warehouse.create({ publicId: id('wh'), storeId: store._id, ownerUserId: owner._id, name: 'Shared warehouse', country: 'UG', city: 'Kampala', address: 'Warehouse Road', active: true });
    const category = await Category.create({ publicId: id('cat'), name: 'Home goods', slug: id('category'), countries: ['UG'], active: true });
    const brand = await Brand.create({ publicId: id('brand'), name: 'Shared brand', slug: id('brand'), status: 'approved' });
    const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: owner._id, categoryId: category._id, brandId: brand._id, title: 'Cooking pot', slug: id('pot'),
      description: 'A strong cooking pot.', countries: ['UG'], status: 'published', publishedAt: new Date(), moderation: { riskLevel: 'high', secondReviewRequired: false,
        firstApprovalByUserId: reviewerA, firstApprovalAt: new Date(), reviewedByUserId: reviewerB, reviewedAt: new Date() } });
    const variant = await ProductVariant.create({ publicId: id('var'), productId: product._id, storeId: store._id, title: 'Large', sku: id('sku'), priceMinor: 10_000, costMinor: 4000, currency: 'UGX', active: true });
    await StockItem.create({ publicId: id('stk'), storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 60, reserved: 0 });

    const admin = await actor('customer', { grant: 'country_admin' });
    async function guest() {
      const agent = request.agent(app);
      const token = (await agent.get('/api/v1/cart').expect(200)).body.csrfToken;
      const send = (path, body) => agent.post(path).set('Accept', 'application/json').set('x-csrf-token', token).send(body);
      const contact = { fullName: 'Neighbour ' + (++sequence), email: id('guest') + '@example.com', phone: '+2567' + crypto.randomInt(10_000_000, 99_999_999), address: sequence + ' Garden Lane', city: 'Kampala', country: 'Uganda', note: '' };
      return { agent, send, contact, details: { deliveryMethod: 'standard', paymentMethod: 'cod', city: 'Kampala', contact } };
    }
    async function buySharedTrip(quantity = 1) {
      const shopper = await guest();
      await shopper.send('/api/v1/cart/items', { productId: product.publicId, variantId: variant.publicId, quantity }).expect(200);
      const review = (await shopper.send('/api/v1/checkout/review', { ...shopper.details, sharedDelivery: true }).expect(200)).body;
      const placed = (await shopper.send('/api/v1/orders', { ...shopper.details, sharedDelivery: true, checkoutId: review.checkoutId, idempotencyKey: id('order-key') }).expect(201)).body.order;
      await shopper.send(`/api/v1/orders/${placed.id}/payment-intents`, { idempotencyKey: id('cod-key') }).expect(201);
      return { shopper, review, placed };
    }

    await t.test('the country admin sets the shared trip for an area, and it must cost less than usual delivery', async () => {
      const page = await admin.client.get('/admin/settings?section=delivery&country=UG').expect(200);
      assert.match(page.text, /Share delivery with neighbours/);
      assert.match(page.text, /Kampala Central/);
      const token = csrf(page.text), fresh = await ShippingZone.findById(zone._id).lean(), version = fresh.updatedAt.toISOString();
      const everyDay = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(day => ['day' + day, 'on']));
      const save = body => admin.client.post(`/operations/logistics/zones/${zone.publicId}/shared-delivery?country=UG`).set('Accept', 'application/json').set('x-csrf-token', token).type('form').send({ version, ...body });
      assert.equal((await save({ enabled: 'on', fee: '5000', ...everyDay, cutoffHour: '0' }).expect(422)).body.error.code, 'SHARED_DELIVERY_FEE_TOO_HIGH');
      assert.equal((await save({ enabled: 'on', fee: '2000', cutoffHour: '0' }).expect(422)).body.error.code, 'SHARED_DELIVERY_DAYS_REQUIRED');
      // Every day, with a cut-off at midnight: each order joins the trip the day after tomorrow.
      await save({ enabled: 'on', fee: '2,000', ...everyDay, cutoffHour: '0' }).expect(303);
      const saved = await ShippingZone.findById(zone._id).lean();
      assert.deepEqual({ ...saved.sharedDelivery }, { enabled: true, feeMinor: 2000, weekdays: [0, 1, 2, 3, 4, 5, 6], cutoffHour: 0 });
      assert.equal(await AuditLog.countDocuments({ action: 'logistics.shared_delivery_saved', targetPublicId: zone.publicId }), 1);
      // An old form cannot overwrite a newer setting.
      assert.equal((await save({ fee: '1000', day3: 'on' }).expect(409)).body.error.code, 'DELIVERY_ZONE_VERSION_CONFLICT');
    });

    const today = localDay(new Date(), 'Africa/Kampala');
    const runDate = new Date(Date.parse(`${today}T12:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);

    await t.test('product pages and checkout offer the shared trip with its day and lower fee', async () => {
      const estimate = (await request(app).get('/api/v1/delivery/estimate').query({ city: 'kampala' }).expect(200)).body;
      assert.deepEqual(estimate.shared, { fee: 2000, by: runDate, neighbours: 0 });
      assert.equal(estimate.standard.fee, 5000);
      const options = (await request(app).get('/api/v1/checkout/options').query({ city: 'Kampala' }).set('Accept', 'application/json').expect(200)).body;
      assert.deepEqual(options.sharedDelivery, { zone: 'Kampala Central', runDate, feeMinor: 2000, standardFeeMinor: 5000, neighbours: 0 });
      const elsewhere = (await request(app).get('/api/v1/checkout/options').query({ city: 'Gulu' }).set('Accept', 'application/json').expect(200)).body;
      assert.equal(elsewhere.sharedDelivery, null);
    });

    let first;
    await t.test('the buyer pays the shared fee, fixed on the order, and the review must match the order', async () => {
      const shopper = await guest();
      await shopper.send('/api/v1/cart/items', { productId: product.publicId, variantId: variant.publicId, quantity: 1 }).expect(200);
      const usual = (await shopper.send('/api/v1/checkout/review', shopper.details).expect(200)).body;
      assert.equal(usual.totals.shippingMinor, 5000);
      assert.equal(usual.delivery.sharedDelivery, null);
      const review = (await shopper.send('/api/v1/checkout/review', { ...shopper.details, sharedDelivery: true }).expect(200)).body;
      assert.equal(review.totals.shippingMinor, 2000);
      assert.equal(review.totals.totalMinor, 12_000);
      assert.deepEqual(review.delivery.sharedDelivery, { runDate, feeMinor: 2000, standardFeeMinor: 5000 });
      // Ordering without the shared trip that was reviewed is refused.
      const mismatch = await shopper.send('/api/v1/orders', { ...shopper.details, checkoutId: review.checkoutId, idempotencyKey: id('order-key') }).expect(409);
      assert.equal(mismatch.body.error.code, 'CHECKOUT_REVIEW_REQUIRED');
      const again = (await shopper.send('/api/v1/checkout/review', { ...shopper.details, sharedDelivery: true }).expect(200)).body;
      const placed = (await shopper.send('/api/v1/orders', { ...shopper.details, sharedDelivery: true, checkoutId: again.checkoutId, idempotencyKey: id('order-key') }).expect(201)).body.order;
      assert.deepEqual(placed.sharedDelivery, { runDate, feeMinor: 2000, standardFeeMinor: 5000 });
      assert.equal(placed.totals.shippingMinor, 2000);
      await shopper.send(`/api/v1/orders/${placed.id}/payment-intents`, { idempotencyKey: id('cod-key') }).expect(201);
      const order = await Order.findOne({ publicId: placed.id }).lean();
      assert.equal(order.status, 'confirmed');
      assert.equal(order.sharedDelivery.runDate, runDate);
      // A later price change never touches an order already placed.
      await ShippingZone.updateOne({ _id: zone._id }, { $set: { 'sharedDelivery.feeMinor': 1500 } });
      assert.equal((await Order.findById(order._id).lean()).sharedDelivery.feeMinor, 2000);
      await ShippingZone.updateOne({ _id: zone._id }, { $set: { 'sharedDelivery.feeMinor': 2000 } });
      first = order;
    });

    await t.test('free delivery beats the shared fee, so the shopper keeps usual delivery', async () => {
      const shopper = await guest();
      await shopper.send('/api/v1/cart/items', { productId: product.publicId, variantId: variant.publicId, quantity: 10 }).expect(200);
      const review = (await shopper.send('/api/v1/checkout/review', { ...shopper.details, sharedDelivery: true }).expect(200)).body;
      assert.equal(review.totals.shippingMinor, 0);
      assert.equal(review.delivery.sharedDelivery, null);
    });

    await t.test('neighbours on the same trip are counted, from two upwards', async () => {
      await buySharedTrip();
      const estimate = (await request(app).get('/api/v1/delivery/estimate').query({ city: 'Ntinda' }).expect(200)).body;
      assert.equal(estimate.shared.neighbours, 2);
      const options = (await request(app).get('/api/v1/checkout/options').query({ city: 'Kampala' }).set('Accept', 'application/json').expect(200)).body;
      assert.equal(options.sharedDelivery.neighbours, 2);
    });

    await t.test('the shipment carries the trip day, is due by its end, and the warehouse sees one trip for the area', async () => {
      const orders = await Order.find({ 'sharedDelivery.runDate': runDate }).lean();
      assert.equal(orders.length, 2);
      for (const order of orders) await ensureShipmentForOrder(order, owner._id);
      const shipment = await Shipment.findOne({ orderId: first._id }).lean();
      assert.deepEqual({ ...shipment.sharedRun }, { date: runDate, zonePublicId: zone.publicId });
      assert.ok(Math.abs(shipment.slaDueAt.getTime() - endOfLocalDay(runDate, 'Africa/Kampala').getTime()) < 3_600_000 + 60_000);
      const warehouseActor = await actor('warehouse');
      const page = (await warehouseActor.client.get('/warehouse/deliveries').set('Accept', 'application/json').expect(200)).body;
      assert.deepEqual(page.sharedTrips.map(({ date, area, shipments }) => ({ date, area, shipments })), [{ date: runDate, area: 'Kampala Central', shipments: 2 }]);
      const trip = (await warehouseActor.client.get('/warehouse/deliveries').query({ trip: runDate }).set('Accept', 'application/json').expect(200)).body;
      assert.equal(trip.shipments.length, 2);
      assert.ok(trip.shipments.every(row => row.sharedRun?.date === runDate));
      const html = await warehouseActor.client.get('/warehouse/deliveries').expect(200);
      assert.match(html.text, /Shared trips with neighbours/);
      await warehouseActor.client.get('/warehouse/deliveries').query({ trip: 'next-week' }).set('Accept', 'application/json').expect(422);
    });
  } finally {
    for (const transport of transports) transport.destroy();
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
