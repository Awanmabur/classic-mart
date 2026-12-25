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

test('try at the door: the buyer pays cash only for what they keep, and Finance refunds the rest once it is back', { skip: !uri, timeout: 240_000 }, async () => {
  const target = new URL(uri); assert.equal(target.hostname, '127.0.0.1'); assert.match(target.pathname, /verification|test/i);
  const suffix = crypto.randomBytes(7).toString('hex');
  await mongoose.connect(uri, { dbName: 'classicmart_door_trial_test_' + suffix });
  const transports = [];
  try {
    const { createApp } = await import('../src/app.js');
    const { User, CountrySetting, DeliveryProfile, Store, Category, Product, ProductVariant, Warehouse, StockItem, InventoryReservation, Order, SellerOrder,
      Shipment, Parcel, DeliveryOffer, EvidenceDocument, PaymentIntent, LedgerAccount, LedgerTransaction, Refund } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { beginMfaEnrollment, confirmMfaEnrollment, totpCode } = await import('../src/services/mfa.js');
    const { ensureShipmentForOrder, createWarehouseTask, executeWarehouseTask } = await import('../src/services/logistics.js');
    const { accountBalanceMinor } = await import('../src/services/money.js');
    const { publishedProduct } = await import('../src/services/storefront.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = createApp(null), password = 'Door-' + suffix + '-A1!', passwordHash = await hashPassword(password);
    let sequence = 0;
    const id = prefix => `${prefix}_${suffix}_${++sequence}`;
    const json = client => client.set('Accept', 'application/json');
    async function actor(role, { mfa = role !== 'customer' } = {}) {
      const index = ++sequence, email = `door-${suffix}-${index}@example.com`, phone = '+25673' + String(index).padStart(7, '0');
      let user = await User.create({ publicId: id('usr'), name: role + ' door ' + index, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash, role, country: 'UG', currency: 'UGX', locale: 'en-UG', emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
        consents: { terms: true, privacy: true, recordedAt: new Date() } });
      let codes = [];
      if (mfa) { const pending = await beginMfaEnrollment(user._id, password), confirmed = await confirmMfaEnrollment(user._id, totpCode(pending.secret)); user = confirmed.user; codes = confirmed.codes; }
      const transport = new http.Agent({ localAddress: '127.0.0.' + (150 + (index % 90)), keepAlive: false }); transports.push(transport);
      const client = request.agent(app).use(req => req.agent(transport));
      const form = await client.get('/login').expect(200);
      await client.post('/login').type('form').send({ email, password, _csrf: csrf(form.text) }).expect(302);
      if (mfa) { const challenge = await client.get('/mfa').expect(200); await client.post('/mfa').type('form').send({ code: codes[0], _csrf: csrf(challenge.text) }).expect(302); }
      return { user, client };
    }
    const tokenFor = async (entry, path) => csrf((await entry.client.get(path).expect(200)).text);
    const post = (entry, path, body, token) => json(entry.client.post(path)).set('x-csrf-token', token).send(body);
    const image = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#2f7d4f' } }).jpeg().toBuffer();
    async function upload(entry, path, version, documentType, token, extra = {}) {
      let form = json(entry.client.post(path)).field('_csrf', token).field('version', String(version));
      if (documentType) form = form.field('documentType', documentType);
      for (const [key, value] of Object.entries(extra)) form = form.field(key, String(value));
      await form.attach('document', image, { filename: 'proof.jpg', contentType: 'image/jpeg' }).expect(200);
    }

    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true, growth: { loyaltyEnabled: false, referralEnabled: false } });
    const customer = await actor('customer'), carrier = await actor('delivery'), warehouseActor = await actor('warehouse'), finance = await actor('finance'), finance2 = await actor('finance'), seller = await actor('seller');
    // The first visit to the seller workspace opens the seller's store.
    await seller.client.get('/seller/messages').expect(200);
    const store = await Store.findOneAndUpdate({ ownerUserId: seller.user._id }, { $set: { status: 'verified' } }, { new: true });
    const warehouse = await Warehouse.create({ publicId: id('wh'), storeId: store._id, ownerUserId: seller.user._id, name: 'Fashion warehouse', country: 'UG', city: 'Kampala', address: 'Plot 9 Garden Road', active: true });
    const category = await Category.create({ publicId: id('cat'), name: 'Clothes', slug: id('clothes'), countries: ['UG'], active: true });
    const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: seller.user._id, categoryId: category._id, title: 'Linen Shirt', slug: id('shirt'), description: 'A linen shirt in three sizes.', countries: ['UG'], status: 'published', publishedAt: new Date() });
    const variant = await ProductVariant.create({ publicId: id('var'), productId: product._id, storeId: store._id, sku: id('sku').toUpperCase(), title: 'Medium', priceMinor: 5000, costMinor: 2000, currency: 'UGX', active: true });
    const stock = await StockItem.create({ publicId: id('stk'), warehouseId: warehouse._id, storeId: store._id, variantId: variant._id, onHand: 20 });

    // The seller turns on try at the door; the storefront says so.
    const sellerToken = await tokenFor(seller, '/seller/products/' + product.publicId);
    await post(seller, `/seller/products/${product.publicId}/door-trial`, { version: product.__v, doorTrial: 'true' }, sellerToken).expect(302);
    const switched = await Product.findById(product._id).lean();
    assert.equal(switched.doorTrial, true);
    assert.equal(switched.status, 'published', 'turning it on does not send the product back to review');
    assert.equal((await publishedProduct(product.publicId, { code: 'UG', currency: 'UGX', name: 'Uganda' }))?.doorTrial, true);
    const sellerPage = await seller.client.get('/seller/products/' + product.publicId).expect(200);
    assert.match(sellerPage.text, /Let buyers try this at the door/);

    // A cash order for three shirts, all marked for trying at the door.
    const reservation = await InventoryReservation.create({ publicId: id('rsv'), idempotencyKey: id('reservation'), storeId: store._id, stockItemId: stock._id,
      variantId: variant._id, quantity: 3, status: 'committed', committedAt: new Date(), expiresAt: new Date(Date.now() + 600_000), actorUserId: customer.user._id });
    const item = { linePublicId: id('line'), productId: product._id, variantId: variant._id, storeId: store._id, reservationPublicId: reservation.publicId,
      productPublicId: product.publicId, variantPublicId: variant.publicId, storePublicId: store.publicId, title: product.title, variantTitle: variant.title, sku: variant.sku,
      quantity: 3, unitPriceMinor: 5000, unitCostMinor: 2000, costSnapshotStatus: 'captured', lineTotalMinor: 15000, currency: 'UGX', doorTrial: true };
    const order = await Order.create({ publicId: id('ord'), idempotencyKey: id('order'), checkoutId: id('checkout'), cartPublicId: id('cart'), sessionKey: id('session'),
      userId: customer.user._id, country: 'UG', status: 'confirmed', paymentState: 'pending', paymentMethod: 'cod', deliveryMethod: 'standard',
      contact: { fullName: customer.user.name, email: customer.user.email, phone: customer.user.phone, address: 'Plot 3 Hill Road', city: 'Kampala', country: 'UG' },
      totals: { subtotalMinor: 15000, shippingMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 15000, currency: 'UGX' }, items: [item], reservationExpiresAt: new Date(Date.now() + 600_000) });
    await SellerOrder.create({ publicId: id('sord'), orderId: order._id, orderPublicId: order.publicId, storeId: store._id, storePublicId: store.publicId, country: 'UG', status: 'confirmed',
      subtotalMinor: 15000, platformFeeMinor: 1500, currency: 'UGX', items: [{ ...item, orderLineId: item.linePublicId, grossMinor: 15000, customerPaidMinor: 15000, platformFeeMinor: 1500, sellerReceivableMinor: 13500 }] });
    await PaymentIntent.create({ publicId: id('pay'), orderId: order._id, orderPublicId: order.publicId, country: 'UG', idempotencyKey: id('payment'), provider: 'cod', method: 'cod', status: 'pending_collection', amountMinor: 15000, currency: 'UGX' });
    const shipment = await ensureShipmentForOrder(order, store.ownerUserId), parcel = await Parcel.findOne({ shipmentId: shipment._id });

    // An approved rider who may carry cash.
    const token = await tokenFor(carrier, '/delivery'), warehouseToken = await tokenFor(warehouseActor, '/warehouse/carriers');
    await post(carrier, '/delivery/profile', { transport: 'bicycle', serviceAreas: 'Kampala', version: 0, action: 'save' }, token).expect(200);
    let profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
    await upload(carrier, '/delivery/profile/evidence', profile.__v, 'identity', token);
    profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
    await post(carrier, '/delivery/profile', { transport: 'bicycle', serviceAreas: 'Kampala', version: profile.__v, action: 'submit' }, token).expect(200);
    profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
    await post(warehouseActor, `/warehouse/carriers/${profile.publicId}/review`, { version: profile.__v, decision: 'approve', codEnabled: 'true', reason: 'Identity and bicycle checked in person.' }, warehouseToken).expect(200);
    profile = await DeliveryProfile.findOne({ userId: carrier.user._id });
    await post(carrier, '/delivery/availability', { version: profile.__v, available: 'true' }, token).expect(200);
    for (const type of ['pick', 'pack', 'dispatch']) {
      const task = await createWarehouseTask({ warehouseId: warehouse._id, storeId: store._id, orderId: order._id, shipmentId: shipment._id, parcelId: parcel._id,
        stockItemId: stock._id, variantId: variant._id, type, assignedUserId: warehouseActor.user._id, quantity: type === 'pick' ? 3 : 0 });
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

    // At the door: the rider sees what may be tried and records what came back.
    let job = (await json(carrier.client.get('/delivery/jobs?record=' + row.publicId)).expect(200)).body.selected;
    assert.equal(job.doorTrial.editable, true);
    assert.deepEqual(job.doorTrial.lines.map(line => [line.title, line.quantity, line.returned]), [['Linen Shirt (Medium)', 3, 0]]);
    const html = await carrier.client.get('/delivery/jobs?record=' + row.publicId).expect(200);
    assert.match(html.text, /Try at the door[\s\S]*Save what was given back/);
    const refusedAll = await post(carrier, `/delivery/jobs/${row.publicId}/door-return`, { version: row.__v, [`back:${item.linePublicId}`]: '3' }, token).expect(409);
    assert.equal(refusedAll.body.error.code, 'DOOR_RETURN_ALL');
    await post(carrier, `/delivery/jobs/${row.publicId}/door-return`, { version: row.__v, 'back:oli_not_in_order': '1' }, token).expect(422);
    await post(carrier, `/delivery/jobs/${row.publicId}/door-return`, { version: row.__v, [`back:${item.linePublicId}`]: '2' }, token).expect(200);
    row = await Shipment.findById(shipment._id);
    assert.equal(row.doorReturn.amountMinor, 10000);
    assert.equal(row.doorReturn.lines[0].quantity, 2);
    job = (await json(carrier.client.get('/delivery/jobs?record=' + row.publicId)).expect(200)).body.selected;
    assert.equal(job.doorTrial.codDueMinor, 5000, 'the rider collects cash only for the shirt kept');

    // Delivery confirms with the buyer's code; cash collected is for one shirt.
    const deliveryCode = (await json(customer.client.get('/api/v1/orders/' + order.publicId)).expect(200)).body.order.shipment.deliveryCode;
    await upload(carrier, `/delivery/jobs/${row.publicId}/evidence`, row.__v, 'delivery_photo', token);
    row = await Shipment.findById(shipment._id);
    await post(carrier, `/delivery/jobs/${row.publicId}/delivered`, { version: row.__v, proofCode: deliveryCode }, token).expect(200);
    row = await Shipment.findById(shipment._id);
    assert.equal(row.status, 'delivered');
    assert.equal(row.cod.collectedMinor, 5000);
    let saved = await Order.findById(order._id).lean();
    assert.equal(saved.items[0].deliveredQuantity, 1);
    assert.equal(saved.items[0].doorReturnedQuantity, 2);
    assert.ok(saved.timeline.some(event => event.type === 'fulfilment.door_return'));
    const closed = await post(carrier, `/delivery/jobs/${row.publicId}/door-return`, { version: row.__v, [`back:${item.linePublicId}`]: '1' }, token).expect(409);
    assert.equal(closed.body.error.code, 'DOOR_RETURN_CLOSED');

    // Cash handover and the warehouse receipt for the cash.
    await upload(carrier, `/delivery/jobs/${row.publicId}/cod-handover`, row.__v, '', token, { declaredAmountMinor: 5000 });
    row = await Shipment.findById(shipment._id);
    assert.equal(row.cod.mismatchExceptionPublicId || '', '', 'declaring the reduced cash is not a mismatch');
    await post(warehouseActor, `/warehouse/deliveries/${row.publicId}/review-cod`, { version: row.__v, reason: 'Cash counted and receipt checked.' }, warehouseToken).expect(200);

    // Finance cannot reconcile until the shirts given back are at the warehouse.
    const financeToken = await tokenFor(finance, '/finance/payments');
    const early = await post(finance, `/operations/logistics/shipments/${row.publicId}/reconcile-cod`, {}, financeToken);
    assert.equal(early.status, 409);
    row = await Shipment.findById(shipment._id);
    const opsPage = await warehouseActor.client.get('/warehouse/deliveries?record=' + row.publicId).expect(200);
    assert.match(opsPage.text, /Given back at the door[\s\S]*Received these items/);
    await post(warehouseActor, `/warehouse/deliveries/${row.publicId}/door-return-received`, { version: row.__v, reason: 'Two shirts back, tags on, no damage.' }, warehouseToken).expect(200);
    row = await Shipment.findById(shipment._id);
    assert.ok(row.doorReturn.receivedAt);
    await post(warehouseActor, `/warehouse/deliveries/${row.publicId}/door-return-received`, { version: row.__v, reason: 'Second time should be refused.' }, warehouseToken).expect(409);
    await post(finance, `/operations/logistics/shipments/${row.publicId}/reconcile-cod`, {}, financeToken).expect(303);
    assert.equal((await Order.findById(order._id)).paymentState, 'paid');
    const codTx = await LedgerTransaction.findOne({ idempotencyKey: 'cod:' + row.publicId }).lean();
    assert.equal(codTx.entries.reduce((sum, entry) => sum + entry.debitMinor - entry.creditMinor, 0), 0);

    // Finance refunds the two shirts with one button; a second operator completes it.
    const refundsPage = await json(finance.client.get('/finance/refunds')).expect(200);
    const flow = refundsPage.body.flow || refundsPage.body;
    const ready = flow.doorRefunds;
    assert.equal(ready.length, 1);
    assert.equal(ready[0].amountMinor, 10000);
    assert.equal(ready[0].cash, true);
    const pageHtml = await finance.client.get('/finance/refunds').expect(200);
    assert.match(pageHtml.text, /Given back at the door[\s\S]*Refund these items/);
    const form = { _csrf: csrf(pageHtml.text), idempotencyKey: ready[0].idempotencyKey, orderId: ready[0].orderPublicId, version: ready[0].paymentVersion, amountMinor: ready[0].amountMinor,
      reason: `Given back at the door (${ready[0].shipmentPublicId})`, [`line:${item.linePublicId}`]: ready[0].lines[0].grossMinor };
    const created = await finance.client.post('/finance/refunds').set('accept', 'application/json').type('form').send(form).expect(201);
    const refund = created.body.refund;
    assert.equal(refund.status, 'processing');
    assert.equal(refund.amountMinor, 10000);
    assert.equal((await Refund.findOne({ publicId: refund.publicId })).provider, 'cod_manual');
    const after = await json(finance.client.get('/finance/refunds')).expect(200);
    assert.equal((after.body.flow || after.body).doorRefunds.length, 0, 'a door return is refunded once');
    const view = await finance2.client.get('/finance/refunds?record=' + refund.publicId).expect(200);
    await finance2.client.post('/finance/refunds/' + refund.publicId + '/complete').set('accept', 'application/json').type('form')
      .send({ _csrf: csrf(view.text), version: refund.version, reference: 'not collected at the door' }).expect(200);
    saved = await Order.findById(order._id).lean();
    assert.equal(saved.paymentState, 'partially_refunded');
    // The cash account ends at what the rider handed over.
    const clearing = await LedgerAccount.findOne({ code: 'cod_clearing', country: 'UG', currency: 'UGX' }).lean();
    assert.equal(await accountBalanceMinor(clearing._id), 5000);
    assert.equal(saved.items[0].returnedQuantity, 0, 'door returns do not count as customer returns');
    assert.equal(await EvidenceDocument.countDocuments({ contextPublicId: row.publicId, documentType: 'cod_handover' }) >= 1, true);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    for (const transport of transports) transport.destroy();
  }
});
