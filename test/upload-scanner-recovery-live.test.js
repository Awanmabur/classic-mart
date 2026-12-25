import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import mongoose from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';

const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const suffix = crypto.randomBytes(8).toString('hex');
const token = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

// A stand-in for the ClamAV service: the version check first, then one scanned upload.
const scanner = net.createServer(socket => {
  let received = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', chunk => {
    received = Buffer.concat([received, chunk]);
    if (received.toString('latin1').startsWith('zVERSION\0')) {
      const [weekday, month, day, year, time] = new Date().toUTCString().replace(',', '').split(' ').reduce((parts, part, index) => {
        parts[[0, 2, 1, 3, 4][index]] = part; return parts;
      }, []);
      return socket.end(`ClamAV 1.5.5/28210/${weekday} ${month} ${String(Number(day)).padStart(2, ' ')} ${time} ${year}\0`);
    }
    if (received.subarray(-4).equals(Buffer.alloc(4))) socket.end('stream: OK\0');
  });
});

test('a scanner outage keeps the seller on the form with a clear message, and uploads work once it is back', { skip: !uri, timeout: 120_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  await new Promise(resolve => scanner.listen(0, '127.0.0.1', resolve));
  const { port } = scanner.address();
  await new Promise(resolve => scanner.close(resolve));
  Object.assign(process.env, { NODE_ENV: 'test', MANUAL_APPROVALS: 'true', SIMPLE_LOGIN: 'false', MAIL_MODE: 'log', REDIS_URL: '', UPLOAD_DIR: `/tmp/classicmart-scanner-${suffix}`,
    MALWARE_SCAN_MODE: 'clamd', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(port) });
  await mongoose.connect(uri, { dbName: `classicmart_scanner_test_${suffix}` });
  try {
    const { createApp } = await import('../src/app.js');
    const { User, CountrySetting, Category, Product, ProductVariant, ProductMedia, VerificationDocument } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { getOrCreateStore } = await import('../src/services/store.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
    const email = `scanner-${suffix}@example.com`, password = `Scanner-${suffix}A1!`, phone = '+2567' + crypto.randomInt(10_000_000, 99_999_999);
    const user = await User.create({ publicId: `usr_${suffix}`, name: 'Scanner Seller', email, emailNormalized: email, phone, phoneNormalized: phone, passwordHash: await hashPassword(password),
      role: 'seller', country: 'UG', currency: 'UGX', emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(), consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const { store } = await getOrCreateStore(user);
    const category = await Category.create({ publicId: `cat_${suffix}`, name: 'Bags', slug: `bags-${suffix}`, active: true, countries: ['UG'] });
    const product = await Product.create({ publicId: `prd_${suffix}`, storeId: store._id, ownerUserId: user._id, categoryId: category._id, title: 'City bag', slug: `bag-${suffix}`,
      description: 'A plain city bag for daily use.', countries: ['UG'], status: 'draft' });
    await ProductVariant.create({ publicId: `var_${suffix}`, productId: product._id, storeId: store._id, sku: `BAG-${suffix}`, title: 'Standard', priceMinor: 25_000, currency: 'UGX' });
    const agent = request.agent(createApp(null));
    const login = await agent.get('/login').expect(200);
    await agent.post('/login').type('form').send({ email, password, _csrf: token(login.text) }).expect(302);
    const png = await sharp({ create: { width: 640, height: 640, channels: 3, background: '#ffd6a0' } }).png().toBuffer();
    const file = { filename: 'photo.png', contentType: 'image/png' };
    const productPage = `/seller/products/${product.publicId}`;
    async function uploadDocument() {
      const page = await agent.get('/seller/verification').expect(200);
      return agent.post('/seller/verification/documents').set('Accept', 'text/html').field('_csrf', token(page.text)).field('version', page.text.match(/name="version" value="(\d+)"/)[1])
        .field('documentType', 'identity').attach('document', png, file);
    }
    async function uploadPhoto() {
      const page = await agent.get(productPage).expect(200);
      return agent.post(productPage + '/images').set('Accept', 'text/html').field('_csrf', token(page.text)).field('version', page.text.match(/name="version" value="(\d+)"/)[1])
        .field('altText', 'City bag front').field('position', '0').attach('image', png, file);
    }
    async function snap() {
      const page = await agent.get('/seller/products/new').expect(200);
      return agent.post('/seller/products/snap').set('Accept', 'application/json').field('_csrf', token(page.text)).attach('image', png, file);
    }

    const message = /could not run the safety check on this file, so it was not saved/;
    const document = await uploadDocument();
    assert.equal(document.status, 503);
    assert.match(document.text, message);
    assert.match(document.text, /action="\/seller\/verification\/documents"/, 'the upload form is still there');
    const photo = await uploadPhoto();
    assert.equal(photo.status, 503);
    assert.match(photo.text, message);
    assert.ok(photo.text.includes(`action="${productPage}/images"`), 'the photo form is still there');
    const refused = await snap();
    assert.equal(refused.status, 503);
    assert.match(refused.body.error.message, message);
    assert.equal(await VerificationDocument.countDocuments(), 0, 'an unchecked document is never stored');
    assert.equal(await ProductMedia.countDocuments(), 0, 'an unchecked photo is never stored');

    await new Promise(resolve => scanner.listen(port, '127.0.0.1', resolve));
    assert.equal((await uploadDocument()).status, 302);
    assert.equal((await uploadPhoto()).status, 302);
    assert.equal((await snap()).status, 200);
    assert.equal(await VerificationDocument.countDocuments(), 1);
    assert.equal(await ProductMedia.countDocuments(), 1);
  } finally {
    if (scanner.listening) await new Promise(resolve => scanner.close(resolve));
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await fs.rm(process.env.UPLOAD_DIR, { recursive: true, force: true });
  }
});
