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

test('seller trust score rules: new sellers get no number, missing parts are left out, levels follow the score', async () => {
  const { trustScore, publicTrust, compactTrust } = await import('../src/services/seller-trust.js');
  const full = { deliveredOrders: 40, shippedTracked: 40, onTimePct: 95, ratingCount: 30, ratingAverage: 4.6, problemReturnPct: 2, questionsTracked: 10, answerPct: 90 };
  // 40×0.95 + 30×0.9 + 20×0.9 + 10×0.9 = 38 + 27 + 18 + 9 = 92
  assert.deepEqual(trustScore(full), { score: 92, level: 'excellent' });
  assert.deepEqual(trustScore({ ...full, deliveredOrders: 4 }), { score: null, level: 'new' }, 'fewer than five delivered orders is a new seller');
  // Without ratings or questions the rest are weighted up: (40×0.95 + 20×0.9) / 60 = 93.3
  assert.deepEqual(trustScore({ ...full, ratingCount: 2, questionsTracked: 0 }), { score: 93, level: 'excellent' });
  assert.equal(trustScore({ ...full, onTimePct: 60, ratingAverage: 3.4, problemReturnPct: 10 }).level, 'fair');
  assert.equal(trustScore({ ...full, onTimePct: 80, ratingAverage: 4.2 }).level, 'very_good');
  assert.equal(trustScore({ ...full, problemReturnPct: 30 }).score, 74, 'a fifth or more of orders returned for problems scores nothing for returns');

  const shown = publicTrust({ ...full, ...trustScore(full), ratingCount: 1, ratingAverage: 5, computedAt: new Date() }, new Date(Date.now() - 400 * 86_400_000));
  assert.equal(shown.score, 92);
  assert.equal(shown.label, 'Excellent');
  assert.equal(shown.monthsSelling, 13);
  assert.deepEqual(shown.facts.map(fact => fact.text), ['Ships within 2 days: 95%', 'Rated 5.0 of 5 by 1 buyer', 'Returns for problems: 2%', 'Answers questions within 2 days: 90%']);
  assert.deepEqual(publicTrust(null), { score: null, level: 'new', label: 'New seller', monthsSelling: null, facts: [] });
  assert.deepEqual(compactTrust(undefined), { score: null, level: 'new', label: 'New seller' });
});

