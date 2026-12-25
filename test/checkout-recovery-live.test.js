import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

// This file owns its database and app. It never submits a provider payment.
process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

test('HTTP checkout preserves reviewed identity, real reward funding and recoverable retries', { skip: !uri, timeout: 120_000 }, async t => {
  const target = new URL(uri);
  assert.equal(target.hostname, '127.0.0.1');
  assert.match(target.pathname, /test|verification/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_checkout_recovery_test_${suffix}` });
  const models = await import('../src/models/index.js');
  const { User, Device, CountrySetting, Category, Store, Warehouse, Product, ProductVariant, StockItem,
    CustomerAddress, CustomerReward, Cart, Order, SellerOrder, InventoryReservation, PaymentIntent, LedgerAccount,
    LedgerTransaction, FinancialDocument, Shipment, LoyaltyEntry, ShippingZone, Refund, PlatformGrant,
    Brand, PickupPoint, SellerPromotion } = models;
  const { createApp } = await import('../src/app.js');
  const { addLoyaltyPoints } = await import('../src/services/loyalty.js');
  const { redeemCustomerReward } = await import('../src/services/customer-rewards.js');
  const { ensureLedgerAccount, postLedgerTransaction, accountBalanceMinor } = await import('../src/services/money.js');
  const { createRefund } = await import('../src/services/payments.js');
  const { hashToken } = await import('../src/core/crypto.js');
  const { cancelOrder, releaseExpiredReservations } = await import('../src/services/checkout.js');
  const app = createApp(null), browser = request.agent(app);
  let sequence = 0, csrf, buyer, password, product, first, second, stock, owner, issued, wallet, financeRequest, buyerRequest;
  const id = prefix => `${prefix}_${suffix}_${++sequence}`;
  const csrfFrom = html => {
    const value = html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/);
    assert.ok(value, 'server must issue a CSRF token');
    return value[1];
  };
  const transaction = async work => {
    const session = await mongoose.startSession();
    try { return await session.withTransaction(() => work(session)); }
    finally { await session.endSession(); }
  };
  async function seedActor(role) {
    const publicId = id('usr'), email = publicId + '@example.com', phone = '+2567' + crypto.randomInt(10_000_000, 99_999_999);
    return User.create({ publicId, name: `Checkout ${role}`, email, emailNormalized: email, phone, phoneNormalized: phone,
      passwordHash: crypto.randomBytes(32).toString('hex'), role, country: 'UG', currency: 'UGX',
      emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
      consents: { terms: true, privacy: true, recordedAt: new Date() } });
  }
  const post = (path, body) => browser.post(path).set('Accept', 'application/json').set('x-csrf-token', csrf).send(body);
  const contact = () => ({ fullName: buyer.name, email: buyer.email, phone: buyer.phone,
    address: '10 Recovery Street', city: 'Kampala', country: 'Uganda', note: 'Use the front gate' });
  const input = (extra = {}) => ({ deliveryMethod: 'standard', paymentMethod: 'cod', city: 'Kampala', contact: contact(), ...extra });
  async function cartWith(variant = first) {
    await browser.delete('/api/v1/cart').set('x-csrf-token', csrf).expect(200);
    await post('/api/v1/cart/items', { productId: product.publicId, variantId: variant.publicId, quantity: 2 }).expect(200);
  }
  async function reviewed(extra = {}) {
    const body = input(extra), response = await post('/api/v1/checkout/review', body).expect(200);
    return { ...body, checkoutId: response.body.checkoutId, idempotencyKey: id('order-key') };
  }
  async function placeHeldOrder(variant, extra) {
    await cartWith(variant);
    const body = await reviewed(extra);
    const response = await post('/api/v1/orders', body).expect(201);
    return Order.findOne({ publicId: response.body.order.id });
  }
  async function expireHeldOrder(order) {
    const past = new Date(Date.now() - 30_000);
    await transaction(async session => {
      await Order.updateOne({ _id: order._id }, { $set: { reservationExpiresAt: past } }, { session });
      await InventoryReservation.updateOne({ publicId: order.items[0].reservationPublicId },
        { $set: { expiresAt: past } }, { session });
    });
  }
  const reservationStatus = async order => (await InventoryReservation.findOne({
    publicId: order.items[0].reservationPublicId,
  })).status;
  async function assertNoReservation() {
    assert.equal(await InventoryReservation.countDocuments({ status: 'active' }), 0);
    assert.equal((await StockItem.findById(stock._id)).reserved, 0);
  }
  // Apply a genuine database write after the transaction has read its snapshot
  // but before it writes this source. Do not change __v or updatedAt: checkout
  // must conflict with the actual source edit rather than a cooperative writer.
  function editBeforeSourceFence(Model, row, update) {
    const original = Model.updateOne;
    let edited = false;
    const interceptor = t.mock.method(Model, 'updateOne', function(filter, change, options) {
      if (!edited && change?.$inc?.checkoutReadRevision === 1 && String(filter._id) === String(row._id)) {
        edited = true;
        return Model.collection.updateOne({ _id: row._id }, update)
          .then(() => original.call(this, filter, change, options));
      }
      return original.call(this, filter, change, options);
    });
    return { restore: () => interceptor.mock.restore(), edited: () => edited };
  }
  function afterOrderRead(orderPublicId, change, transactional = false) {
    const original = mongoose.Query.prototype.exec;
    let edited = false;
    const interceptor = t.mock.method(mongoose.Query.prototype, 'exec', async function(...args) {
      const row = await original.apply(this, args);
      if (!edited && this.model === Order && this.op === 'findOne'
        && this.getQuery().publicId === orderPublicId && Boolean(this.getOptions().session) === transactional) {
        edited = true;
        await change();
      }
      return row;
    });
    return { restore: () => interceptor.mock.restore(), edited: () => edited };
  }
  async function serviceRequest(user, requiredOperationalWorkspace) {
    const sessionID = id('session'), device = await Device.create({ publicId: id('dev'), userId: user._id,
      sessionHash: hashToken(sessionID), label: 'Actual checkout test session', ipHash: hashToken('127.0.0.1'),
      userAgent: 'Checkout recovery regression', lastSeenAt: new Date() });
    return { id: id('request'), user, device, sessionID, session: { userId: String(user._id), tokenVersion: user.security.tokenVersion },
      country: { code: 'UG', name: 'Uganda', currency: 'UGX' }, ip: '127.0.0.1', query: {}, get: () => '',
      ...(requiredOperationalWorkspace ? { requiredOperationalWorkspace } : {}) };
  }
  const postingNet = ledgers => {
    const net = new Map();
    for (const ledger of ledgers) for (const entry of ledger.entries) net.set(String(entry.accountId),
      (net.get(String(entry.accountId)) || 0) + Number(entry.debitMinor) - Number(entry.creditMinor));
    return [...net.values()];
  };
  async function fundedPaidOrder() {
    await cartWith();
    const details = input({ paymentMethod: 'wallet', rewardPublicId: issued.publicId });
    const review = (await post('/api/v1/checkout/review', details).expect(200)).body;
    const body = { ...details, checkoutId: review.checkoutId, idempotencyKey: id('order-key') };
    const placed = (await post('/api/v1/orders', body).expect(201)).body.order;
    const payment = (await post(`/api/v1/orders/${placed.id}/payment-intents`, { idempotencyKey: id('wallet-payment') }).expect(201)).body.payment;
    const order = await Order.findOne({ publicId: placed.id }).lean(), sellerOrder = await SellerOrder.findOne({ orderId: order._id }).lean();
    return { order, sellerOrder, payment, review, original: await LedgerTransaction.findOne({ idempotencyKey: `payment:${payment.id}` }).lean() };
  }
  const partialRefund = f => createRefund(financeRequest, { orderId: f.order.publicId, amountMinor: 1001,
    reason: 'Independently reviewed pre-fulfilment line refund', idempotencyKey: id('partial-refund'),
    allocations: [{ storePublicId: f.sellerOrder.storePublicId, orderLineId: f.sellerOrder.items[0].orderLineId, grossMinor: 1001 }] });
  try {
    for (const Model of Object.values(models)) if (Model.init) await Model.init();
    const setting = await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG',
      timeZone: 'Africa/Kampala', phonePrefix: '+256', taxBps: 0, platformFeeBps: 500,
      growth: { loyaltyEnabled: true, referralEnabled: false, loyaltyPointsPer1000Minor: 10,
        rewardCatalogue: [{ key: 'goods', label: 'Reviewed goods voucher', kind: 'voucher', pointsCost: 100, valueMinor: 1999, validDays: 30 }],
        clubBenefits: [{ tier: 'silver', multiplierBps: 20000, standardShippingDiscountBps: 5000 }] } });
    const zone = await ShippingZone.create({ publicId: id('zone'), country: 'UG', name: 'Recovery Kampala', cities: ['Kampala'],
      standardFeeMinor: 2000, expressFeeMinor: 4000, currency: 'UGX' });
    const pickup = await PickupPoint.create({ publicId: id('pickup'), country: 'UG', name: 'Recovery collection', city: 'Kampala', address: 'Recovery pickup road' });
    owner = await seedActor('seller');
    const reviewerA = await seedActor('moderator'), reviewerB = await seedActor('moderator');
    const store = await Store.create({ publicId: id('sto'), ownerUserId: owner._id, name: 'Recovery supplier',
      slug: id('supplier'), country: 'UG', currency: 'UGX', status: 'verified', verifiedAt: new Date() });
    const warehouse = await Warehouse.create({ publicId: id('wh'), storeId: store._id, ownerUserId: owner._id,
      name: 'Recovery warehouse', country: 'UG', city: 'Kampala', address: 'Warehouse Recovery Road', active: true });
    const category = await Category.create({ publicId: id('cat'), name: 'Reviewed recovery goods', slug: id('category'),
      countries: ['UG'], active: true, restricted: true });
    const brand = await Brand.create({ publicId: id('brand'), name: 'Reviewed recovery brand', slug: id('brand'), status: 'approved' });
    product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: owner._id, categoryId: category._id, brandId: brand._id,
      title: 'Reviewed checkout goods', slug: id('goods'), description: 'Isolated checkout regression product',
      countries: ['UG'], status: 'published', publishedAt: new Date(), moderation: { riskLevel: 'high', secondReviewRequired: false,
        firstApprovalByUserId: reviewerA._id, firstApprovalAt: new Date(), reviewedByUserId: reviewerB._id, reviewedAt: new Date() } });
    [first, second] = await ProductVariant.create(['FIRST', 'SECOND'].map(label => ({ publicId: id('var'), productId: product._id,
      storeId: store._id, title: label, sku: id(label), priceMinor: 5000, costMinor: 700, currency: 'UGX', active: true })));
    const stocks = await StockItem.create([first, second].map(variant => ({ publicId: id('stk'), storeId: store._id,
      warehouseId: warehouse._id, variantId: variant._id, onHand: 50, reserved: 0 })));
    stock = stocks[0];
    const signup = await browser.get('/signup').expect(200), email = id('buyer') + '@example.com';
    password = `Recovery-${suffix}A1!`;
    await browser.post('/signup').type('form').send({ name: 'Checkout Recovery Buyer', email,
      phone: '+2567' + crypto.randomInt(10_000_000, 99_999_999), password, confirmPassword: password,
      acceptTerms: 'on', _csrf: csrfFrom(signup.text) }).expect(302);
    buyer = await User.findOne({ emailNormalized: email });
    assert.ok(buyer, 'signup must create the actual customer');
    await User.updateOne({ _id: buyer._id }, { $set: { emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date() } });
    buyer = await User.findById(buyer._id);
    assert.equal(await Device.countDocuments({ userId: buyer._id, revokedAt: null }), 1);
    buyerRequest = await serviceRequest(buyer);
    const finance = await seedActor('finance');
    await User.updateOne({ _id: finance._id }, { $set: { platformAccessManagedAt: new Date(), operationalCountries: ['UG'] } });
    await PlatformGrant.create({ publicId: id('pgr'), userId: finance._id, role: 'finance', operationalCountries: ['UG'], status: 'active',
      startsAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 86_400_000),
      reason: 'Isolated checkout refund verification', approvalPublicId: id('approval'), approvedByUserId: reviewerA._id });
    financeRequest = await serviceRequest(await User.findById(finance._id), 'finance');
    const cartResponse = await browser.get('/api/v1/cart').expect(200); csrf = cartResponse.body.csrfToken;

    await t.test('CSRF protects the browser checkout API', async () => {
      await browser.post('/api/v1/checkout/review').set('Accept', 'application/json').send(input()).expect(403);
    });
    await t.test('a guest buys without an account and only that browser can see the order', async () => {
      const guest = request.agent(app), stranger = request.agent(app);
      const token = (await guest.get('/api/v1/cart').expect(200)).body.csrfToken;
      const send = (path, body) => guest.post(path).set('Accept', 'application/json').set('x-csrf-token', token).send(body);
      await guest.get('/checkout').expect(200);
      const profile = (await guest.get('/checkout/profile').set('Accept', 'application/json').expect(200)).body;
      assert.equal(profile.guest, true);
      assert.deepEqual(profile.addresses, []);
      await send('/api/v1/cart/items', { productId: product.publicId, variantId: second.publicId, quantity: 1 }).expect(200);
      const guestContact = { fullName: 'Guest Shopper', email: id('guest') + '@example.com', phone: '+2567' + crypto.randomInt(10_000_000, 99_999_999),
        address: '4 Guest Lane', city: 'Kampala', country: 'Uganda', note: '' };
      const details = { deliveryMethod: 'standard', paymentMethod: 'cod', city: 'Kampala', contact: guestContact };
      assert.equal((await send('/api/v1/checkout/review', { ...details, paymentMethod: 'wallet' }).expect(401)).body.error.code, 'WALLET_AUTH_REQUIRED');
      assert.equal((await send('/api/v1/checkout/review', { ...details, addressPublicId: id('addr'), addressVersion: 0 }).expect(401)).body.error.code, 'ADDRESS_AUTH_REQUIRED');
      const review = (await send('/api/v1/checkout/review', details).expect(200)).body;
      const placed = (await send('/api/v1/orders', { ...details, checkoutId: review.checkoutId, idempotencyKey: id('guest-order') }).expect(201)).body.order;
      assert.equal(placed.isGuest, true);
      const order = await Order.findOne({ publicId: placed.id }).lean();
      assert.equal(order.userId, undefined);
      assert.equal(order.contact.email, guestContact.email.toLowerCase());
      const reservation = await InventoryReservation.findOne({ publicId: order.items[0].reservationPublicId }).lean();
      assert.equal(reservation.actorType, 'guest');
      assert.equal(reservation.actorUserId, undefined);
      assert.equal((await guest.get(`/api/v1/orders/${placed.id}`).set('Accept', 'application/json').expect(200)).body.order.id, placed.id);
      await stranger.get(`/api/v1/orders/${placed.id}`).set('Accept', 'application/json').expect(401);
      const cancelled = (await send(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Guest changed their mind' }).expect(200)).body.order;
      assert.equal(cancelled.cancellationState === 'none', false);
      assert.equal(await InventoryReservation.countDocuments({ status: 'active' }), 0);
      assert.equal((await StockItem.findOne({ variantId: second._id })).reserved, 0);
      assert.equal((await Cart.findOne({ sessionKey: order.sessionKey })).items.length, 0);

      // Cash on delivery confirms the guest order and records the sale without a user id.
      await send('/api/v1/cart/items', { productId: product.publicId, variantId: second.publicId, quantity: 1 }).expect(200);
      const again = (await send('/api/v1/checkout/review', details).expect(200)).body;
      const codOrder = (await send('/api/v1/orders', { ...details, checkoutId: again.checkoutId, idempotencyKey: id('guest-cod') }).expect(201)).body.order;
      await send(`/api/v1/orders/${codOrder.id}/payment-intents`, { idempotencyKey: id('guest-cod-payment') }).expect(201);
      const confirmed = await Order.findOne({ publicId: codOrder.id }).lean();
      const committed = await InventoryReservation.findOne({ publicId: confirmed.items[0].reservationPublicId }).lean();
      assert.equal(committed.status, 'committed');
      const sale = await models.InventoryMovement.findOne({ reference: codOrder.id, type: 'sale' }).lean();
      assert.equal(sale.actorType, 'guest');
      await cancelOrder({ ...buyerRequest, user: null, session: { cartKey: confirmed.sessionKey } }, codOrder.id, 'Close the guest regression order');
      assert.equal(await InventoryReservation.countDocuments({ status: 'active' }), 0);
    });
    await t.test('a shopper asks someone else to pay with a cart link, and a guest follows a price by email', async () => {
      const asker = request.agent(app), payer = request.agent(app), empty = request.agent(app);
      const agentPost = async (agent, path, body) => {
        const token = (await agent.get('/api/v1/cart').expect(200)).body.csrfToken;
        return agent.post(path).set('Accept', 'application/json').set('x-csrf-token', token).send(body);
      };
      assert.equal((await agentPost(empty, '/api/v1/cart/share', {}).then(r => r)).status, 409);
      await agentPost(asker, '/api/v1/cart/items', { productId: product.publicId, variantId: second.publicId, quantity: 2 }).then(r => assert.equal(r.status, 200));
      const shared = (await agentPost(asker, '/api/v1/cart/share', { requesterName: 'Amina', message: 'Please help',
        deliverTo: { fullName: 'Amina', phone: '0772123456', city: 'Kampala', address: 'Near Shell Kira', note: '' } })).body.shared;
      assert.match(shared.path, /^\/cart\/shared\/[A-Za-z0-9_-]{24,64}$/);
      const row = await models.SharedCart.findOne({ publicId: shared.id }).lean();
      assert.notEqual(row.tokenHash, shared.path.split('/').pop(), 'only a hash of the link token is stored');
      assert.equal(row.deliverTo.phone, '+256772123456');
      const page = await payer.get(shared.path).expect(200);
      assert.match(page.text, /Amina asked you to pay for this cart/);
      assert.doesNotMatch(page.text, /772123456/, 'the public page does not show the phone number');
      await payer.get('/cart/shared/not_a_real_token_at_all_1234').expect(404);
      const claimed = (await agentPost(payer, `/api/v1/cart/shared/${shared.path.split('/').pop()}/claim`, {})).body.claimed;
      assert.deepEqual(claimed.added, [product.title]);
      assert.equal(claimed.deliverTo.address, 'Near Shell Kira');
      const payerCart = (await payer.get('/api/v1/cart').expect(200)).body.cart;
      assert.equal(payerCart.items[0].variantId, second.publicId);
      assert.equal(payerCart.items[0].quantity, 2);
      assert.equal((await asker.get('/api/v1/cart').expect(200)).body.cart.items[0].quantity, 2, 'the sharer keeps their own cart');
      assert.equal((await models.SharedCart.findById(row._id).lean()).claimCount, 1);

      const watcher = request.agent(app), email = id('watcher') + '@Example.com';
      const created = await agentPost(watcher, `/api/v1/storefront/guest-alerts/${product.publicId}`, { email, type: 'price_drop' });
      assert.equal(created.status, 201);
      assert.equal((await agentPost(watcher, `/api/v1/storefront/guest-alerts/${product.publicId}`, { email, type: 'restock' })).status, 409);
      const alert = await models.GuestProductAlert.findOne({ publicId: created.body.alert.id }).lean();
      assert.doesNotMatch(alert.emailCiphertext, /example/i, 'the email is stored encrypted');
      assert.equal(alert.lastKnownPriceMinor, 5000);
      const { evaluateGuestProductAlerts } = await import('../src/services/guest-alerts.js');
      assert.equal((await evaluateGuestProductAlerts()).triggered, 0);
      await ProductVariant.updateMany({ productId: product._id }, { $inc: { priceMinor: -500 } });
      try {
        assert.equal((await evaluateGuestProductAlerts()).triggered, 1);
        const event = await models.OutboxEvent.findOne({ type: 'guest.product_alert', aggregatePublicId: alert.publicId }).lean();
        assert.equal(event.payload.email, email.toLowerCase());
        assert.match(event.payload.body, /now UGX\s?4,500/);
        assert.match(event.payload.body, /\/alerts\/stop\//);
        assert.equal((await models.GuestProductAlert.findById(alert._id).lean()).status, 'triggered');
        assert.equal((await evaluateGuestProductAlerts()).triggered, 0, 'one email per alert');
      } finally { await ProductVariant.updateMany({ productId: product._id }, { $inc: { priceMinor: 500 } }); }
      await watcher.get('/alerts/stop/not_a_real_token_at_all_1234').expect(303);
      for (const agent of [asker, payer]) { const token = (await agent.get('/api/v1/cart').expect(200)).body.csrfToken; await agent.delete('/api/v1/cart').set('x-csrf-token', token).expect(200); }
    });
    await t.test('changing only the selected SKU at the same price invalidates review without reserving stock', async () => {
      await cartWith(); const body = await reviewed();
      await cartWith(second);
      const changed = await post('/api/v1/orders', body).expect(409);
      assert.equal(changed.body.error.code, 'CHECKOUT_CART_CHANGED');
      assert.equal(await Order.countDocuments({ userId: buyer._id }), 0);
      assert.equal((await Cart.findOne({ userId: buyer._id })).items[0].variantId.toString(), second._id.toString());
      await assertNoReservation();
    });
    await t.test('contact edits, stale owned addresses and a foreign saved address cannot reuse review', async () => {
      await cartWith();
      const address = await CustomerAddress.create({ publicId: id('addr'), userId: buyer._id, ...contact(), country: 'UG', isDefault: true });
      const extra = { addressPublicId: address.publicId, addressVersion: address.__v || 0 }, body = await reviewed(extra);
      const changed = await post('/api/v1/orders', { ...body, contact: { ...body.contact, note: 'An unreviewed gate' } }).expect(409);
      assert.equal(changed.body.error.code, 'CHECKOUT_REVIEW_REQUIRED');
      await CustomerAddress.updateOne({ _id: address._id }, { $set: { note: 'Changed in another tab' }, $inc: { __v: 1 } });
      assert.equal((await post('/api/v1/orders', body).expect(409)).body.error.code, 'CHECKOUT_ADDRESS_CHANGED');
      await CustomerAddress.updateOne({ _id: address._id }, { $set: { userId: owner._id } });
      assert.equal((await post('/api/v1/checkout/review', input(extra)).expect(409)).body.error.code, 'CHECKOUT_ADDRESS_CHANGED');
      await assertNoReservation();
    });
    await t.test('changed catalogue prices invalidate review and roll back stock', async () => {
      await cartWith(); const body = await reviewed();
      await ProductVariant.updateOne({ _id: first._id }, { $inc: { priceMinor: 1, __v: 1 } });
      assert.equal((await post('/api/v1/orders', body).expect(409)).body.error.code, 'CHECKOUT_CART_CHANGED');
      await ProductVariant.updateOne({ _id: first._id }, { $set: { priceMinor: 5000 }, $inc: { __v: 1 } });
      await assertNoReservation();
    });
    await t.test('source edits after the checkout snapshot force retry and reject stale reviewed sources', async sourceTest => {
      const cases = [
        { Model: ProductVariant, row: first, field: 'priceMinor', changed: 5001, restored: 5000, code: 'CHECKOUT_CART_CHANGED' },
        { Model: Product, row: product, field: 'status', changed: 'suspended', restored: 'published', code: 'CART_CHANGED' },
        { Model: Product, row: product, field: 'moderation.secondReviewRequired', changed: true, restored: false, code: 'CART_CHANGED' },
        { Model: Store, row: store, field: 'status', changed: 'suspended', restored: 'verified', code: 'CART_CHANGED' },
        { Model: Category, row: category, field: 'active', changed: false, restored: true, code: 'CART_CHANGED' },
        { Model: Brand, row: brand, field: 'status', changed: 'rejected', restored: 'approved', code: 'CART_CHANGED' },
        { Model: Warehouse, row: warehouse, field: 'active', changed: false, restored: true, code: 'INSUFFICIENT_STOCK' },
        { Model: ShippingZone, row: zone, field: 'active', changed: false, restored: true, code: 'DELIVERY_AREA_UNAVAILABLE' },
        { Model: ShippingZone, row: zone, field: 'standardFeeMinor', changed: 2001, restored: 2000, code: 'CHECKOUT_TOTAL_CHANGED' },
        { Model: PickupPoint, row: pickup, field: 'active', changed: false, restored: true, code: 'PICKUP_POINT_UNAVAILABLE',
          input: { deliveryMethod: 'pickup', pickupPointId: pickup.publicId } },
        { Model: CountrySetting, row: setting, field: 'taxBps', changed: 100, restored: 0, code: 'CHECKOUT_TOTAL_CHANGED' },
      ];
      for (const scenario of cases) await sourceTest.test(`${scenario.Model.modelName}.${scenario.field}`, async () => {
        await cartWith(); const body = await reviewed(scenario.input);
        const hook = editBeforeSourceFence(scenario.Model, scenario.row, { $set: { [scenario.field]: scenario.changed } });
        try {
          const response = await post('/api/v1/orders', body).expect(409);
          assert.equal(response.body.error.code, scenario.code);
          assert.equal(hook.edited(), true, 'the edit must land between the snapshot read and its write fence');
          assert.equal(await Order.countDocuments({ idempotencyKey: body.idempotencyKey }), 0);
          assert.equal((await Cart.findOne({ userId: buyer._id })).items.length, 1);
          await assertNoReservation();
        } finally {
          hook.restore();
          await scenario.Model.collection.updateOne({ _id: scenario.row._id }, { $set: { [scenario.field]: scenario.restored } });
        }
      });
    });
    await t.test('checkout source fences stay private and preserve catalogue UI versions', async () => {
      const sources = [[Product, product], [ProductVariant, first], [Store, store], [Category, category],
        [Brand, brand], [Warehouse, warehouse], [ShippingZone, zone], [CountrySetting, setting]];
      const before = [];
      for (const [Model, row] of sources) before.push(await Model.findById(row._id).lean());
      await cartWith(); const body = await reviewed();
      const placed = (await post('/api/v1/orders', body).expect(201)).body.order;
      for (let index = 0; index < sources.length; index++) {
        const [Model, row] = sources[index], current = await Model.findById(row._id).lean();
        assert.equal(current.checkoutReadRevision, undefined);
        assert.equal(current.__v, before[index].__v);
        assert.equal(current.updatedAt.getTime(), before[index].updatedAt.getTime());
        assert.ok((await Model.findById(row._id).select('+checkoutReadRevision').lean()).checkoutReadRevision > 0);
      }
      await post(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Release catalogue version fixture' }).expect(200);
      await assertNoReservation();
    });
    await t.test('cancellation rechecks a revoked customer device after its initial order read', async () => {
      await cartWith(); const placed = (await post('/api/v1/orders', await reviewed()).expect(201)).body.order;
      const hook = afterOrderRead(placed.id, () => Device.updateOne({ _id: buyerRequest.device._id }, { $set: { revokedAt: new Date() } }));
      try {
        await assert.rejects(cancelOrder(buyerRequest, placed.id), error => error.code === 'ACCOUNT_UNAVAILABLE');
        assert.equal(hook.edited(), true);
        assert.equal((await Order.findOne({ publicId: placed.id })).cancellationState, 'none');
        assert.equal((await StockItem.findById(stock._id)).reserved, 2);
      } finally {
        hook.restore();
        await Device.updateOne({ _id: buyerRequest.device._id }, { $set: { revokedAt: null } });
      }
      await post(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Release revoked device fixture' }).expect(200);
      await assertNoReservation();
    });
    await t.test('cancellation does not reuse a tracked-order grant removed after its initial read', async () => {
      await cartWith(); const placed = (await post('/api/v1/orders', await reviewed()).expect(201)).body.order;
      const tracked = { session: { orderGrants: { [placed.id]: { level: 'mutate', expiresAt: Date.now() + 60_000 } } }, country: buyerRequest.country };
      const hook = afterOrderRead(placed.id, async () => { delete tracked.session.orderGrants[placed.id]; });
      try {
        await assert.rejects(cancelOrder(tracked, placed.id), error => error.code === 'ORDER_NOT_FOUND');
        assert.equal(hook.edited(), true);
        assert.equal((await Order.findOne({ publicId: placed.id })).cancellationState, 'none');
        assert.equal((await StockItem.findById(stock._id)).reserved, 2);
      } finally { hook.restore(); }
      await post(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Release removed grant fixture' }).expect(200);
      await assertNoReservation();
    });
    await t.test('wallet payment funds seller proceeds from actual customer cash plus platform expense and cancels exactly once', async () => {
      await transaction(session => addLoyaltyPoints({ userId: buyer._id, country: 'UG', points: 1000,
        idempotencyKey: id('seed-points'), type: 'manual_adjustment', reason: 'Isolated checkout verification' }, session));
      issued = await redeemCustomerReward({ user: buyer, country: 'UG', currency: 'UGX', rewardKey: 'goods', idempotencyKey: id('reward-key') });
      await transaction(async session => {
        wallet = await ensureLedgerAccount({ code: 'customer_wallet', type: 'liability', ownerType: 'customer', ownerId: buyer._id,
          ownerPublicId: buyer.publicId, country: 'UG', currency: 'UGX' }, session);
        const cash = await ensureLedgerAccount({ code: 'test_checkout_cash', type: 'asset', ownerType: 'platform',
          ownerPublicId: 'checkout-verification', country: 'UG', currency: 'UGX' }, session);
        await postLedgerTransaction({ idempotencyKey: id('fund-wallet'), referenceType: 'test_funding', referencePublicId: buyer.publicId,
          country: 'UG', currency: 'UGX', description: 'Actual isolated wallet funding', entries: [
            { account: cash, debitMinor: 20000, creditMinor: 0 }, { account: wallet, debitMinor: 0, creditMinor: 20000 }] }, session);
      });
      await cartWith(); const body = await reviewed({ paymentMethod: 'wallet', rewardPublicId: issued.publicId });
      const placed = (await post('/api/v1/orders', body).expect(201)).body.order;
      assert.equal((await CustomerReward.findById(issued._id)).status, 'reserved');
      const replay = (await post('/api/v1/orders', body).expect(201)).body.order; assert.equal(replay.id, placed.id);
      const paymentBody = { idempotencyKey: id('payment-key') }, path = `/api/v1/orders/${placed.id}/payment-intents`;
      const paid = (await post(path, paymentBody).expect(201)).body.payment;
      assert.equal(paid.status, 'succeeded');
      const order = await Order.findOne({ publicId: placed.id }).lean();
      assert.equal(order.fundingSnapshot.rewardGoodsMinor, 1999);
      assert.equal(order.fundingSnapshot.clubShippingMinor, 1000);
      const sellerOrder = await SellerOrder.findOne({ orderId: order._id }).lean(), line = sellerOrder.items[0];
      assert.equal(line.customerPaidMinor + line.platformContributionMinor, 10000);
      assert.equal(line.platformFeeMinor + line.sellerReceivableMinor, 10000);
      assert.equal(line.platformContributionMinor, 1999);
      const ledger = await LedgerTransaction.findOne({ idempotencyKey: `payment:${paid.id}` }).lean();
      const expense = await LedgerAccount.findOne({ code: 'platform_rewards_expense', country: 'UG', currency: 'UGX' });
      assert.equal(ledger.entries.find(entry => String(entry.accountId) === String(wallet._id)).debitMinor, order.totals.totalMinor);
      assert.equal(ledger.entries.find(entry => String(entry.accountId) === String(expense._id)).debitMinor, 2999);
      assert.equal(await accountBalanceMinor(wallet._id), 20000 - order.totals.totalMinor);
      await post(path, paymentBody).expect(201);
      assert.equal(await LedgerTransaction.countDocuments({ idempotencyKey: `payment:${paid.id}` }), 1);
      assert.equal(await Shipment.countDocuments({ orderId: order._id }), 1);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'used');
      assert.equal(await FinancialDocument.countDocuments({ orderId: order._id, type: 'payment_receipt' }), 1);
      assert.ok(await LoyaltyEntry.exists({ idempotencyKey: `order:${order.publicId}:loyalty` }));
      await post(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Cancel before carrier collection' }).expect(200);
      await post(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Replay original cancellation' }).expect(200);
      assert.equal(await accountBalanceMinor(wallet._id), 20000);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      assert.equal((await StockItem.findById(stock._id)).onHand, 50);
      assert.equal((await Order.findById(order._id)).refundState, 'complete');
    });
    await t.test('COD commits inventory before collection and unpaid cancellation releases its reward', async () => {
      await cartWith(); const body = await reviewed({ rewardPublicId: issued.publicId });
      const placed = (await post('/api/v1/orders', body).expect(201)).body.order;
      const payment = (await post(`/api/v1/orders/${placed.id}/payment-intents`, { idempotencyKey: id('cod-key') }).expect(201)).body.payment;
      assert.equal(payment.status, 'pending_collection');
      assert.equal((await StockItem.findById(stock._id)).onHand, 48);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'reserved');
      assert.equal(await LedgerTransaction.countDocuments({ idempotencyKey: `payment:${payment.id}` }), 0);
      await post(`/api/v1/orders/${placed.id}/cancel`, { reason: 'Cancel unpaid COD before carrier pickup' }).expect(200);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      assert.equal((await StockItem.findById(stock._id)).onHand, 50);
      assert.equal((await PaymentIntent.findOne({ publicId: payment.id })).status, 'cancelled');
    });
    await t.test('funded review preserves tax after seller promotions and charges only the remaining customer cash', async () => {
      await CountrySetting.updateOne({ code: 'UG' }, { $set: { taxBps: 1500 }, $inc: { __v: 1 } });
      const promotion = await SellerPromotion.create({ publicId: id('spr'), storeId: store._id, storePublicId: store.publicId,
        country: 'UG', currency: 'UGX', type: 'quantity_break', name: 'Seller-funded quantity promotion',
        minQuantity: 2, fixedDiscountMinor: 1000, status: 'active', startsAt: new Date(Date.now() - 60_000), createdByUserId: owner._id });
      try {
        const opening = await accountBalanceMinor(wallet._id), f = await fundedPaidOrder();
        assert.equal(f.review.delivery.taxMinor, 1650);
        assert.equal(f.review.totals.taxMinor, 1650, 'tax uses 9000 seller-net goods plus 2000 gross delivery');
        assert.equal(f.order.totals.taxMinor, 1650);
        assert.equal(f.order.totals.totalMinor, 9651);
        assert.equal(f.order.totals.discountMinor, 2999);
        const line = f.sellerOrder.items[0];
        assert.equal(line.customerPaidMinor, 7001);
        assert.equal(line.platformContributionMinor, 1999);
        assert.equal(line.sellerReceivableMinor + line.platformFeeMinor, 9000);
        const debit = f.original.entries.reduce((sum, entry) => sum + entry.debitMinor, 0);
        const credit = f.original.entries.reduce((sum, entry) => sum + entry.creditMinor, 0);
        assert.equal(debit, f.order.totals.totalMinor + 2999);
        assert.equal(credit, 9000 + 2000 + 1650);
        assert.equal(debit, credit);
        assert.equal(await accountBalanceMinor(wallet._id), opening - 9651);
        await post(`/api/v1/orders/${f.order.publicId}/cancel`, { reason: 'Release seller and platform funding tax fixture' }).expect(200);
        assert.equal(await accountBalanceMinor(wallet._id), opening);
        assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      } finally { await SellerPromotion.updateOne({ _id: promotion._id }, { $set: { status: 'paused' } }); }
    });
    await t.test('partial refund followed by cancellation reverses exactly the remaining original tax, shipping, fee, seller and subsidy', async () => {
      await CountrySetting.updateOne({ code: 'UG' }, { $set: { taxBps: 1500 }, $inc: { __v: 1 } });
      const opening = await accountBalanceMinor(wallet._id), f = await fundedPaidOrder();
      assert.equal(f.review.totals.taxMinor, 1800);
      assert.equal(f.order.totals.taxMinor, 1800, 'platform goods and shipping funding preserve the 12000 taxable base');
      assert.equal(f.order.totals.totalMinor, 10801);
      const originalDebits = f.original.entries.reduce((sum, entry) => sum + entry.debitMinor, 0);
      const originalCredits = f.original.entries.reduce((sum, entry) => sum + entry.creditMinor, 0);
      assert.equal(originalDebits, f.order.totals.totalMinor + 2999);
      assert.equal(originalCredits, 10000 + 2000 + 1800, 'cash plus platform expense funds goods, gross shipping and original tax');
      assert.equal(originalDebits, originalCredits);
      const partial = await partialRefund(f);
      assert.equal(partial.status, 'completed');
      await assert.rejects(createRefund(financeRequest, { orderId: f.order.publicId, amountMinor: 1,
        reason: 'Reject an unallocated ordinary partial refund', idempotencyKey: id('unallocated') }),
      error => error.code === 'PARTIAL_REFUND_ALLOCATION_REQUIRED');
      const cancelled = (await post(`/api/v1/orders/${f.order.publicId}/cancel`, { reason: 'Cancel after reviewed partial reimbursement' }).expect(200)).body.order;
      assert.equal(cancelled.paymentState, 'refunded');
      assert.equal(cancelled.cancellationState, 'cancelled');
      const remaining = await Refund.findOne({ idempotencyKey: `cancel:${f.order.publicId}` }).lean();
      assert.equal(remaining.status, 'completed');
      assert.equal(remaining.amountMinor, f.order.totals.totalMinor - partial.amountMinor);
      assert.equal(remaining.settlementMode, 'cancellation_remainder');
      assert.equal(remaining.allocations.length, 0);
      assert.equal(remaining.cancellationSettlement.originalLedgerPublicId, f.original.publicId);
      assert.deepEqual(remaining.cancellationSettlement.completedRefunds.map(row => row.refundPublicId), [partial.publicId]);
      const refunds = await LedgerTransaction.find({ idempotencyKey: { $in: [`refund:${partial.publicId}`, `refund:${remaining.publicId}`] } }).lean();
      assert.equal(refunds.length, 2);
      assert.ok(postingNet([f.original, ...refunds]).every(value => value === 0));
      assert.equal(await accountBalanceMinor(wallet._id), opening);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      assert.equal((await StockItem.findById(stock._id)).onHand, 50);
      const replay = await createRefund(buyerRequest, { orderId: f.order.publicId, reason: remaining.reason, idempotencyKey: remaining.idempotencyKey });
      assert.equal(replay.publicId, remaining.publicId);
      assert.equal(await LedgerTransaction.countDocuments({ idempotencyKey: `refund:${remaining.publicId}` }), 1);
      assert.equal(await accountBalanceMinor(wallet._id), opening);
    });
    await t.test('a real refund reserved after the cancellation transaction snapshot forces a fresh-state retry', async () => {
      const opening = await accountBalanceMinor(wallet._id), f = await fundedPaidOrder();
      const refundInput = { orderId: f.order.publicId, amountMinor: 1001, reason: 'Independent refund reserved before customer cancellation',
        idempotencyKey: id('concurrent-partial'), allocations: [{ storePublicId: f.sellerOrder.storePublicId,
          orderLineId: f.sellerOrder.items[0].orderLineId, grossMinor: 1001 }] };
      const hook = afterOrderRead(f.order.publicId, async () => {
        const failure = t.mock.method(FinancialDocument, 'create', async () => { throw new Error('Concurrent refund document temporarily unavailable'); });
        try { await assert.rejects(createRefund(financeRequest, refundInput), /temporarily unavailable/); }
        finally { failure.mock.restore(); }
      }, true);
      try {
        await assert.rejects(cancelOrder(buyerRequest, f.order.publicId), error => error.code === 'ORDER_CANCELLATION_STATE');
        assert.equal(hook.edited(), true);
        const held = await Order.findById(f.order._id).lean();
        assert.equal(held.refundState, 'processing');
        assert.equal(held.cancellationState, 'none');
        assert.equal(held.fulfillmentState, 'unfulfilled');
        assert.equal((await StockItem.findById(stock._id)).onHand, 48);
        assert.notEqual((await Shipment.findOne({ orderId: f.order._id })).status, 'cancelled');
        assert.equal((await Refund.findOne({ idempotencyKey: refundInput.idempotencyKey })).status, 'processing');
      } finally { hook.restore(); }
      await createRefund(financeRequest, refundInput);
      await post(`/api/v1/orders/${f.order.publicId}/cancel`, { reason: 'Release concurrent partial refund fixture' }).expect(200);
      assert.equal(await accountBalanceMinor(wallet._id), opening);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      assert.equal((await StockItem.findById(stock._id)).onHand, 50);
    });
    await t.test('a crashed remaining-refund attempt retains its hold and rejects altered source lineage before a safe retry', async () => {
      const opening = await accountBalanceMinor(wallet._id), f = await fundedPaidOrder(), partial = await partialRefund(f);
      const failure = t.mock.method(FinancialDocument, 'create', async () => { throw new Error('Credit note storage temporarily unavailable'); });
      try { await post(`/api/v1/orders/${f.order.publicId}/cancel`, { reason: 'Retain cancellation refund while accounting retries' }).expect(200); }
      finally { failure.mock.restore(); }
      const held = await Refund.findOne({ idempotencyKey: `cancel:${f.order.publicId}` }).lean();
      assert.equal(held.status, 'processing');
      assert.equal(await LedgerTransaction.countDocuments({ idempotencyKey: `refund:${held.publicId}` }), 0);
      assert.equal((await PaymentIntent.findOne({ publicId: f.payment.id })).refundReservedMinor, held.amountMinor);
      const retry = { orderId: f.order.publicId, idempotencyKey: held.idempotencyKey, reason: held.reason };
      const heldBalance = await accountBalanceMinor(wallet._id);
      await Refund.collection.updateOne({ _id: held._id }, { $set: { 'cancellationSettlement.sourceHash': '0'.repeat(64) } });
      await assert.rejects(createRefund(buyerRequest, retry), error => error.code === 'REFUND_CANCELLATION_SOURCE_CHANGED');
      assert.equal(await accountBalanceMinor(wallet._id), heldBalance);
      assert.equal(await LedgerTransaction.countDocuments({ idempotencyKey: `refund:${held.publicId}` }), 0);
      await Refund.collection.updateOne({ _id: held._id }, { $set: { cancellationSettlement: held.cancellationSettlement } });
      const completed = await createRefund(buyerRequest, retry);
      assert.equal(completed.status, 'completed');
      const refundLedgers = await LedgerTransaction.find({ idempotencyKey: { $in: [`refund:${partial.publicId}`, `refund:${held.publicId}`] } }).lean();
      assert.ok(postingNet([f.original, ...refundLedgers]).every(value => value === 0));
      assert.equal(await accountBalanceMinor(wallet._id), opening);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      assert.equal((await PaymentIntent.findOne({ publicId: f.payment.id })).refundReservedMinor, 0);
    });
    await t.test('a selected reward can be reused after its old order expires on a different SKU', async () => {
      const reward = { rewardPublicId: issued.publicId };
      const held = await placeHeldOrder(second, reward);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'reserved');
      await cartWith();
      const short = await post('/api/v1/checkout/review', input(reward)).expect(409);
      assert.equal(short.body.error.code, 'REWARD_UNAVAILABLE');
      assert.equal(await reservationStatus(held), 'active');
      await expireHeldOrder(held);
      await reviewed(reward);
      assert.equal((await CustomerReward.findById(issued._id)).status, 'issued');
      assert.equal((await Order.findById(held._id)).status, 'expired');
      assert.equal(await reservationStatus(held), 'expired');
      await assertNoReservation();
    });
    await t.test('only blocking expired holds are released during checkout and concurrent placement does not release twice', async () => {
      const unrelated = await placeHeldOrder(second);
      await expireHeldOrder(unrelated);
      const blocking = await placeHeldOrder(first);
      assert.equal(await reservationStatus(unrelated), 'active', 'checkout with available stock leaves the marketplace backlog for the worker');

      await cartWith();
      await StockItem.updateOne({ _id: stock._id }, { $set: { onHand: 2 } });
      const short = await post('/api/v1/checkout/review', input()).expect(409);
      assert.equal(short.body.error.code, 'INSUFFICIENT_STOCK');
      assert.equal(await reservationStatus(blocking), 'active', 'a live hold still blocks checkout');

      await expireHeldOrder(blocking);
      const body = await reviewed();
      assert.equal(await reservationStatus(blocking), 'expired');
      assert.equal((await Order.findById(blocking._id)).status, 'expired');
      assert.equal((await SellerOrder.findOne({ orderId: blocking._id })).status, 'expired');

      const lateHold = id('rsv');
      await transaction(async session => {
        await StockItem.updateOne({ _id: stock._id }, { $inc: { reserved: 2, __v: 1 } }, { session });
        await InventoryReservation.create([{ publicId: lateHold, idempotencyKey: id('reserve'), storeId: store._id,
          stockItemId: stock._id, variantId: first._id, quantity: 2, status: 'active',
          expiresAt: new Date(Date.now() - 30_000), actorUserId: owner._id }], { session });
      });
      const responses = await Promise.all([post('/api/v1/orders', body), post('/api/v1/orders', body)]);
      for (const response of responses) assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(responses[0].body.order.id, responses[1].body.order.id);
      assert.equal(await Order.countDocuments({ idempotencyKey: body.idempotencyKey }), 1);
      assert.equal((await InventoryReservation.findOne({ publicId: lateHold })).status, 'expired');
      assert.equal((await StockItem.findById(stock._id)).reserved, 2);
      assert.equal(await reservationStatus(unrelated), 'active');

      await releaseExpiredReservations();
      assert.equal(await reservationStatus(unrelated), 'expired');
      assert.equal((await StockItem.findById(stock._id)).reserved, 2, 'the worker leaves the new hold in place');
      await post(`/api/v1/orders/${responses[0].body.order.id}/cancel`, { reason: 'Release scoped checkout fixture' }).expect(200);
      await StockItem.updateOne({ _id: stock._id }, { $set: { onHand: 50 } });
      await assertNoReservation();
    });
    await t.test('simultaneous same-key placement returns one order to both callers', async () => {
      await cartWith(); const body = await reviewed();
      const responses = await Promise.all([post('/api/v1/orders', body), post('/api/v1/orders', body)]);
      for (const response of responses) assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(responses[0].body.order.id, responses[1].body.order.id);
      assert.equal(await Order.countDocuments({ userId: buyer._id, idempotencyKey: body.idempotencyKey }), 1);
      assert.equal((await StockItem.findById(stock._id)).reserved, 2);
      await post(`/api/v1/orders/${responses[0].body.order.id}/cancel`, { reason: 'Release concurrent checkout fixture' }).expect(200);
      await assertNoReservation();
    });
    await t.test('mobile checkout returns the created identifier needed for payment', async () => {
      const login = await request(app).post('/api/v1/mobile/auth/login').send({ identity: buyer.email, password,
        deviceName: 'Recovery mobile client', platform: 'android' }).expect(201);
      const authorization = `Bearer ${login.body.accessToken}`;
      const mobilePost = (path, body) => request(app).post(path).set('Authorization', authorization).send(body);
      await mobilePost('/api/v1/mobile/cart/items', { productId: product.publicId, variantId: second.publicId, quantity: 1 }).expect(201);
      const body = input(), review = await mobilePost('/api/v1/mobile/checkout/review', body).expect(200);
      const response = await mobilePost('/api/v1/mobile/orders', { ...body, checkoutId: review.body.review.checkoutId,
        idempotencyKey: id('mobile-order') }).expect(201);
      assert.ok(response.body.order.id, 'mobile create response must identify its committed order');
      const order = await Order.findOne({ publicId: response.body.order.id, userId: buyer._id });
      assert.ok(order);
      const payment = await mobilePost(`/api/v1/mobile/orders/${order.publicId}/payment-intents`, { idempotencyKey: id('mobile-payment') }).expect(201);
      assert.equal(payment.body.payment.status, 'pending_collection');
    });
    await t.test('a gift is paid by the giver; the receiver chooses where and when from a private link and never sees a price', async () => {
      const { GiftOrder, Notification } = models;
      // Its own goods, so the stock counts other checks rely on stay put.
      const giftProduct = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: owner._id, categoryId: category._id, brandId: brand._id,
        title: 'Birthday kitenge wrap', slug: id('gift'), description: 'Isolated gift regression product', countries: ['UG'], status: 'published', publishedAt: new Date(),
        moderation: { riskLevel: 'high', secondReviewRequired: false, firstApprovalByUserId: reviewerA._id, firstApprovalAt: new Date(), reviewedByUserId: reviewerB._id, reviewedAt: new Date() } });
      const giftVariant = await ProductVariant.create({ publicId: id('var'), productId: giftProduct._id, storeId: store._id, title: 'Size L', sku: id('GIFT'), priceMinor: 7300, costMinor: 700, currency: 'UGX', active: true });
      await StockItem.create({ publicId: id('stk'), storeId: store._id, warehouseId: warehouse._id, variantId: giftVariant._id, onHand: 5, reserved: 0 });
      await transaction(async session => {
        const cash = await ensureLedgerAccount({ code: 'test_checkout_cash', type: 'asset', ownerType: 'platform', ownerPublicId: 'checkout-verification', country: 'UG', currency: 'UGX' }, session);
        await postLedgerTransaction({ idempotencyKey: id('fund-wallet'), referenceType: 'test_funding', referencePublicId: buyer.publicId, country: 'UG', currency: 'UGX',
          description: 'Gift wallet funding', entries: [{ account: cash, debitMinor: 30000, creditMinor: 0 }, { account: wallet, debitMinor: 0, creditMinor: 30000 }] }, session);
      });
      await browser.delete('/api/v1/cart').set('x-csrf-token', csrf).expect(200);
      await post('/api/v1/cart/items', { productId: giftProduct.publicId, variantId: giftVariant.publicId, quantity: 1 }).expect(200);
      const receiverContact = { fullName: 'Mama Akello', email: buyer.email, phone: '0772 555 111', address: 'The receiver will confirm the address', city: 'Kampala', country: 'Uganda', note: '' };
      const details = { deliveryMethod: 'standard', paymentMethod: 'wallet', city: 'Kampala', contact: receiverContact, gift: { from: 'Simon', message: 'Happy birthday, Mama!' } };
      // A gift is paid before it is sent, and it is delivered.
      assert.equal((await post('/api/v1/checkout/review', { ...details, paymentMethod: 'cod' }).expect(409)).body.error.code, 'GIFT_PAYMENT_REQUIRED');
      assert.equal((await post('/api/v1/checkout/review', { ...details, deliveryMethod: 'pickup' }).expect(409)).body.error.code, 'GIFT_DELIVERY_REQUIRED');
      await post('/api/v1/checkout/review', { ...details, gift: { from: '', message: '' } }).expect(422);
      const review = (await post('/api/v1/checkout/review', details).expect(200)).body;
      const placed = (await post('/api/v1/orders', { ...details, checkoutId: review.checkoutId, idempotencyKey: id('gift-order') }).expect(201)).body.order;
      const record = await GiftOrder.findOne({ orderPublicId: placed.id }).select('+tokenEncrypted').lean();
      assert.deepEqual([record.from, record.message, record.receiverName, record.city, record.status], ['Simon', 'Happy birthday, Mama!', 'Mama Akello', 'Kampala', 'waiting']);
      assert.ok((await Order.findOne({ publicId: placed.id }).lean()).timeline.some(entry => entry.type === 'gift'));
      // The giver's order page carries the link to send.
      const giverView = (await browser.get(`/api/v1/orders/${placed.id}`).set('Accept', 'application/json').expect(200)).body.order.gift;
      assert.match(giverView.link, /^\/gift\/[A-Za-z0-9_-]{20,}$/);
      assert.deepEqual([giverView.firstName, giverView.status, giverView.from], ['Mama', 'waiting', 'Simon']);
      assert.ok(!record.tokenEncrypted.includes(giverView.link.slice(6)), 'the link secret is stored encrypted');
      const receiver = request.agent(app);
      const unpaid = await receiver.get(giverView.link).expect(200);
      assert.match(unpaid.text, /Simon sent you a gift/);
      assert.match(unpaid.text, /Happy birthday, Mama!/);
      assert.match(unpaid.text, /Birthday kitenge wrap/);
      assert.match(unpaid.text, /still being paid for/);
      assert.doesNotMatch(unpaid.text, /7,300|7300|USh|UGX\s?\d/, 'the receiver never sees a price');
      const receiverCsrf = unpaid.text.match(/id="giftCsrf" type="hidden" value="([^"]+)"/)?.[1] || (await receiver.get('/api/v1/cart').expect(200)).body.csrfToken;
      const answer = body => receiver.post(`/api/v1/gifts/${giverView.link.slice(6)}`).set('Accept', 'application/json').set('x-csrf-token', receiverCsrf).send(body);
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const choice = { address: 'Plot 4, Ntinda Road', landmark: 'Opposite Shell', day: tomorrow, window: 'morning', otherPhone: '0772 555 222',
        riderNote: 'Call at the gate', optionRequest: 'Size M if you have it', pin: { lat: 0.35, lng: 32.61, accuracy: 20 } };
      assert.equal((await answer(choice).expect(409)).body.error.code, 'GIFT_NOT_READY');

      const paid = (await post(`/api/v1/orders/${placed.id}/payment-intents`, { idempotencyKey: id('gift-payment') }).expect(201)).body.payment;
      assert.equal(paid.status, 'succeeded');
      const ready = await receiver.get(giverView.link).expect(200);
      assert.match(ready.text, /id="giftForm"/);
      assert.match(ready.text, /Delivery in <strong>Kampala<\/strong>/);
      assert.doesNotMatch(ready.text, /7,300|7300|USh|UGX\s?\d/);
      // A day on, a giver whose receiver has not answered is reminded once.
      const { remindGifts } = await import('../src/services/gifts.js');
      await GiftOrder.collection.updateOne({ _id: record._id }, { $set: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
      assert.deepEqual(await remindGifts(), { reminded: 1 });
      assert.deepEqual(await remindGifts(), { reminded: 0 });
      assert.ok(await Notification.exists({ userId: buyer._id, type: 'gift.reminder' }));
      assert.equal((await answer({ ...choice, address: '', landmark: '' }).expect(422)).body.error.code, 'GIFT_ADDRESS_REQUIRED');
      assert.equal((await answer({ ...choice, day: '2020-01-01' }).expect(422)).body.error.code, 'GIFT_DAY_INVALID');
      assert.equal((await answer(choice).expect(200)).body.gift.status, 'confirmed');
      // Sellers and riders read the order's address and note, so the choice reaches them.
      const delivered = await Order.findOne({ publicId: placed.id }).lean();
      assert.equal(delivered.contact.address, 'Plot 4, Ntinda Road');
      for (const part of ['Gift for Mama Akello', 'Best time:', 'morning', 'Landmark: Opposite Shell', 'Map pin: https://maps.google.com/?q=0.35,32.61', 'Also call: +256772555222', 'Call at the gate', 'Receiver asks, if possible: Size M if you have it']) {
        assert.ok(delivered.contact.note.includes(part), `${part} reaches the seller and rider`);
      }
      assert.ok(delivered.timeline.some(entry => entry.type === 'gift_confirmed'));
      assert.ok(await Notification.exists({ userId: buyer._id, type: 'gift.confirmed' }), 'the giver hears that the receiver answered');
      const giverAfter = (await browser.get(`/api/v1/orders/${placed.id}`).set('Accept', 'application/json').expect(200)).body.order.gift;
      assert.equal(giverAfter.status, 'confirmed');
      assert.match(giverAfter.when, /morning/);
      // Once the parcel leaves the seller, the answers are fixed.
      await Order.updateOne({ publicId: placed.id }, { $set: { fulfillmentState: 'shipped' } });
      assert.equal((await answer({ ...choice, window: 'evening' }).expect(409)).body.error.code, 'GIFT_LOCKED');
      assert.match((await receiver.get(giverView.link).expect(200)).text, /Your gift is on the way/);
      assert.match((await receiver.get('/gift/not-a-real-gift-link-123').expect(404)).text, /This gift link does not work/);
    });
  } finally {
    try { await mongoose.connection.dropDatabase(); }
    finally { await mongoose.disconnect(); }
  }
});
