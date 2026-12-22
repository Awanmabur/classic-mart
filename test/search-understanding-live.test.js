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

test('search reads local words, spelling mistakes and prices against the real catalogue', { skip: !uri, timeout: 120_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /test|verification/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_search_understanding_test_${suffix}` });
  try {
    const models = await import('../src/models/index.js');
    const { CountrySetting, User, Store, Category, Product, ProductVariant, StockItem, Warehouse } = models;
    const { createApp } = await import('../src/app.js');
    const { searchStorefront, clearStorefrontCache } = await import('../src/services/storefront.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    const country = (await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' })).toObject();
    const owner = await User.create({ publicId: `usr_find_${suffix}`, name: 'Search fixture seller', email: `find-${suffix}@example.com`,
      emailNormalized: `find-${suffix}@example.com`, phone: '+256700000101', phoneNormalized: '+256700000101', passwordHash: 'not-used',
      role: 'seller', status: 'active', country: 'UG', currency: 'UGX', consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const store = await Store.create({ publicId: `str_find_${suffix}`, ownerUserId: owner._id, name: 'Search fixture store', slug: `find-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_find_${suffix}`, name: 'Everyday goods', slug: `find-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_find_${suffix}`, storeId: store._id, ownerUserId: owner._id, name: 'Search fixture warehouse', country: 'UG', city: 'Kampala', address: 'Owned test fixture' });
    let sequence = 0;
    const listing = async (title, priceMinor, tags = []) => {
      const number = ++sequence;
      const product = await Product.create({ publicId: `prd_find_${suffix}_${number}`, storeId: store._id, ownerUserId: owner._id, categoryId: category._id,
        title, slug: `find-${suffix}-${number}`, description: `${title} from the search fixture store.`, tags, countries: ['UG'], status: 'published',
        publishedAt: new Date(Date.now() - number * 1000) });
      const variant = await ProductVariant.create({ publicId: `var_find_${suffix}_${number}`, productId: product._id, storeId: store._id, sku: `FIND-${suffix}-${number}`,
        title: 'Default', priceMinor, currency: 'UGX', active: true, costMinor: 100, minimumPriceMinor: 100 });
      await StockItem.create({ publicId: `stk_find_${suffix}_${number}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 5 });
      return product.publicId;
    };
    const shoes = await listing('Leather office shoes', 45_000, ['shoes']);
    const sneakers = await listing('Running sneakers', 120_000, ['shoes']);
    const phone = await listing('Samsung Galaxy A54 smartphone', 1_200_000, ['phone']);
    const bag = await listing('Black leather handbag', 80_000, ['bag']);
    await clearStorefrontCache();
    const ids = result => result.products.map(product => product.id);
    const search = query => searchStorefront(country, { query });

    await t.test('a Swahili search with a local price finds the right shoes and says how it was read', async () => {
      const result = await search('viatu chini ya elfu 50');
      assert.deepEqual(ids(result), [shoes]);
      assert.equal(result.understood.maxPrice, 50_000);
      assert.equal(result.understood.minPrice, null);
      assert.equal(result.understood.currency, 'UGX');
      assert.deepEqual(result.understood.translated, [{ from: 'viatu', to: 'shoes' }]);
      assert.equal(result.understood.relaxedPrice, false);
      assert.equal(result.totalResults, 1);
    });

    await t.test('a spelling mistake finds the product, and an exact search keeps the words as typed', async () => {
      const result = await search('samsnug');
      assert.deepEqual(ids(result), [phone]);
      assert.equal(result.understood.corrected, true);
      assert.equal(result.understood.query, 'samsung');
      assert.equal(result.understood.original, 'samsnug');
      const exact = await searchStorefront(country, { query: 'samsnug', exact: true });
      assert.equal(exact.understood, null);
      assert.equal(ids(exact).includes(phone), false);
      assert.deepEqual(ids(await search('smart phone')), [phone]);
    });

    await t.test('price ranges, price-only searches and "cheap" use the price shown on the card', async () => {
      assert.deepEqual(ids(await search('under 100k')).sort(), [shoes, bag].sort());
      assert.deepEqual(ids(await search('between 50k and 150k')).sort(), [sneakers, bag].sort());
      assert.deepEqual(ids(await search('phones over 1m')), [phone]);
      const cheap = await search('cheap shoes');
      assert.deepEqual(ids(cheap), [shoes, sneakers]);
      assert.equal(cheap.understood.cheap, true);
    });

    await t.test('when nothing is in the price range, the same search is shown with the lowest prices first', async () => {
      const result = await search('shoes under 10k');
      assert.deepEqual(ids(result), [shoes, sneakers]);
      assert.equal(result.understood.relaxedPrice, true);
      assert.equal(result.understood.withoutPrice, 'shoes');
    });

    await t.test('a plain search is unchanged and carries no summary', async () => {
      const result = await search('leather');
      assert.deepEqual(ids(result).sort(), [shoes, bag].sort());
      assert.equal(result.understood, null);
    });

    await t.test('the public search API returns the understood search to guests', async () => {
      const app = createApp(null);
      const response = await request(app).get('/api/v1/storefront/search').query({ q: 'viatu chini ya elfu 50' }).expect(200);
      assert.deepEqual(response.body.products.map(product => product.id), [shoes]);
      assert.equal(response.body.understood.maxPrice, 50_000);
      assert.deepEqual(response.body.understood.translated, [{ from: 'viatu', to: 'shoes' }]);
      const exact = await request(app).get('/api/v1/storefront/search').query({ q: 'samsnug', exact: '1' }).expect(200);
      assert.equal(exact.body.understood, null);
      await request(app).get('/api/v1/storefront/search').query({ q: 'shoes', exact: 'yes' }).expect(422);
    });
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
