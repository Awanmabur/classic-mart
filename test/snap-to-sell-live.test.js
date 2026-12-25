import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';

process.env.NODE_ENV = 'test';
process.env.MAIL_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

const photo = (asset, { background = '#ffffff', size = 900 } = {}) => sharp(new URL(`../public/assets/products/${asset}`, import.meta.url).pathname, { density: 220 })
  .resize(size, size, { fit: 'contain', background }).flatten({ background }).jpeg({ quality: 88 }).toBuffer();

test('snap to sell names colours, rounds prices and only suggests honest titles', async () => {
  const { dominantColor, friendlyPrice, suggestTitle } = await import('../src/services/snap-to-sell.js');
  const red = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#ffffff' } })
    .composite([{ input: await sharp({ create: { width: 160, height: 160, channels: 3, background: '#c81e1e' } }).png().toBuffer(), left: 70, top: 70 }]).png().toBuffer();
  assert.equal(await dominantColor(red), 'Red', 'the white background around the item is ignored');
  await assert.rejects(dominantColor(Buffer.from('not an image')), error => error.code === 'SNAP_IMAGE_INVALID');
  assert.equal(friendlyPrice(47_300), 47_000);
  assert.equal(friendlyPrice(1_249), 1_200);
  assert.equal(friendlyPrice(23.4), 23);
  assert.equal(friendlyPrice(0), null);
  assert.equal(suggestTitle({ nearestTitle: 'Men cotton shirt white', color: 'Blue' }), 'Men cotton shirt blue');
  assert.equal(suggestTitle({ nearestTitle: 'Men cotton shirt white', titles: ['Men linen shirt black'], color: 'Blue' }), 'Men shirt blue');
  assert.equal(suggestTitle({ color: 'Red' }), '', 'no match and no vision model: no made-up name');
  assert.equal(suggestTitle({ color: 'Red', categoryName: 'Bags' }), 'Red bags');
});

