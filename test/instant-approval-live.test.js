import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.MFA_PAUSED = 'true';
process.env.MANUAL_APPROVALS = 'false';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
process.env.UPLOAD_DIR = path.join(os.tmpdir(), 'classicmart-instant-' + crypto.randomBytes(6).toString('hex'));
for (const key of ['SESSION_SECRET', 'TOKEN_PEPPER', 'SECURITY_INTEGRITY_KEY', 'DATA_ENCRYPTION_KEY']) process.env[key] = crypto.randomBytes(32).toString('hex');
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
if (uri) process.env.MONGO_URI = uri;
const csrf = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

test('stores, products and promoters go live at once, and everything already waiting is let through', { skip: !uri, timeout: 240_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /test|verification/i);
  const suffix = crypto.randomBytes(7).toString('hex'), transports = [];
  await mongoose.connect(uri, { dbName: 'classicmart_instant_test_' + suffix });
  try {
    const { Campaign, Category, CountrySetting, DeliveryProfile, EvidenceDocument, Notification, Product, ProductMedia, ProductVariant, PromoterVerification, Review, RiskSignal,
      SellerVerification, StockItem, Store, User, Warehouse } = await import('../src/models/index.js');
    const { createApp } = await import('../src/app.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { releaseWaitingApprovals } = await import('../src/services/instant-approval.js');
    const { addReviewMedia } = await import('../src/services/review-media.js');
    const { publishedProduct } = await import('../src/services/storefront.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    const app = createApp(null), password = 'Instant-' + suffix + '-A1!', passwordHash = await hashPassword(password);
    let sequence = 0;
    const id = prefix => `${prefix}_instant_${suffix}_${++sequence}`;
    const market = await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' });
    const category = await Category.create({ publicId: id('cat'), name: 'Lamps', slug: 'lamps-' + suffix, countries: ['UG'] });
    const restricted = await Category.create({ publicId: id('cat'), name: 'Checked goods', slug: 'checked-' + suffix, countries: ['UG'], restricted: true });
    async function person(role) {
      const index = ++sequence, email = `instant-${suffix}-${index}@example.com`, phone = '+25671' + String(index).padStart(7, '0');
      return User.create({ publicId: id('usr'), name: 'Person ' + index, email, emailNormalized: email, phone, phoneNormalized: phone, passwordHash, role, status: 'active', country: 'UG', currency: 'UGX',
        emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(), consents: { terms: true, privacy: true, recordedAt: new Date() } });
    }
    async function signIn(user) {
      const agent = new http.Agent({ localAddress: '127.0.0.' + (++sequence + 50), keepAlive: false });
      transports.push(agent);
      const client = request.agent(app).use(req => req.agent(agent));
      const form = await client.get('/login').expect(200);
      await client.post('/login').type('form').send({ email: user.email, password, _csrf: csrf(form.text) }).expect(302);
      return client;
    }
    async function listing(store, { status = 'draft', stock = 5, ...values } = {}) {
      const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: store.ownerUserId, categoryId: category._id, title: 'Bright desk lamp ' + (++sequence), slug: 'lamp-' + sequence + suffix,
        description: 'A bright and sturdy desk lamp for reading and study at home, with a long cable and a warm light. '.repeat(2), tags: ['lamp', 'desk'], countries: ['UG'], status, ...values });
      const variant = await ProductVariant.create({ publicId: id('var'), productId: product._id, storeId: store._id, sku: 'SKU-' + sequence + suffix, title: 'Standard', currency: 'UGX', priceMinor: 45000, active: true });
      await ProductMedia.create([0, 1, 2].map(position => ({ publicId: id('med'), productId: product._id, storeId: store._id, position, altText: 'Desk lamp ' + position, status: 'ready', source: 'upload', storageKey: id('key'), thumbnailStorageKey: id('thumb'),
        originalName: 'lamp.png', mimeType: 'image/webp', sizeBytes: 1000, width: 640, height: 640, checksumSha256: crypto.randomBytes(32).toString('hex') })));
      const warehouse = await Warehouse.findOne({ storeId: store._id }) || await Warehouse.create({ publicId: id('whs'), storeId: store._id, ownerUserId: store.ownerUserId, name: 'Main', city: 'Kampala', address: 'Plot 1, Kampala Road', country: 'UG', active: true });
      await StockItem.create({ publicId: id('stk'), storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: stock });
      return product;
    }
    const seller = await person('seller'), client = await signIn(seller);
    let store;

    await t.test('a new seller has an open store and is not asked for documents', async () => {
      const page = await client.get('/seller/overview').set('accept', 'text/html').expect(200);
      assert.doesNotMatch(page.text, /data-seller-verification-notice/);
      store = await Store.findOne({ ownerUserId: seller._id });
      assert.deepEqual([store.status, store.autoApproved], ['verified', true]);
      await client.get('/seller/verification').expect(302).expect('location', '/seller/store');
    });

    await t.test('one press puts a complete product on sale', async () => {
      const product = await listing(store), path = '/seller/products/' + product.publicId;
      const page = await client.get(path).expect(200);
      assert.match(page.text, />Publish Product<\/button>/);
      assert.doesNotMatch(page.text, /Submit for Review/);
      const saved = await client.post(path + '/submit').set('accept', 'application/json').set('x-csrf-token', csrf(page.text)).send({ version: product.__v }).expect(200);
      assert.equal(saved.body.status, 'published');
      const shown = await publishedProduct(product.publicId, market);
      assert.equal(shown.id, product.publicId);
      assert.equal(shown.seller.documentsChecked, false, 'buyers are not told that staff checked this seller');
    });

    await t.test('incomplete, restricted and once rejected products do not slip through', async () => {
      const post = async (product, status) => {
        const page = await client.get('/seller/products/' + product.publicId).expect(200);
        return client.post('/seller/products/' + product.publicId + '/submit').set('accept', 'application/json').set('x-csrf-token', csrf(page.text)).send({ version: product.__v }).expect(status);
      };
      await post(await listing(store, { stock: 0 }), 422);
      await post(await listing(store, { description: 'A counterfeit lamp that looks like the real one, sold at a low price to everyone in town.' }), 422);
      assert.equal((await post(await listing(store, { categoryId: restricted._id }), 200)).body.status, 'submitted');
      const rejected = await listing(store, { moderation: { reviewHistory: [{ action: 'reject', actorUserId: new mongoose.Types.ObjectId(), reason: 'Not allowed.' }] } });
      assert.equal((await post(rejected, 200)).body.status, 'submitted');
    });

    await t.test('a promoter starts as soon as they send their details', async () => {
      const promoter = await person('promoter'), member = await signIn(promoter);
      const page = await member.get('/promoter/profile?section=business').expect(200);
      const version = page.text.match(/name="verificationVersion" value="([^"]*)"/)[1];
      await member.post('/promoter/profile/verification').type('form').send({ _csrf: csrf(page.text), verificationVersion: version, channels: 'WhatsApp', niches: 'Home', audienceSize: 100, disclosureAccepted: 'on' }).expect(302);
      assert.equal((await PromoterVerification.findOne({ userId: promoter._id })).status, 'verified');
    });

    await t.test('every workspace links back to the shop', async () => {
      const shopper = await signIn(await person('customer'));
      for (const page of [await client.get('/seller/products').expect(200), await shopper.get('/dashboard').expect(200)]) assert.equal(page.text.match(/class="[^"]*back-to-shop[^"]*" href="\/"/g).length, 2);
    });

    await t.test('a review that went live at once takes its photos for a short time', async () => {
      const review = values => Review.create({ publicId: id('rev'), userId: seller._id, orderId: new mongoose.Types.ObjectId(), orderPublicId: id('ord'), productId: new mongoose.Types.ObjectId(), productPublicId: id('prd'), country: 'UG', rating: 5, body: 'A very good lamp.', status: 'published', ...values });
      const file = { buffer: await sharp({ create: { width: 640, height: 640, channels: 3, background: '#ffcc33' } }).png().toBuffer(), mimetype: 'image/png', originalname: 'lamp.png' };
      const add = row => addReviewMedia({ user: seller }, row.publicId, file), closed = { code: 'REVIEW_MEDIA_CLOSED' };
      await add(await review());
      await assert.rejects(add(await review({ createdAt: new Date(Date.now() - 31 * 60_000) })), closed);
      await assert.rejects(add(await review({ moderatedAt: new Date() })), closed, 'staff have already decided');
    });

    await t.test('the worker lets through what was waiting, and leaves staff refusals alone', async () => {
      const makeStore = async () => { const owner = await person('seller'); return Store.create({ publicId: id('str'), ownerUserId: owner._id, name: 'Waiting ' + sequence, slug: 'waiting-' + id('s').replaceAll('_', '-'), country: 'UG', currency: 'UGX' }); };
      const record = (row, status) => SellerVerification.create({ publicId: id('kyc'), storeId: row._id, userId: row.ownerUserId, status, sellerType: 'individual', legalName: 'Waiting Legal', submittedAt: new Date() });
      const [fresh, sent, refused] = [await makeStore(), await makeStore(), await makeStore()];
      await record(sent, 'submitted'); await record(refused, 'rejected');
      const waiting = await listing(sent, { status: 'submitted' }), soldOut = await listing(sent, { status: 'submitted', stock: 0 }), high = await listing(sent, { status: 'submitted', categoryId: restricted._id, moderation: { riskLevel: 'high', secondReviewRequired: true } });
      const promoter = await PromoterVerification.create({ publicId: id('prv'), userId: (await person('promoter'))._id, country: 'UG', status: 'submitted', channels: ['WhatsApp'], niches: ['Home'] });
      const campaign = await Campaign.create({ publicId: id('cmp'), ownerUserId: sent.ownerUserId, storeId: sent._id, country: 'UG', name: 'Lamp campaign', status: 'submitted', productPublicIds: [waiting.publicId], facts: ['Warm light'] });
      const riderUser = await person('delivery'), riderId = id('dlp');
      const document = await EvidenceDocument.create({ publicId: id('evd'), ownerUserId: riderUser._id, country: 'UG', contextType: 'delivery_verification', contextPublicId: riderId, documentType: 'identity', storageKey: id('key'), mimeType: 'image/webp', size: 10, status: 'ready' });
      const rider = await DeliveryProfile.create({ publicId: riderId, userId: riderUser._id, country: 'UG', transport: 'bicycle', serviceAreas: ['Ntinda'], verificationStatus: 'submitted', evidenceDocumentIds: [document._id] });
      const review = () => Review.create({ publicId: id('rev'), userId: new mongoose.Types.ObjectId(), orderId: new mongoose.Types.ObjectId(), orderPublicId: id('ord'), productId: waiting._id, productPublicId: waiting.publicId, country: 'UG', rating: 5, body: 'A very good lamp.' });
      const [kind, flagged] = [await review(), await review()];
      await RiskSignal.create({ publicId: id('rsk'), country: 'UG', subjectType: 'user', subjectPublicId: id('usr'), type: 'review_velocity', severity: 'medium', evidence: [flagged.publicId] });

      const result = await releaseWaitingApprovals();
      assert.deepEqual(result, { stores: 2, products: 2, promoters: 1, campaigns: 1, riders: 1, reviews: 1 });
      const state = async (Model, row, field = 'status') => (await Model.findById(row._id).lean())[field];
      assert.deepEqual([await state(Store, fresh), await state(Store, sent), await state(Store, refused)], ['verified', 'verified', 'pending_verification']);
      assert.equal((await SellerVerification.findOne({ storeId: sent._id })).status, 'approved');
      assert.deepEqual([await state(Product, waiting), await state(Product, soldOut), await state(Product, high)], ['published', 'changes_requested', 'submitted']);
      assert.equal(await state(PromoterVerification, promoter), 'verified');
      assert.equal(await state(Campaign, campaign), 'active');
      assert.deepEqual([await state(DeliveryProfile, rider, 'verificationStatus'), await state(DeliveryProfile, rider, 'codEnabled')], ['approved', false]);
      assert.deepEqual([await state(Review, kind), await state(Review, flagged)], ['published', 'pending']);
      assert.equal(await Notification.countDocuments({ userId: sent.ownerUserId, title: 'Your store is open' }), 1);
      assert.deepEqual(await releaseWaitingApprovals(), { stores: 0, products: 0, promoters: 0, campaigns: 0, riders: 0, reviews: 0 }, 'a second pass finds nothing');
    });
  } finally {
    for (const agent of transports) agent.destroy();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await fs.rm(process.env.UPLOAD_DIR, { recursive: true, force: true });
  }
});
