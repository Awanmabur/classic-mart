import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
process.env.PESAPAL_BASE_URL = 'https://pay-in-parts-test.invalid';
process.env.PESAPAL_CONSUMER_KEY = crypto.randomBytes(16).toString('hex');
process.env.PESAPAL_CONSUMER_SECRET = crypto.randomBytes(32).toString('hex');
process.env.PESAPAL_IPN_ID = `ipn-${crypto.randomBytes(6).toString('hex')}`;
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

test('pay in parts: a quarter today, weekly parts into the wallet, reminders, then one-tap checkout', { skip: !uri, timeout: 120_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_pay_parts_test_${suffix}` });
  try {
    const models = await import('../src/models/index.js');
    const { User, Device, CountrySetting, Store, Category, Product, ProductVariant, Warehouse, StockItem, PayPlan, WalletTopUp, Notification, Cart, Order } = models;
    const { hashToken } = await import('../src/core/crypto.js');
    const parts = await import('../src/services/pay-in-parts.js');
    const { verifyWalletTopUp, customerWalletSummary } = await import('../src/services/customer-wallet.js');
    const { createApp } = await import('../src/app.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const now = new Date();
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true, payments: { card: true, mobile: true, cod: true } });

    // The payment provider: every checkout gets a link; a payment completes when the test says so.
    const paid = new Set();
    const submitted = [];
    t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
      const target = new URL(url);
      assert.equal(target.hostname, 'pay-in-parts-test.invalid');
      if (target.pathname.includes('RequestToken')) return new Response(JSON.stringify({ token: 'test-token', expiryDate: new Date(Date.now() + 600_000).toISOString() }));
      if (target.pathname.includes('SubmitOrderRequest')) {
        const body = JSON.parse(init.body);
        submitted.push(body);
        return new Response(JSON.stringify({ redirect_url: `https://pay.example/checkout/${body.id}`, order_tracking_id: `trk-${body.id}` }));
      }
      const tracking = target.searchParams.get('orderTrackingId'), reference = tracking.replace(/^trk-/, '');
      const topup = await WalletTopUp.findOne({ providerReference: reference }).lean();
      return new Response(JSON.stringify({ payment_status_description: paid.has(tracking) ? 'COMPLETED' : 'PENDING', amount: topup.amountMinor, currency: 'UGX', merchant_reference: reference, confirmation_code: `c-${reference}` }));
    });

    let sequence = 0;
    async function shopper(name) {
      const number = ++sequence, email = `parts-${suffix}-${number}@example.com`, phone = `+25673${String(number).padStart(7, '0')}`;
      const user = await User.create({ publicId: `usr_parts_${suffix}_${number}`, name, email, emailNormalized: email, phone, phoneNormalized: phone, passwordHash: 'unused', role: 'customer',
        country: 'UG', currency: 'UGX', locale: 'en-UG', emailVerifiedAt: now, phoneVerifiedAt: now, onboardingCompletedAt: now, consents: { terms: true, privacy: true, recordedAt: now } });
      const sessionID = crypto.randomUUID();
      const device = await Device.create({ publicId: `dev_parts_${suffix}_${number}`, userId: user._id, sessionHash: hashToken(sessionID), label: 'Phone', userAgent: 'Pay in parts test', ipHash: hashToken('127.0.0.1'), lastSeenAt: now });
      return { id: `req-${number}`, user, device, sessionID, session: { userId: String(user._id), tokenVersion: user.security.tokenVersion }, country: { code: 'UG', currency: 'UGX' }, headers: {}, ip: '127.0.0.1', get: () => '' };
    }
    const owner = await User.create({ publicId: `usr_parts_owner_${suffix}`, name: 'Phone Shop', email: `owner-${suffix}@example.com`, emailNormalized: `owner-${suffix}@example.com`, phone: '+256700000001', phoneNormalized: '+256700000001', passwordHash: 'unused', role: 'seller', country: 'UG', currency: 'UGX', emailVerifiedAt: now, onboardingCompletedAt: now, consents: { terms: true, privacy: true, recordedAt: now } });
    const store = await Store.create({ publicId: `str_parts_${suffix}`, ownerUserId: owner._id, name: 'Phone Shop', slug: `phone-shop-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_parts_${suffix}`, name: 'Phones', slug: `phones-${suffix}`, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_parts_${suffix}`, storeId: store._id, ownerUserId: owner._id, name: 'Shop', country: 'UG', city: 'Kampala', address: 'Plot 1 Main Street', active: true });
    async function item(title, priceMinor, onHand = 5) {
      const number = ++sequence;
      const product = await Product.create({ publicId: `prd_parts_${suffix}_${number}`, storeId: store._id, ownerUserId: owner._id, categoryId: category._id, title, slug: `parts-${suffix}-${number}`,
        description: 'A real product for the pay in parts test.', countries: ['UG'], status: 'published' });
      const variant = await ProductVariant.create({ publicId: `var_parts_${suffix}_${number}`, productId: product._id, storeId: store._id, sku: `PARTS-${suffix}-${number}`, title: 'Standard',
        priceMinor, minimumPriceMinor: Math.round(priceMinor * 0.8), costMinor: Math.round(priceMinor * 0.6), currency: 'UGX', active: true });
      await StockItem.create({ publicId: `stk_parts_${suffix}_${number}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand });
      return { product, variant };
    }
    const phone = await item('Samsung Galaxy A15', 450_000), cheap = await item('Phone cover', 10_000), soldOut = await item('Laptop', 1_200_000, 0);
    const amina = await shopper('Amina Nakato'), other = await shopper('Other Shopper');
    const guest = { country: { code: 'UG', currency: 'UGX' }, session: {} };
    const pay = async topupId => { const topup = await WalletTopUp.findOne({ publicId: topupId }); paid.add(topup.providerTrackingId); return verifyWalletTopUp(topup, topup.providerTrackingId); };

    await t.test('the plan is a quarter today and equal weekly parts that add up exactly', () => {
      const quote = parts.planQuote(450_000, 4);
      assert.equal(quote.depositMinor, 112_500);
      assert.deepEqual(quote.parts, [84_400, 84_400, 84_400, 84_300]);
      for (const weeks of parts.PLAN_WEEKS) for (const total of [30_000, 99_999, 450_000, 1_234_567]) {
        const each = parts.planQuote(total, weeks);
        assert.equal(each.depositMinor + each.parts.reduce((sum, value) => sum + value, 0), total);
        assert.ok(each.parts.length <= weeks && each.parts.every(value => value > 0));
      }
    });

    await t.test('the product box: anyone sees the offer; small, sold-out and unknown items get none', async () => {
      const offer = await parts.productPayOffer(guest, phone.product.publicId);
      assert.equal(offer.signedIn, false);
      assert.equal(offer.offer.depositMinor, 112_500);
      assert.deepEqual(offer.offer.options.map(option => [option.weeks, option.partMinor]), [[2, 168_800], [4, 84_400], [6, 56_300], [8, 42_200]]);
      for (const id of [cheap.product.publicId, soldOut.product.publicId, 'prd_missing_item']) assert.equal((await parts.productPayOffer(guest, id)).offer, null);
      await assert.rejects(parts.startPayPlan(guest, { productId: phone.product.publicId, weeks: 4 }), error => error.code === 'UNAUTHENTICATED');
      await assert.rejects(parts.startPayPlan(amina, { productId: phone.product.publicId, weeks: 5 }), error => error.name === 'ZodError');
    });

    let planId;
    await t.test('starting opens the first payment into the shopper’s own wallet, once', async () => {
      const started = await parts.startPayPlan(amina, { productId: phone.product.publicId, weeks: 4 });
      planId = started.plan;
      assert.match(started.checkoutUrl, /^https:\/\/pay\.example\/checkout\/wtu_/);
      const plan = await PayPlan.findOne({ publicId: planId }).lean();
      assert.deepEqual([plan.status, plan.totalMinor, plan.depositMinor, plan.weeks, plan.schedule.length], ['awaiting_deposit', 450_000, 112_500, 4, 5]);
      assert.deepEqual(plan.schedule.slice(1).map(part => Math.round((part.dueAt - plan.schedule[0].dueAt) / 86_400_000)), [7, 14, 21, 28]);
      const topups = await WalletTopUp.find({ payPlanPublicId: planId }).lean();
      assert.deepEqual(topups.map(row => [row.amountMinor, row.status]), [[112_500, 'requires_action']]);
      assert.match(submitted[0].description, /pay in parts: Samsung Galaxy A15/);
      const again = await parts.startPayPlan(amina, { productId: phone.product.publicId, weeks: 4 });
      assert.deepEqual([again.plan, again.existing, again.checkoutUrl], [planId, true, started.checkoutUrl]);
      assert.equal(await WalletTopUp.countDocuments({ payPlanPublicId: planId }), 1, 'no second payment for the same start');
      assert.equal((await parts.productPayOffer({ ...amina }, phone.product.publicId)).plan.id, planId);
      await assert.rejects(parts.payPlanView(other, planId), error => error.code === 'PAY_PLAN_NOT_FOUND');
    });

    await t.test('paid parts move the plan on, reminders come a day before, and the wallet holds the money', async () => {
      await pay((await WalletTopUp.findOne({ payPlanPublicId: planId })).publicId);
      let view = await parts.payPlanView(amina, planId);
      assert.deepEqual([view.status, view.paidMinor, view.leftMinor, view.percent], ['active', 112_500, 337_500, 25]);
      assert.deepEqual(view.schedule.map(part => part.state), ['paid', 'upcoming', 'upcoming', 'upcoming', 'upcoming']);
      assert.deepEqual([view.next.number, view.next.amountMinor], [1, 84_400]);
      assert.equal((await customerWalletSummary(amina.user, { includeTopUps: false })).balanceMinor, 112_500);

      const plan = await PayPlan.findOne({ publicId: planId }).lean();
      assert.deepEqual(await parts.remindPayPlans({ now: new Date(plan.schedule[1].dueAt.getTime() - 3 * 86_400_000) }), { reminded: 0, completed: 0, closed: 0 }, 'not yet');
      assert.equal((await parts.remindPayPlans({ now: new Date(plan.schedule[1].dueAt.getTime() - 12 * 3_600_000) })).reminded, 1);
      assert.equal((await parts.remindPayPlans({ now: new Date(plan.schedule[1].dueAt.getTime() - 6 * 3_600_000) })).reminded, 0, 'one reminder for each part');
      const notice = await Notification.findOne({ userId: amina.user._id, type: 'pay_plan.reminder' }).lean();
      assert.equal(notice.title, 'Part 1 of 4 is due');
      assert.match(notice.body, /Pay UGX\s?84,400 for Samsung Galaxy A15/);
      assert.equal(notice.href, `/pay-in-parts/${planId}`);

      const key = crypto.randomUUID().replaceAll('-', '');
      const next = await parts.payPlanPart(amina, planId, { amount: 'next', idempotencyKey: key });
      assert.equal(next.amountMinor, 84_400);
      assert.equal((await parts.payPlanPart(amina, planId, { amount: 'next', idempotencyKey: key })).checkoutUrl, next.checkoutUrl, 'a double tap opens one payment');
      await pay((await WalletTopUp.findOne({ payPlanPublicId: planId, amountMinor: 84_400 })).publicId);
      const rest = await parts.payPlanPart(amina, planId, { amount: 'rest', idempotencyKey: crypto.randomUUID().replaceAll('-', '') });
      assert.equal(rest.amountMinor, 253_100);
      assert.equal(await Notification.countDocuments({ userId: amina.user._id, type: 'pay_plan.ready' }), 0);
      await pay((await WalletTopUp.findOne({ payPlanPublicId: planId, amountMinor: 253_100 })).publicId);
      view = await parts.payPlanView(amina, planId);
      assert.deepEqual([view.status, view.paidMinor, view.leftMinor, view.canBuy, view.walletMinor], ['ready', 450_000, 0, true, 450_000]);
      assert.equal(await Notification.countDocuments({ userId: amina.user._id, type: 'pay_plan.ready' }), 1);
      await assert.rejects(parts.payPlanPart(amina, planId, { amount: 'next', idempotencyKey: crypto.randomUUID().replaceAll('-', '') }), error => error.code === 'PAY_PLAN_CLOSED');
    });

    await t.test('when it is all paid, one tap puts it in the cart for a wallet checkout; a price rise is shown, never hidden', async () => {
      await ProductVariant.updateOne({ _id: phone.variant._id }, { $set: { priceMinor: 460_000 } });
      let view = await parts.payPlanView(amina, planId);
      assert.deepEqual([view.priceUp, view.needMinor, view.canBuy], [true, 10_000, false]);
      await assert.rejects(parts.buyPlanItem(amina, planId), error => error.code === 'PAY_PLAN_PRICE_UP' && /UGX\s?10,000/.test(error.message));
      await ProductVariant.updateOne({ _id: phone.variant._id }, { $set: { priceMinor: 450_000 } });
      assert.deepEqual(await parts.buyPlanItem(amina, planId), { checkout: '/checkout?pay=wallet' });
      const cart = await Cart.findOne({ userId: amina.user._id }).lean();
      assert.deepEqual(cart.items.map(line => [String(line.variantId), line.quantity]), [[String(phone.variant._id), 1]]);
      // Once the shopper has paid for it with the wallet, the plan is done.
      const plan = await PayPlan.findOne({ publicId: planId }).lean();
      await Order.collection.insertOne({ publicId: `ord_parts_${suffix}`, userId: amina.user._id, paymentMethod: 'wallet', paymentState: 'paid', items: [{ variantPublicId: phone.variant.publicId }], createdAt: new Date(plan.readyAt.getTime() + 1000) });
      assert.equal((await parts.remindPayPlans()).completed, 1);
      view = await parts.payPlanView(amina, planId);
      assert.deepEqual([view.status, view.orderPublicId], ['completed', `ord_parts_${suffix}`]);
    });

    await t.test('stopping keeps the money in the wallet; unstarted plans are tidied away; three at a time', async () => {
      const laptop = await item('Laptop bag', 120_000), tv = await item('Television', 900_000), fridge = await item('Fridge', 1_500_000), stove = await item('Gas stove', 300_000);
      const first = await parts.startPayPlan(amina, { productId: laptop.product.publicId, weeks: 2 });
      await pay((await WalletTopUp.findOne({ payPlanPublicId: first.plan })).publicId);
      assert.deepEqual(await parts.cancelPayPlan(amina, first.plan), { plan: first.plan, paidMinor: 30_000 });
      await assert.rejects(parts.cancelPayPlan(amina, first.plan), error => error.code === 'PAY_PLAN_CLOSED');
      assert.equal((await customerWalletSummary(amina.user, { includeTopUps: false })).balanceMinor, 480_000, 'the stopped plan’s money is still the shopper’s');
      await parts.startPayPlan(amina, { productId: laptop.product.publicId, weeks: 2 });
      await parts.startPayPlan(amina, { productId: tv.product.publicId, weeks: 8 });
      const third = await parts.startPayPlan(amina, { productId: fridge.product.publicId, weeks: 6 });
      await assert.rejects(parts.startPayPlan(amina, { productId: stove.product.publicId, weeks: 4 }), error => error.code === 'PAY_PLAN_LIMIT');
      await PayPlan.collection.updateOne({ publicId: third.plan }, { $set: { createdAt: new Date(Date.now() - 4 * 86_400_000) } });
      assert.equal((await parts.remindPayPlans()).closed, 1);
      assert.equal((await PayPlan.findOne({ publicId: third.plan }).lean()).status, 'cancelled');
      assert.equal((await parts.startPayPlan(amina, { productId: stove.product.publicId, weeks: 4 })).checkoutUrl.startsWith('https://pay.example/'), true);
      assert.deepEqual((await parts.myPayPlans(amina)).map(plan => plan.status).sort(), ['awaiting_deposit', 'awaiting_deposit', 'awaiting_deposit', 'cancelled', 'cancelled', 'completed']);
    });

    await t.test('the pages ask guests to sign in and stay private', async () => {
      const app = createApp();
      const list = await request(app).get('/pay-in-parts').expect(302);
      assert.equal(list.headers.location, '/login?next=%2Fpay-in-parts');
      const page = await request(app).get(`/pay-in-parts/${planId}`).expect(302);
      assert.equal(page.headers.location, `/login?next=${encodeURIComponent(`/pay-in-parts/${planId}`)}`);
      const box = await request(app).get(`/api/v1/pay-in-parts/products/${phone.product.publicId}`).set('accept', 'application/json').expect(200);
      assert.equal(box.body.offer.depositMinor, 112_500);
      assert.match(box.headers['cache-control'], /no-store/);
    });
  } finally {
    t.mock.restoreAll();
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
