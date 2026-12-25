import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';

process.env.NODE_ENV = 'test';
// This file covers the staff review steps, which MANUAL_APPROVALS turns on.
process.env.MANUAL_APPROVALS = 'true';
process.env.SIMPLE_LOGIN = 'false';
process.env.PRIVILEGED_MFA_REQUIRED = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const csrf = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

test('neighbourhood pickup agents: apply, approval, rider handover with the shop code, buyer collection with their code, and the shop fee', { skip: !uri, timeout: 240_000 }, async t => {
  const target = new URL(uri); assert.equal(target.hostname, '127.0.0.1'); assert.match(target.pathname, /verification|test/i);
  const suffix = crypto.randomBytes(7).toString('hex');
  await mongoose.connect(uri, { dbName: 'classicmart_pickup_agents_test_' + suffix });
  const transports = [];
  try {
    const { createApp } = await import('../src/app.js');
    const { User, PlatformGrant, CountrySetting, DeliveryProfile, Store, Category, Brand, Product, ProductVariant, Warehouse, StockItem, InventoryReservation, Order, SellerOrder,
      Shipment, Parcel, DeliveryOffer, PickupPoint, Notification, LedgerAccount, ShippingZone } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { beginMfaEnrollment, confirmMfaEnrollment, totpCode } = await import('../src/services/mfa.js');
    const { ensureShipmentForOrder, createWarehouseTask, executeWarehouseTask } = await import('../src/services/logistics.js');
    const { accountBalanceMinor } = await import('../src/services/money.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = createApp(null), password = 'Agent-' + suffix + '-A1!', passwordHash = await hashPassword(password);
    let sequence = 0;
    const id = prefix => `${prefix}_${suffix}_${++sequence}`;
    const json = client => client.set('Accept', 'application/json');
    async function actor(role = 'customer', { grant = '' } = {}) {
      const index = ++sequence, email = `agent-${suffix}-${index}@example.com`, phone = '+25676' + String(index).padStart(7, '0');
      let user = await User.create({ publicId: id('usr'), name: role + ' agent ' + index, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash, role, country: 'UG', currency: 'UGX', locale: 'en-UG', operationalCountries: ['UG'], emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
        platformAccessManagedAt: grant ? new Date() : undefined, consents: { terms: true, privacy: true, recordedAt: new Date() } });
      if (grant) await PlatformGrant.create({ publicId: id('pgr'), userId: user._id, role: grant, operationalCountries: ['UG'], status: 'active', startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 86400_000), reason: 'Isolated pickup agent authorization', approvalPublicId: id('apr'), approvedByUserId: new mongoose.Types.ObjectId() });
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
    const tokenFor = async (entry, path) => csrf((await entry.client.get(path).expect(200)).text);
    const post = (entry, path, body, token) => json(entry.client.post(path)).set('x-csrf-token', token).send(body);
    const image = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#2f7d4f' } }).jpeg().toBuffer();

    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true, growth: { loyaltyEnabled: false, referralEnabled: false } });
    await ShippingZone.create({ publicId: id('zone'), country: 'UG', name: 'Kampala', cities: ['Kampala'], standardFeeMinor: 5000, currency: 'UGX' });
    const shopOwner = await actor(), admin = await actor('customer', { grant: 'country_admin' }), buyer = await actor(), carrier = await actor('delivery'), warehouseActor = await actor('warehouse'), seller = await actor('seller');

    let point;
    await t.test('a shop owner applies; nobody can choose the shop until it is approved', async () => {
      const page = await request(app).get('/pickup-agent').expect(200);
      assert.match(page.text, /Become a pickup agent/);
      assert.match(page.text, /Sign in to apply/);
      const token = await tokenFor(shopOwner, '/pickup-agent');
      const details = { name: 'Mama Joy Phone Shop', shopType: 'Phone shop', city: 'Kampala', address: 'Ntinda Road, next to Shell', phone: '+256700123456', openingHours: 'Mon to Sat, 8am to 8pm' };
      await post(shopOwner, '/pickup-agent/apply', details, token).expect(201);
      assert.equal((await post(shopOwner, '/pickup-agent/apply', details, token).expect(409)).body.error.code, 'PICKUP_AGENT_EXISTS');
      point = await PickupPoint.findOne({ kind: 'agent', 'agent.userId': shopOwner.user._id }).lean();
      assert.equal(point.active, false);
      assert.equal(point.agent.status, 'pending');
      assert.match((await shopOwner.client.get('/pickup-agent').expect(200)).text, /We are checking your shop/);
      const options = (await request(app).get('/api/v1/checkout/options').query({ city: 'Kampala' }).set('Accept', 'application/json').expect(200)).body;
      assert.equal(options.pickupPoints.some(row => row.id === point.publicId), false);
    });

    await t.test('the market administrator approves the shop and sets its fee; another shop owner cannot', async () => {
      const page = await admin.client.get('/admin/settings?section=delivery&country=UG').expect(200);
      assert.match(page.text, /Mama Joy Phone Shop/);
      const token = csrf(page.text);
      assert.equal((await post(shopOwner, `/operations/pickup-agents/${point.publicId}/decision`, { decision: 'approve', fee: '1500', version: point.__v }, await tokenFor(shopOwner, '/pickup-agent')).expect(403)).status, 403);
      await post(admin, `/operations/pickup-agents/${point.publicId}/decision?country=UG`, { decision: 'approve', fee: '1,500', version: point.__v }, token).expect(200);
      point = await PickupPoint.findById(point._id).lean();
      assert.deepEqual([point.active, point.agent.status, point.agent.feeMinor, point.agent.currency], [true, 'approved', 1500, 'UGX']);
      assert.equal(await Notification.countDocuments({ userId: shopOwner.user._id, type: 'pickup_agent' }), 1);
      const options = (await request(app).get('/api/v1/checkout/options').query({ city: 'Kampala' }).set('Accept', 'application/json').expect(200)).body;
      assert.deepEqual(options.pickupPoints.find(row => row.id === point.publicId)?.agent, true);
    });

    await t.test('cash on delivery is not offered for collection at a shop', async () => {
      const guest = request.agent(app);
      const cartToken = (await guest.get('/api/v1/storefront/action-token').expect(200)).body.csrfToken;
      const store = await Store.create({ publicId: id('sto'), ownerUserId: seller.user._id, name: 'Agent supplier', slug: id('supplier'), country: 'UG', currency: 'UGX', status: 'verified', verifiedAt: new Date() });
      const warehouse = await Warehouse.create({ publicId: id('wh'), storeId: store._id, ownerUserId: seller.user._id, name: 'Agent warehouse', country: 'UG', city: 'Kampala', address: 'Warehouse Road', active: true });
      const category = await Category.create({ publicId: id('cat'), name: 'Phones', slug: id('phones'), countries: ['UG'], active: true });
      const brand = await Brand.create({ publicId: id('brand'), name: 'Agent brand', slug: id('brand'), status: 'approved' });
      const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: seller.user._id, categoryId: category._id, brandId: brand._id, title: 'Phone charger', slug: id('charger'),
        description: 'A fast phone charger.', countries: ['UG'], status: 'published', publishedAt: new Date(), moderation: { riskLevel: 'high', secondReviewRequired: false,
          firstApprovalByUserId: new mongoose.Types.ObjectId(), firstApprovalAt: new Date(), reviewedByUserId: new mongoose.Types.ObjectId(), reviewedAt: new Date() } });
      const variant = await ProductVariant.create({ publicId: id('var'), productId: product._id, storeId: store._id, title: 'USB-C', sku: id('sku'), priceMinor: 20_000, currency: 'UGX', active: true });
      await StockItem.create({ publicId: id('stk'), storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 10 });
      await guest.post('/api/v1/cart/items').set('Accept', 'application/json').set('x-csrf-token', cartToken).send({ productId: product.publicId, variantId: variant.publicId, quantity: 1 }).expect(200);
      const contact = { fullName: 'Pickup Buyer', email: id('pickup') + '@example.com', phone: '+256781234567', address: 'Collecting at the shop', city: 'Kampala', country: 'Uganda', note: '' };
      const refused = await guest.post('/api/v1/checkout/review').set('Accept', 'application/json').set('x-csrf-token', cartToken).send({ deliveryMethod: 'pickup', paymentMethod: 'cod', city: 'Kampala', pickupPointId: point.publicId, contact }).expect(409);
      assert.equal(refused.body.error.code, 'PICKUP_AGENT_COD_UNAVAILABLE');
      const review = await guest.post('/api/v1/checkout/review').set('Accept', 'application/json').set('x-csrf-token', cartToken).send({ deliveryMethod: 'pickup', paymentMethod: 'mobile', city: 'Kampala', pickupPointId: point.publicId, contact }).expect(200);
      assert.equal(review.body.delivery.pickupPoint.id, point.publicId);
      t.context = { store, warehouse, product, variant };
    });

    await t.test('the rider hands over with the shop code; the buyer collects with their own code; the shop earns its fee', async () => {
      const { store, warehouse, product, variant } = t.context || {};
      const stock = await StockItem.findOne({ variantId: variant._id });
      const reservation = await InventoryReservation.create({ publicId: id('rsv'), idempotencyKey: id('reservation'), storeId: store._id, stockItemId: stock._id, variantId: variant._id, quantity: 1,
        status: 'committed', committedAt: new Date(), expiresAt: new Date(Date.now() + 600_000), actorUserId: buyer.user._id });
      const item = { linePublicId: id('line'), productId: product._id, variantId: variant._id, storeId: store._id, reservationPublicId: reservation.publicId, productPublicId: product.publicId,
        variantPublicId: variant.publicId, storePublicId: store.publicId, title: product.title, variantTitle: variant.title, sku: variant.sku, quantity: 1, unitPriceMinor: 20_000, unitCostMinor: 9000,
        costSnapshotStatus: 'captured', lineTotalMinor: 20_000, currency: 'UGX' };
      const order = await Order.create({ publicId: id('ord'), idempotencyKey: id('order'), checkoutId: id('checkout'), cartPublicId: id('cart'), sessionKey: id('session'), userId: buyer.user._id, country: 'UG',
        status: 'paid', paymentState: 'paid', paymentMethod: 'mobile', deliveryMethod: 'pickup', pickupPointPublicId: point.publicId,
        contact: { fullName: 'Pickup Buyer', email: buyer.user.email, phone: buyer.user.phone, address: 'Collecting at the shop', city: 'Kampala', country: 'UG' },
        totals: { subtotalMinor: 20_000, shippingMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 20_000, currency: 'UGX' }, items: [item], reservationExpiresAt: new Date(Date.now() + 600_000) });
      await SellerOrder.create({ publicId: id('sord'), orderId: order._id, orderPublicId: order.publicId, storeId: store._id, storePublicId: store.publicId, country: 'UG', status: 'confirmed',
        subtotalMinor: 20_000, platformFeeMinor: 2000, currency: 'UGX', items: [{ ...item, orderLineId: item.linePublicId, grossMinor: 20_000, customerPaidMinor: 20_000, platformFeeMinor: 2000, sellerReceivableMinor: 18_000 }] });
      const shipment = await ensureShipmentForOrder(order, store.ownerUserId), parcel = await Parcel.findOne({ shipmentId: shipment._id });

      const token = await tokenFor(carrier, '/delivery'), warehouseToken = await tokenFor(warehouseActor, '/warehouse/carriers');
      await post(carrier, '/delivery/profile', { transport: 'bicycle', serviceAreas: 'Kampala', version: 0, action: 'save' }, token).expect(200);
      let profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
      await json(carrier.client.post('/delivery/profile/evidence')).field('_csrf', token).field('version', String(profile.__v)).field('documentType', 'identity').attach('document', image, { filename: 'id.jpg', contentType: 'image/jpeg' }).expect(200);
      profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
      await post(carrier, '/delivery/profile', { transport: 'bicycle', serviceAreas: 'Kampala', version: profile.__v, action: 'submit' }, token).expect(200);
      profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
      await post(warehouseActor, `/warehouse/carriers/${profile.publicId}/review`, { version: profile.__v, decision: 'approve', reason: 'Identity and bicycle checked in person.' }, warehouseToken).expect(200);
      profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
      await post(carrier, '/delivery/availability', { version: profile.__v, available: 'true' }, token).expect(200);
      for (const type of ['pick', 'pack', 'dispatch']) {
        const task = await createWarehouseTask({ warehouseId: warehouse._id, storeId: store._id, orderId: order._id, shipmentId: shipment._id, parcelId: parcel._id,
          stockItemId: stock._id, variantId: variant._id, type, assignedUserId: warehouseActor.user._id, quantity: type === 'pick' ? 1 : 0 });
        await executeWarehouseTask({ task, actorUserId: warehouseActor.user._id });
      }
      let row = await Shipment.findById(shipment._id);
      await post(warehouseActor, `/warehouse/deliveries/${row.publicId}/offer`, { version: row.__v, carrierPublicId: profile.publicId, earningMinor: 600, currency: 'UGX' }, warehouseToken).expect(200);
      const offer = await DeliveryOffer.findOne({ shipmentId: shipment._id, deliveryUserId: carrier.user._id });
      await post(carrier, `/delivery/offers/${offer.publicId}/accept`, { version: offer.__v }, token).expect(200);
      row = await Shipment.findById(shipment._id);
      const pickupCode = (await json(warehouseActor.client.get('/warehouse/deliveries?record=' + row.publicId)).expect(200)).body.selected.code;
      await post(carrier, `/delivery/jobs/${row.publicId}/picked_up`, { version: row.__v, proofCode: pickupCode }, token).expect(200);
      row = await Shipment.findById(shipment._id);
      await post(carrier, `/delivery/jobs/${row.publicId}/in_transit`, { version: row.__v }, token).expect(200);
      row = await Shipment.findById(shipment._id);

      // The buyer is not given the rider's code: it belongs to the shop.
      let tracked = (await json(buyer.client.get('/api/v1/orders/' + order.publicId)).expect(200)).body.order;
      assert.equal(tracked.shipment.deliveryCode, null);
      assert.equal(tracked.collection.agent.name, 'Mama Joy Phone Shop');
      assert.equal(tracked.collection.code, null);
      const agentPage = await shopOwner.client.get('/pickup-agent').expect(200);
      assert.match(agentPage.text, /On their way to you \(1\)/);
      const handover = agentPage.text.match(/class="pickup-agent-code">(\d{6})</)[1];
      await json(carrier.client.post(`/delivery/jobs/${row.publicId}/evidence`)).field('_csrf', token).field('version', String(row.__v)).field('documentType', 'delivery_photo').attach('document', image, { filename: 'shop.jpg', contentType: 'image/jpeg' }).expect(200);
      row = await Shipment.findById(shipment._id);
      await post(carrier, `/delivery/jobs/${row.publicId}/delivered`, { version: row.__v, proofCode: handover }, token).expect(200);

      // Now the buyer has a collection code, and the shop sees the parcel waiting.
      tracked = (await json(buyer.client.get('/api/v1/orders/' + order.publicId)).expect(200)).body.order;
      assert.match(tracked.collection.code, /^\d{6}$/);
      assert.ok(tracked.collection.readyAt);
      assert.equal(await Notification.countDocuments({ userId: buyer.user._id, type: 'order_ready_for_collection' }), 1);
      const waiting = await shopOwner.client.get('/pickup-agent').expect(200);
      assert.match(waiting.text, /Waiting for buyers \(1\)/);
      assert.doesNotMatch(waiting.text, new RegExp(tracked.collection.code), 'the shop never sees the buyer code');

      const agentToken = csrf(waiting.text);
      const wrong = tracked.collection.code === '000000' ? '111111' : '000000';
      assert.equal((await post(shopOwner, '/pickup-agent/collect', { orderId: order.publicId, code: wrong }, agentToken).expect(422)).body.error.code, 'PICKUP_CODE_INVALID');
      assert.equal((await post(buyer, '/pickup-agent/collect', { orderId: order.publicId, code: tracked.collection.code }, await tokenFor(buyer, '/pickup-agent')).expect(403)).body.error.code, 'PICKUP_AGENT_NOT_APPROVED');
      const collected = (await post(shopOwner, '/pickup-agent/collect', { orderId: order.publicId, code: tracked.collection.code }, agentToken).expect(200)).body.collected;
      assert.equal(collected.feeMinor, 1500);
      assert.equal((await post(shopOwner, '/pickup-agent/collect', { orderId: order.publicId, code: tracked.collection.code }, agentToken).expect(409)).body.error.code, 'PICKUP_ALREADY_COLLECTED');
      const payable = await LedgerAccount.findOne({ code: 'pickup_agent_payable', ownerPublicId: String(shopOwner.user._id) });
      assert.equal(Math.abs(await accountBalanceMinor(payable._id)), 1500);
      tracked = (await json(buyer.client.get('/api/v1/orders/' + order.publicId)).expect(200)).body.order;
      assert.ok(tracked.collection.collectedAt);
      assert.equal(tracked.collection.code, null);
      assert.match((await shopOwner.client.get('/pickup-agent').expect(200)).text, /This month[\s\S]*1,500/);
    });
  } finally {
    for (const transport of transports) transport.destroy();
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
