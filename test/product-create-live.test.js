import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';
import { chromium } from '@playwright/test';

const suffix = crypto.randomBytes(8).toString('hex');
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const token = html => html.match(/name="_csrf"[^>]*value="([^"]+)"/)[1];

// Stands in for the AI provider: answers the listing call, or fails while `aiDown` is set.
let aiDown = false;
const aiRequests = [];
const DESCRIPTION = 'A brown tote bag with two short handles and a front patch pocket. The top is open, so daily things are easy to reach. The stitching is visible along the edges. It suits shopping, school books and short trips.';
const provider = http.createServer((incoming, response) => {
  let body = '';
  incoming.on('data', chunk => { body += chunk; });
  incoming.on('end', () => {
    aiRequests.push(JSON.parse(body));
    response.setHeader('content-type', 'application/json');
    if (aiDown) { response.statusCode = 503; response.end('{"error":{"message":"overloaded"}}'); return; }
    response.end(JSON.stringify({ output_text: JSON.stringify({ itemVisible: true, title: 'Brown tote bag with front pocket', description: DESCRIPTION, category: 'Bags', brand: 'Kazi',
      tags: ['tote', 'bag', 'brown bag', 'ladies', 'shopping'], color: 'Brown', details: [{ name: 'Material', value: 'canvas' }] }) }));
  });
});