test('snap to sell recognises a photo from this market and fills a listing to check', { skip: !uri, timeout: 120_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_snap_test_${suffix}` });
  try {
    const { CountrySetting, Store, Category, Product, ProductVariant, ProductMedia, Warehouse, StockItem } = await import('../src/models/index.js');
    const { suggestListing } = await import('../src/services/snap-to-sell.js');
    const { getCountry } = await import('../src/services/country.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' });
    const sellerId = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: `sto_${suffix}`, ownerUserId: sellerId, name: 'Snap Store', slug: `snap-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const warehouse = await Warehouse.create({ publicId: `whs_${suffix}`, storeId: store._id, ownerUserId: sellerId, name: 'Main', country: 'UG', city: 'Kampala', address: 'Plot 2 Market Street', active: true });
    const categories = {};
    for (const name of ['Audio', 'Watches', 'Bags', 'Lighting']) categories[name] = await Category.create({ publicId: `cat_${name.toLowerCase()}_${suffix}`, name, slug: `${name.toLowerCase()}-${suffix}`, active: true, countries: ['UG'] });
    let count = 0;
    async function listed(title, categoryName, asset, priceMinor) {
      const id = `${suffix}_${++count}`;
      const product = await Product.create({ publicId: `prd_${id}`, storeId: store._id, ownerUserId: sellerId, categoryId: categories[categoryName]._id, title, slug: `item-${id}`,
        description: `${title} sold in Kampala with a one year warranty.`, countries: ['UG'], status: 'published', publishedAt: new Date(Date.now() - count * 1000) });
      const variant = await ProductVariant.create({ publicId: `var_${id}`, productId: product._id, storeId: store._id, sku: `SKU-${id}`, title: 'Standard', priceMinor, currency: 'UGX', active: true });
      await StockItem.create({ publicId: `stk_${id}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 5 });
      await ProductMedia.create({ publicId: `med_${id}`, productId: product._id, storeId: store._id, source: 'seed_asset', storageKey: `seed/${asset}`, thumbnailStorageKey: `seed/${asset}`,
        originalName: asset, mimeType: 'image/webp', sizeBytes: 1000, width: 800, height: 800, checksumSha256: crypto.createHash('sha256').update(id).digest('hex'), status: 'approved', position: 0 });
    }
    await listed('Wireless headphones black', 'Audio', 'wireless-headphones.svg', 92_000);
    await listed('Over-ear wireless headphones', 'Audio', 'wireless-headphones.svg', 118_500);
    await listed('Smart watch sport', 'Watches', 'smart-watch.svg', 150_000);
    await listed('City backpack', 'Bags', 'city-backpack.svg', 75_000);
    await listed('Table lamp warm light', 'Lighting', 'table-lamp.svg', 54_000);
    const market = await getCountry('UG');
    const allowed = Object.values(categories).map(category => ({ publicId: category.publicId, name: category.name }));
    const noVision = async () => { throw Object.assign(new Error('off'), { code: 'AI_PROVIDER_UNAVAILABLE' }); };

    const suggestion = await suggestListing({ buffers: [await photo('wireless-headphones.svg', { background: '#f4f4f5', size: 640 })], market, categories: allowed, currency: 'UGX', describe: noVision });
    assert.equal(suggestion.found, true);
    assert.equal(suggestion.source, 'catalogue', 'without a model the answer says it was copied');
    assert.equal(suggestion.confidence, 'high');
    assert.equal(suggestion.categoryPublicId, categories.Audio.publicId);
    assert.equal(suggestion.categoryName, 'Audio');
    assert.deepEqual(suggestion.priceRange, { low: 92_000, high: 120_000 });
    assert.equal(suggestion.price, 110_000, 'the middle of similar prices, rounded');
    assert.match(suggestion.title, /wireless headphones/i);
    assert.match(suggestion.description, /What you get: 1 x /);
    assert.ok(suggestion.description.length >= 20, 'long enough for the listing form');
    assert.match(suggestion.sku, /^AUD-[0-9A-F]{6}$/);
    assert.ok(suggestion.similar.length >= 1 && suggestion.similar.every(item => /headphones/i.test(item.name)));
    assert.ok(suggestion.tags.split(', ').includes('audio'));

    // A seller only gets categories they are allowed to use.
    const limited = await suggestListing({ buffers: [await photo('wireless-headphones.svg')], market, categories: allowed.filter(category => category.name !== 'Audio'), currency: 'UGX', describe: noVision });
    assert.notEqual(limited.categoryPublicId, categories.Audio.publicId);

    // The model writes the whole listing. Nothing is taken from the look-alike watch that is already on sale.
    const listing = { itemVisible: true, title: 'woven sisal basket', description: 'A round woven basket with a lid and two handles.', category: 'Bags', brand: 'kazi crafts', tags: ['basket', 'sisal'], color: 'brown',
      details: [{ name: 'Material', value: 'sisal' }, { name: 'Has lid', value: 'Yes' }, { name: 'Pockets', value: 'about 2' }, { name: 'Size', value: 'Enormous' }, { name: 'Made up', value: 'x' }] };
    const detailed = allowed.map(category => category.name !== 'Bags' ? category : { ...category, attributes: [
      { key: 'material', label: 'Material', type: 'select', options: ['Leather', 'Sisal'] }, { key: 'lid', label: 'Has lid', type: 'boolean' },
      { key: 'size', label: 'Size', type: 'select', options: ['Small', 'Large'] }, { key: 'pockets', label: 'Pockets', type: 'number' }] });
    let offered;
    const watch = await photo('smart-watch.svg');
    const written = await suggestListing({ buffers: [watch, watch], market, categories: detailed, brands: [{ publicId: 'brd_kazi', name: 'Kazi Crafts' }], currency: 'UGX', describe: async input => { offered = input; return { listing }; } });
    assert.equal(offered.dataUrls.length, 2, 'every photo is read');
    assert.deepEqual(offered.categories, detailed, 'the model sees the categories and the details they ask for');
    assert.equal(written.source, 'ai');
    assert.equal(written.title, 'Woven sisal basket');
    assert.equal(written.description, listing.description);
    assert.equal(written.categoryPublicId, categories.Bags.publicId);
    assert.equal(written.brandPublicId, 'brd_kazi');
    assert.deepEqual(written.attributes, { material: 'Sisal', lid: 'true' }, 'only values the category accepts');
    assert.equal(written.tags, 'basket, sisal');
    assert.equal(written.price, null, 'the seller sets the price');
    assert.equal(written.priceRange, null, 'a look-alike picture of another item says nothing about the price');
    assert.deepEqual(written.similar, []);

    // Listings that name the same thing in the same category give a price range to compare with.
    const same = await suggestListing({ buffers: [await photo('wireless-headphones.svg')], market, categories: allowed, currency: 'UGX', describe: async () => ({ listing: { ...listing, title: 'black wireless headphones', category: 'Audio' } }) });
    assert.deepEqual(same.priceRange, { low: 92_000, high: 120_000 });
    assert.equal(same.price, null);

    // A category the seller cannot use is left for them to choose, not guessed from look-alikes.
    const unsorted = await suggestListing({ buffers: [watch], market, categories: allowed, currency: 'UGX', describe: async () => ({ listing: { ...listing, category: '' } }) });
    assert.equal(unsorted.source, 'ai');
    assert.equal(unsorted.categoryPublicId, '');

    // When the model fails or sees no item, the seller is told, and look-alikes never fill the gap.
    const failed = await suggestListing({ buffers: [watch], market, categories: allowed, currency: 'UGX', describe: async () => { throw Object.assign(new Error('AI provider timed out.'), { code: 'AI_PROVIDER_TIMEOUT' }); } });
    const empty = await suggestListing({ buffers: [watch], market, categories: allowed, currency: 'UGX', describe: async () => ({ listing: { ...listing, itemVisible: false } }) });
    for (const [result, reason] of [[failed, 'ai_failed'], [empty, 'no_item']]) {
      assert.equal(result.source, 'none');
      assert.equal(result.reason, reason);
      assert.deepEqual([result.title, result.description, result.categoryPublicId, result.tags, result.price, result.similar.length], ['', '', '', '', null, 0]);
    }

    // Another market's prices are never used.
    const elsewhere = await suggestListing({ buffers: [await photo('city-backpack.svg')], market, categories: allowed, currency: 'KES', describe: noVision });
    assert.equal(elsewhere.found, false);
    assert.equal(elsewhere.title, '');
    assert.equal(elsewhere.description, '');
    assert.equal(elsewhere.price, null);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
