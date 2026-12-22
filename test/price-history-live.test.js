import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
if (uri) process.env.MONGO_URI = uri;

const DAY = 86_400_000;

test('fair prices: daily price records, honest verdicts and "was" prices checked against what was charged', { skip: !uri, timeout: 120_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /test|verification/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_price_history_test_${suffix}` });
  try {
    const models = await import('../src/models/index.js');
    const { CountrySetting, User, Store, Category, Product, ProductVariant, StockItem, Warehouse, PriceHistory, PriceSchedule } = models;
    const { createApp } = await import('../src/app.js');
    const { recordVariantPrices, recordPriceHistoryBatch, productPriceHistory, utcDay } = await import('../src/services/price-history.js');
    const { applyDuePriceSchedules } = await import('../src/services/seller-growth.js');
    const { clearStorefrontCache } = await import('../src/services/storefront.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    const country = (await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' })).toObject();
    const owner = await User.create({ publicId: `usr_fair_${suffix}`, name: 'Fair price seller', email: `fair-${suffix}@example.com`, emailNormalized: `fair-${suffix}@example.com`,
      phone: '+256700000303', phoneNormalized: '+256700000303', passwordHash: 'not-used', role: 'seller', status: 'active', country: 'UG', currency: 'UGX',
      consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const store = await Store.create({ publicId: `str_fair_${suffix}`, ownerUserId: owner._id, name: 'Fair price store', slug: `fair-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_fair_${suffix}`, name: 'Fair goods', slug: `fair-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_fair_${suffix}`, storeId: store._id, ownerUserId: owner._id, name: 'Fair warehouse', country: 'UG', city: 'Kampala', address: 'Owned test fixture' });
    const product = await Product.create({ publicId: `prd_fair_${suffix}`, storeId: store._id, ownerUserId: owner._id, categoryId: category._id,
      title: 'Fair price kettle', slug: `fair-${suffix}`, description: 'A kettle with an honest price.', countries: ['UG'], status: 'published', publishedAt: new Date() });
    const [main, other] = await ProductVariant.create([
      { publicId: `var_fair_${suffix}_1`, productId: product._id, storeId: store._id, sku: `FAIR-${suffix}-1`, title: 'Silver', priceMinor: 50_000, compareAtMinor: 0, currency: 'UGX', active: true, costMinor: 100, minimumPriceMinor: 100 },
      { publicId: `var_fair_${suffix}_2`, productId: product._id, storeId: store._id, sku: `FAIR-${suffix}-2`, title: 'Black', priceMinor: 52_000, currency: 'UGX', active: true, costMinor: 100, minimumPriceMinor: 100 },
    ]);
    await StockItem.create([main, other].map((variant, index) => ({ publicId: `stk_fair_${suffix}_${index}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 5 })));
    await clearStorefrontCache();
    const now = new Date();
    const daysAgo = days => new Date(now.getTime() - days * DAY);
    const setPrice = (variant, priceMinor, compareAtMinor = 0) => ProductVariant.findByIdAndUpdate(variant._id, { $set: { priceMinor, compareAtMinor } }, { new: true }).lean();

    await t.test('a day keeps its lowest, highest and latest price, and unchanged prices are not written again', async () => {
      const day = daysAgo(40);
      let variant = await setPrice(main, 60_000);
      assert.equal(await recordVariantPrices([variant], { now: day }), 1);
      assert.equal(await recordVariantPrices([variant], { now: day }), 0, 'the same price on the same day is skipped');
      variant = await setPrice(main, 58_000);
      assert.equal(await recordVariantPrices([variant], { now: day }), 1);
      variant = await setPrice(main, 61_000);
      await recordVariantPrices([variant], { now: day });
      const row = await PriceHistory.findOne({ variantId: main._id, day: utcDay(day) }).lean();
      assert.deepEqual([row.lowMinor, row.highMinor, row.lastMinor], [58_000, 61_000, 61_000]);
      assert.ok(row.expiresAt > now, 'rows expire on their own');
      // Inactive or unpriced options are never recorded.
      assert.equal(await recordVariantPrices([{ ...variant, active: false }, { ...variant, priceMinor: 0 }], { now: day }), 0);
    });

    await t.test('nothing is judged until two weeks of prices exist', async () => {
      await PriceHistory.deleteMany({});
      let variant = await setPrice(main, 50_000);
      for (const ago of [5, 4, 3, 2, 1]) await recordVariantPrices([variant], { now: daysAgo(ago) });
      variant = await setPrice(main, 40_000);
      const history = await productPriceHistory(product.publicId, country, { now });
      assert.equal(history.verdict, null);
      assert.equal(history.trackedDays, 6, 'five days ago up to today');
      assert.equal(history.days.length, 6);
      assert.equal(history.days.at(-1).price, 40_000, 'today counts at today\'s price');
      assert.equal(history.lowest, 40_000);
      assert.equal(history.highest, 50_000);
    });

    await t.test('a price below every price of the last 30 days is the lowest in 30 days', async () => {
      await PriceHistory.deleteMany({});
      const variant = await setPrice(main, 50_000);
      for (let ago = 35; ago >= 1; ago -= 1) await recordVariantPrices([variant], { now: daysAgo(ago) });
      await setPrice(main, 45_000);
      const history = await productPriceHistory(product.publicId, country, { now });
      assert.equal(history.verdict, 'lowest');
      assert.equal(history.usual, 50_000);
      assert.equal(history.trackedDays, 30);
      assert.equal(history.days.length, 30, 'only the last 30 days are shown');
      await setPrice(main, 50_000);
      assert.equal((await productPriceHistory(product.publicId, country, { now })).verdict, 'usual');
      await setPrice(main, 55_000);
      // The Black option (52,000) is now the cheaper one the card shows, so ask for Silver.
      assert.equal((await productPriceHistory(product.publicId, country, { now })).variantId, other.publicId);
      const high = await productPriceHistory(product.publicId, country, { variantPublicId: main.publicId, now });
      assert.equal(high.verdict, 'above_usual', JSON.stringify({ ...high, days: high.days.length }));
      assert.equal(high.usual, 50_000);
    });

    await t.test('a "was" price is honest only if it was really charged in the last 30 days', async () => {
      await PriceHistory.deleteMany({});
      let variant = await setPrice(main, 50_000);
      for (let ago = 20; ago >= 1; ago -= 1) await recordVariantPrices([variant], { now: daysAgo(ago) });
      variant = await setPrice(main, 45_000, 70_000);
      let history = await productPriceHistory(product.publicId, country, { now });
      assert.equal(history.oldPrice, 70_000);
      assert.equal(history.oldPriceReal, false, 'USh 70,000 was never charged');
      await PriceHistory.updateOne({ variantId: main._id, day: utcDay(daysAgo(10)) }, { $set: { highMinor: 70_000 } });
      history = await productPriceHistory(product.publicId, country, { now });
      assert.equal(history.oldPriceReal, true);
      await setPrice(main, 45_000, 0);
    });

    await t.test('each option has its own history, and unknown products are not found', async () => {
      await recordVariantPrices([await ProductVariant.findById(other._id).lean()], { now: daysAgo(1) });
      const history = await productPriceHistory(product.publicId, country, { variantPublicId: other.publicId, now });
      assert.equal(history.variantId, other.publicId);
      assert.equal(history.price, 52_000);
      assert.equal((await productPriceHistory(product.publicId, country, { variantPublicId: 'var_missing', now })).variantId, main.publicId);
      assert.equal(await productPriceHistory('prd_missing', country), null);
    });

    await t.test('maintenance writes every active option, and price schedules are written when they apply', async () => {
      await PriceHistory.deleteMany({});
      const scan = await recordPriceHistoryBatch({ now });
      assert.equal(scan.checked, 2);
      assert.equal(scan.written, 2);
      assert.equal((await recordPriceHistoryBatch({ now })).written, 0, 'a second pass the same day writes nothing new');
      await PriceSchedule.create({ publicId: `psc_fair_${suffix}`, storeId: store._id, variantId: main._id, variantPublicId: main.publicId, previousPriceMinor: 45_000,
        newPriceMinor: 39_000, minimumPriceMinor: 100, startsAt: daysAgo(0.01), createdByUserId: owner._id, status: 'scheduled' });
      await applyDuePriceSchedules();
      const today = await PriceHistory.findOne({ variantId: main._id, day: utcDay(new Date()) }).lean();
      assert.equal(today.lastMinor, 39_000);
      assert.equal(today.lowMinor, 39_000);
    });

    await t.test('the public API serves the history to guests', async () => {
      const app = createApp(null);
      const response = await request(app).get(`/api/v1/storefront/products/${product.publicId}/price-history`).expect(200);
      assert.match(response.headers['cache-control'], /private, no-store/);
      assert.equal(response.body.productId, product.publicId);
      assert.equal(response.body.currency, 'UGX');
      assert.equal(response.body.locale, 'en-UG');
      assert.ok(Array.isArray(response.body.days));
      await request(app).get('/api/v1/storefront/products/prd_missing/price-history').expect(404);
      await request(app).get(`/api/v1/storefront/products/${product.publicId}/price-history`).query({ variant: 'x'.repeat(101) }).expect(422);
    });
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