test('one page creates a complete product: photos read by AI, sizes, stock and review', { skip: !uri, timeout: 180_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, { NODE_ENV: 'test', MAIL_MODE: 'log', REDIS_URL: '', PRIVILEGED_MFA_REQUIRED: 'false', UPLOAD_DIR: `/tmp/classicmart-product-create-test-${suffix}`,
    AI_PROVIDER: 'openai', AI_API_KEY: 'test-key', AI_CHAT_MODEL: 'gpt-6-luna', AI_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
  const database = `classicmart_product_create_test_${suffix}`;
  await mongoose.connect(uri, { dbName: database });
  let server, browser;
  try {
    const { createApp } = await import('../src/app.js');
    const { User, Store, CountrySetting, Category, Brand, Product, ProductVariant, ProductMedia, Warehouse, StockItem, InventoryMovement } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { getOrCreateStore } = await import('../src/services/store.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
    const email = `create-${suffix}@example.com`, password = `Create-${suffix}A1!`, phone = '+2567' + crypto.randomInt(10_000_000, 99_999_999);
    const user = await User.create({ publicId: `usr_${suffix}`, name: 'Create Seller', email, emailNormalized: email, phone, phoneNormalized: phone, passwordHash: await hashPassword(password),
      role: 'seller', country: 'UG', currency: 'UGX', emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(), consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const { store } = await getOrCreateStore(user);
    await Store.updateOne({ _id: store._id }, { $set: { status: 'verified', verifiedAt: new Date() } });
    const bags = await Category.create({ publicId: `cat_bags_${suffix}`, name: 'Bags', slug: `bags-${suffix}`, active: true, countries: ['UG'],
      attributes: [{ key: 'material', label: 'Material', type: 'select', required: true, options: ['Leather', 'Canvas'] }, { key: 'pockets', label: 'Pockets', type: 'number' }] });
    await Category.create({ publicId: `cat_shoes_${suffix}`, name: 'Shoes', slug: `shoes-${suffix}`, active: true, countries: ['UG'] });
    await Brand.create({ publicId: `brd_${suffix}`, name: 'Kazi', slug: `kazi-${suffix}`, status: 'approved' });
    const app = createApp(null);
    const agent = request.agent(app);
    const login = await agent.get('/login').expect(200);
    await agent.post('/login').type('form').send({ email, password, _csrf: token(login.text) }).expect(302);
    const page = await agent.get('/seller/products/new').expect(200);
    const _csrf = token(page.text);
    const fields = { _csrf, title: 'Canvas bag', description: DESCRIPTION, categoryPublicId: bags.publicId, price: '40000', weightGrams: '300', 'attribute[material]': 'Canvas' };
    const create = body => agent.post('/seller/products').set('Accept', 'application/json').type('form').send({ ...fields, ...body });

    // One bad field saves nothing at all: no product, no place, no stock.
    for (const [body, status, message] of [
      [{ quantity: '5' }, 422, /city and address/],
      [{ quantity: '-1', city: 'Kampala', address: 'Plot 2 Market Street' }, 422, /cannot be negative/],
      [{ quantity: '5', warehousePublicId: 'whs_someone_elses' }, 422, /Choose where/],
      [{ optionName: 'Size', optionRows: JSON.stringify([{ value: 'S' }, { value: 's' }]) }, 422, /listed once/],
      [{ optionName: 'Size', optionRows: JSON.stringify([{ value: '' }]) }, 422, /Name every/],
      [{ optionRows: 'not json', optionName: 'Size' }, 422, /Check the sizes/],
      [{ optionName: 'Size', optionRows: JSON.stringify([{ value: 'S', price: '-4' }]) }, 422, /price/i],
    ]) {
      const response = await create(body);
      assert.equal(response.status, status, JSON.stringify(response.body));
      assert.match(response.body.error.message, message);
    }
    assert.deepEqual(await Promise.all([Product, ProductVariant, Warehouse, StockItem].map(model => model.countDocuments())), [0, 0, 0, 0]);

    const single = await create({ quantity: '4', city: 'Kampala', address: 'Plot 2 Market Street', doorTrial: 'true' }).expect(200);
    const first = await Product.findOne({ publicId: single.body.publicId });
    assert.equal(first.doorTrial, true);
    assert.equal(first.attributes.get('material'), 'Canvas');
    const [variant] = await ProductVariant.find({ productId: first._id });
    assert.match(variant.sku, /^CAN-[0-9A-F]{6}$/, 'a stock code is made when the seller leaves it empty');
    assert.equal((await StockItem.findOne({ variantId: variant._id })).onHand, 4);
    assert.equal((await InventoryMovement.findOne({ variantId: variant._id })).type, 'receipt');
    const place = await Warehouse.findOne({ storeId: store._id });
    const early = await agent.post(`${single.body.href}/submit`).set('Accept', 'application/json').type('form').send({ _csrf, version: single.body.version }).expect(422);
    assert.match(early.body.error.message, /images/);
    const draftPage = await agent.get(single.body.href).expect(200);
    assert.match(draftPage.text, /Add 3 more photos/);
    assert.doesNotMatch(draftPage.text, /Add Material/);

    if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return;
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const cookie = (await agent.get('/seller/products/new')).headers['set-cookie'].find(value => value.startsWith('cm.sid=')).split(';')[0];
    await context.addCookies([{ name: 'cm.sid', value: cookie.slice(cookie.indexOf('=') + 1), url: origin }]);
    const tab = await context.newPage(), errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    tab.on('console', entry => { if (/Content Security Policy/i.test(entry.text())) errors.push(entry.text()); });
    await tab.goto(origin + '/seller/products/new');
    const form = tab.locator('form[data-product-create]');
    const picture = async (color, width = 800) => ({ name: `${color.slice(1)}.png`, mimeType: 'image/png', buffer: await sharp({ create: { width, height: width, channels: 3, background: color } }).png().toBuffer() });
    const shot = async name => { if (process.env.PRODUCT_CREATE_SHOTS) await tab.screenshot({ path: `${process.env.PRODUCT_CREATE_SHOTS}/${name}.png`, fullPage: true }); };

    // While the AI is down the seller is told so, and nothing is filled in for them.
    aiDown = true;
    await form.locator('[data-photo-input]').setInputFiles([await picture('#8b5a2b'), await picture('#7a4a20'), await picture('#ffffff', 200)]);
    await tab.waitForFunction(() => document.querySelector('[data-ai-status]').dataset.state === 'warning' && !document.querySelector('[data-ai-write]').disabled);
    assert.match(await form.locator('[data-ai-status]').innerText(), /could not read your photos just now.*ffffff\.png is too small/s);
    assert.equal(await form.locator('[name="title"]').inputValue(), '');
    assert.equal(await form.locator('[data-photo-list] li').count(), 2);

    aiDown = false;
    await form.locator('[name="tags"]').fill('my own words');
    await form.locator('[data-ai-write]').click();
    await tab.waitForFunction(() => document.querySelector('[data-ai-status]').dataset.state === 'done');
    assert.equal(aiRequests.at(-1).input[0].content.filter(part => part.type === 'input_image').length, 2);
    assert.match(await form.locator('[data-ai-status]').innerText(), /AI wrote this listing from your photos\. Check it, then set your price\./);
    assert.equal(await form.locator('[name="title"]').inputValue(), 'Brown tote bag with front pocket');
    assert.equal(await form.locator('[name="description"]').inputValue(), DESCRIPTION);
    assert.equal(await form.locator('[name="tags"]').inputValue(), 'my own words', 'what the seller typed is kept');
    assert.equal(await form.locator('[name="categoryPublicId"]').inputValue(), bags.publicId);
    assert.equal(await form.locator('[name="brandPublicId"]').inputValue(), `brd_${suffix}`);
    assert.equal(await form.locator('[name="attribute[material]"]').inputValue(), 'Canvas');
    assert.equal(await form.locator('[name="price"]').inputValue(), '', 'the seller sets the price');
    assert.equal(await form.locator('[data-ai-similar]').isVisible(), false);

    // Review is refused on the page until everything it needs is there.
    await form.locator('[data-save-review]').click();
    assert.match(await form.locator('[data-save-status]').innerText(), /3 photos \(you have 2\), price, stock quantity/);
    await form.locator('[data-photo-input]').setInputFiles([await picture('#c08a50')]);
    await form.locator('[data-photo-list] li').nth(2).getByRole('button', { name: 'Make photo 3 the cover' }).click();
    await form.locator('[name="price"]').fill('45000');
    await form.locator('[name="compareAt"]').fill('50000');
    await form.locator('[data-options-toggle]').check();
    const row = index => form.locator('.create-option-row').nth(index);
    await row(0).locator('[data-option="value"]').fill('Small');
    await row(0).locator('[data-option="quantity"]').fill('3');
    await row(1).locator('[data-option="value"]').fill('Large');
    await row(1).locator('[data-option="price"]').fill('55000');
    await row(1).locator('[data-option="quantity"]').fill('7');
    assert.equal(await form.locator('[name="warehousePublicId"]').inputValue(), place.publicId, 'the place already used is chosen');
    assert.equal(await form.locator('[data-create-checklist] li[data-done="false"]').count(), 0);
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing runs off a phone screen');
    await shot('create-phone');
    await tab.setViewportSize({ width: 1280, height: 900 });
    await shot('create-desktop');

    // One photo is refused the first time. The draft is kept and the next press finishes the rest.
    let refuse = true;
    await tab.route('**/images', route => { if (refuse && route.request().postData()?.includes('name="position"\r\n\r\n1')) { refuse = false; return route.abort(); } return route.continue(); });
    await form.locator('[data-save-review]').click();
    await tab.waitForFunction(() => document.querySelector('[data-save-status]').dataset.state === 'error');
    assert.match(await form.locator('[data-save-status]').innerText(), /Your draft is saved, but photo 2 was not/);
    await shot('create-retry');
    await Promise.all([tab.waitForURL(url => url.pathname.startsWith('/seller/products/prd_')), form.locator('[data-save-draft]').click()]);
    const product = await Product.findOne({ title: 'Brown tote bag with front pocket' });
    assert.equal(await Product.countDocuments(), 2, 'trying again never makes a second product');
    assert.equal(product.status, 'published');
    const variants = await ProductVariant.find({ productId: product._id }).sort({ priceMinor: 1 });
    assert.deepEqual(variants.map(item => [item.title, item.priceMinor, item.compareAtMinor ?? null, item.options.get('Size')]), [['Small', 45_000, 50_000, 'Small'], ['Large', 55_000, null, 'Large']]);
    assert.deepEqual(await Promise.all(variants.map(async item => (await StockItem.findOne({ variantId: item._id })).onHand)), [3, 7]);
    assert.equal(await Warehouse.countDocuments(), 1);
    const media = await ProductMedia.find({ productId: product._id }).sort({ position: 1 });
    assert.deepEqual(media.map(item => [item.position, item.altText]), [[0, product.title], [1, `${product.title}, photo 2`], [2, `${product.title}, photo 3`]]);
    await shot('sent');

    // A saved draft lists what is missing and takes several photos at once.
    await tab.goto(origin + single.body.href);
    assert.match(await tab.locator('.role-publish-card').innerText(), /Add 3 more photos/);
    const more = tab.locator('form[data-product-photos]');
    await more.locator('[name="image"]').setInputFiles([await picture('#101010'), await picture('#202020'), await picture('#303030')]);
    await Promise.all([tab.waitForNavigation(), more.locator('button[type="submit"]').click()]);
    assert.equal(await ProductMedia.countDocuments({ productId: first._id }), 3);
    assert.match(await tab.locator('.role-publish-card').innerText(), /It goes on sale as soon as you publish/);
    await shot('draft');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => provider.close(resolve));
    assert.equal(mongoose.connection.name, database);
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await fs.rm(process.env.UPLOAD_DIR, { recursive: true, force: true });
  }
});