test('seller trust is measured from parcels, returns, reviews and questions, and shown on the product and the seller page', { skip: !uri, timeout: 180_000 }, async t => {
  const target = new URL(uri); assert.equal(target.hostname, '127.0.0.1'); assert.match(target.pathname, /verification|test/i);
  const suffix = crypto.randomBytes(7).toString('hex');
  await mongoose.connect(uri, { dbName: 'classicmart_seller_trust_test_' + suffix });
  try {
    const { createApp } = await import('../src/app.js');
    const { User, CountrySetting, Store, Category, Brand, Product, ProductVariant, Warehouse, StockItem, SellerShipment, ReturnRequest, Review, ProductQuestion } = await import('../src/models/index.js');
    const { refreshStaleStoreTrust, refreshStoreTrust } = await import('../src/services/seller-trust.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = createApp(null);
    let sequence = 0;
    const id = prefix => `${prefix}_${suffix}_${++sequence}`;
    const oid = () => new mongoose.Types.ObjectId();
    const ago = hours => new Date(Date.now() - hours * 3_600_000);

    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true, growth: { loyaltyEnabled: false, referralEnabled: false } });
    const owner = await User.create({ publicId: id('usr'), name: 'Trust seller', email: id('seller') + '@example.com', emailNormalized: id('seller-n') + '@example.com', phone: '+256770000001', phoneNormalized: '+256770000001',
      passwordHash: crypto.randomBytes(32).toString('hex'), role: 'seller', country: 'UG', currency: 'UGX', emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
      consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const store = await Store.create({ publicId: id('sto'), ownerUserId: owner._id, name: 'Trusty Shoes', slug: id('trusty'), country: 'UG', currency: 'UGX', status: 'verified', verifiedAt: new Date(Date.now() - 200 * 86_400_000) });
    const category = await Category.create({ publicId: id('cat'), name: 'Shoes', slug: id('shoes'), countries: ['UG'], active: true });
    const brand = await Brand.create({ publicId: id('brand'), name: 'Trust brand', slug: id('brand'), status: 'approved' });
    const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: owner._id, categoryId: category._id, brandId: brand._id, title: 'Leather sandals', slug: id('sandals'),
      description: 'Hand-stitched leather sandals.', countries: ['UG'], status: 'published', publishedAt: new Date(), moderation: { riskLevel: 'high', secondReviewRequired: false,
        firstApprovalByUserId: oid(), firstApprovalAt: new Date(), reviewedByUserId: oid(), reviewedAt: new Date() } });
    const variant = await ProductVariant.create({ publicId: id('var'), productId: product._id, storeId: store._id, title: 'Size 40', sku: id('sku'), priceMinor: 45_000, currency: 'UGX', active: true });
    const warehouse = await Warehouse.create({ publicId: id('wh'), storeId: store._id, ownerUserId: owner._id, name: 'Trust warehouse', country: 'UG', city: 'Kampala', address: 'Warehouse Road', active: true });
    await StockItem.create({ publicId: id('stk'), storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 20 });

    await t.test('a seller with no delivered orders is a new seller, not a low score', async () => {
      const trust = await refreshStoreTrust(store);
      assert.deepEqual([trust.score, trust.level, trust.deliveredOrders], [null, 'new', 0]);
      const product1 = (await request(app).get(`/api/v1/storefront/products/${product.publicId}`).set('Accept', 'application/json').expect(200)).body.product;
      assert.equal(product1.seller.trust.label, 'New seller');
      assert.equal(product1.seller.trust.score, null);
    });

    await t.test('the score comes from parcels on time, problem returns, buyer ratings and answered questions', async () => {
      // Ten parcels: eight handed over within two days, one late, one still not handed over after three days.
      const parcels = [];
      for (let index = 0; index < 10; index++) {
        const createdAt = ago(24 * (10 + index));
        const handedOverAt = index < 8 ? new Date(createdAt.getTime() + 20 * 3_600_000) : index === 8 ? new Date(createdAt.getTime() + 90 * 3_600_000) : null;
        parcels.push({ publicId: id('sshp'), orderId: oid(), orderPublicId: id('ord'), sellerOrderId: oid(), sellerOrderPublicId: id('sord'), storeId: store._id, storePublicId: store.publicId, country: 'UG',
          rootShipmentId: oid(), rootShipmentPublicId: id('shp'), parcelId: oid(), parcelPublicId: id('par'), status: index < 9 ? 'delivered' : 'packed', lineCount: 1, quantity: 1,
          ...(handedOverAt ? { handedOverAt, deliveredAt: new Date(handedOverAt.getTime() + 5 * 3_600_000) } : {}), timeline: [], createdAt, updatedAt: createdAt, __v: 0 });
      }
      // One parcel from another seller and one cancelled parcel do not count.
      parcels.push({ ...parcels[0], publicId: id('sshp'), orderId: oid(), sellerOrderId: oid(), sellerOrderPublicId: id('sord'), parcelId: oid(), parcelPublicId: id('par'), storeId: oid(), handedOverAt: undefined, status: 'created' });
      parcels.push({ ...parcels[0], publicId: id('sshp'), orderId: oid(), sellerOrderId: oid(), sellerOrderPublicId: id('sord'), parcelId: oid(), parcelPublicId: id('par'), status: 'cancelled', handedOverAt: undefined });
      await SellerShipment.collection.insertMany(parcels);
      // One return for a problem; a change of mind and a rejected claim do not count.
      const returnBase = reason => ({ publicId: id('ret'), orderId: oid(), orderPublicId: id('ord'), userId: oid(), country: 'UG', status: 'approved', reason, details: 'Return details for the trust test.', resolution: 'refund',
        items: [{ orderLineId: id('line'), productId: product._id, variantId: variant._id, storeId: store._id, storePublicId: store.publicId, productPublicId: product.publicId, variantPublicId: variant.publicId, title: product.title, quantity: 1 }],
        eligibleUntil: new Date(Date.now() + 86_400_000), policyVersion: '2026-07', timeline: [], createdAt: ago(48), updatedAt: ago(48) });
      await ReturnRequest.collection.insertMany([returnBase('damaged'), returnBase('changed_mind'), { ...returnBase('wrong_item'), status: 'rejected' }]);
      // Four published verified reviews averaging 4.5, plus one waiting for moderation.
      await Review.collection.insertMany([5, 4, 5, 4, 1].map((rating, index) => ({ publicId: id('rev'), userId: oid(), orderId: oid(), orderPublicId: id('ord'), productId: product._id, productPublicId: product.publicId, country: 'UG',
        rating, body: 'Review body for the trust test.', verifiedPurchase: true, status: index < 4 ? 'published' : 'pending', publishedAt: ago(10), createdAt: ago(10), updatedAt: ago(10) })));
      // Four questions older than two days: three answered within two days, one answered late. A newer one is not counted yet.
      const asked = (hoursAgo, answeredAfter) => ({ publicId: id('pq'), productId: product._id, productPublicId: product.publicId, storeId: store._id, customerUserId: oid(), country: 'UG', question: 'Is this true to size?',
        status: answeredAfter === null ? 'open' : 'answered', answer: answeredAfter === null ? { body: '' } : { body: 'Yes.', answeredAt: new Date(ago(hoursAgo).getTime() + answeredAfter * 3_600_000) }, createdAt: ago(hoursAgo), updatedAt: ago(hoursAgo) });
      await ProductQuestion.collection.insertMany([asked(200, 3), asked(180, 30), asked(160, 47), asked(150, 80), asked(10, null)]);

      await Store.updateOne({ _id: store._id }, { $set: { 'trust.computedAt': ago(7) } }, { timestamps: false });
      const before = await Store.findById(store._id).select('updatedAt __v').lean();
      const run = await refreshStaleStoreTrust();
      assert.deepEqual([run.refreshed, run.failed], [1, 0]);
      const saved = await Store.findById(store._id).lean();
      assert.equal(String(saved.updatedAt.getTime()), String(before.updatedAt.getTime()), 'refreshing trust does not touch the store version or dates');
      assert.equal(saved.__v, before.__v);
      const trust = saved.trust;
      assert.equal(trust.deliveredOrders, 9);
      assert.equal(trust.shippedTracked, 10, 'nine handed over plus one overdue');
      assert.equal(trust.onTimePct, 80);
      assert.equal(trust.ratingAverage, 4.5);
      assert.equal(trust.ratingCount, 4);
      assert.equal(trust.problemReturnPct, 11.1);
      assert.equal(trust.questionsTracked, 4);
      assert.equal(trust.answerPct, 75);
      // 40×0.8 + 30×0.875 + 20×(1 − 0.111×5) + 10×0.75 = 32 + 26.25 + 8.9 + 7.5 = 74.65 → 75
      assert.deepEqual([trust.score, trust.level], [75, 'good']);
      assert.deepEqual((await refreshStaleStoreTrust()).checked, 0, 'a fresh score is not measured again for six hours');
    });

    await t.test('buyers see the score and its facts on the product, the catalogue and the seller page', async () => {
      const detail = (await request(app).get(`/api/v1/storefront/products/${product.publicId}`).set('Accept', 'application/json').expect(200)).body.product;
      assert.equal(detail.seller.trust.score, 75);
      assert.equal(detail.seller.trust.label, 'Good');
      assert.equal(detail.seller.trust.monthsSelling, 6);
      assert.deepEqual(detail.seller.trust.facts.map(fact => fact.text), ['Ships within 2 days: 80%', 'Rated 4.5 of 5 by 4 buyers', 'Returns for problems: 11%', 'Answers questions within 2 days: 75%']);
      const page = await request(app).get(`/sellers/${store.slug}`).expect(200);
      assert.match(page.text, /How this seller does/);
      assert.match(page.text, /class="cm-trust-score is-good"[^>]*>75</);
      assert.match(page.text, /Ships within 2 days: 80%/);
      assert.match(page.text, /Selling on Classic Mart for 6 months/);
    });
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
