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

// A small MP4: ftyp, then a movie box holding a 12-second header, user data
// with a recording place, and one track with its own user data, then media.
function box(type, ...children) {
  const body = Buffer.concat(children.map(child => Buffer.isBuffer(child) ? child : Buffer.from(child)));
  const header = Buffer.alloc(8); header.writeUInt32BE(body.length + 8, 0); header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
}
function sampleVideo(seconds = 12) {
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\x02\0isomiso2mp41', 'latin1')),
    box('moov', box('mvhd', mvhd), box('udta', box('\xa9xyz', '+00.3476+032.5825/')), box('trak', box('tkhd', Buffer.alloc(84)), box('udta', box('name', 'Pixel')))),
    box('mdat', Buffer.alloc(256, 7)),
  ]);
}

test('phone video location boxes are blanked in place and the length is read', async () => {
  const { blankVideoMetadata } = await import('../src/services/review-media.js');
  const video = sampleVideo(12), size = video.length;
  const info = blankVideoMetadata(video);
  assert.equal(video.length, size, 'every byte offset stays where it was');
  assert.equal(info.blanked, 2);
  assert.equal(info.durationSeconds, 12);
  assert.equal(info.sawMovie, true);
  assert.equal(video.includes(Buffer.from('udta')), false);
  assert.equal(video.includes(Buffer.from('\xa9xyz', 'latin1')), true, 'the inner box is now unreachable padding');
  // Broken sizes never read past the file.
  const broken = Buffer.from(video); broken.writeUInt32BE(0xffffff, 0);
  assert.doesNotThrow(() => blankVideoMetadata(broken));
});

test('ask people who bought it, and photo and video reviews', { skip: !uri, timeout: 240_000 }, async t => {
  const target = new URL(uri); assert.equal(target.hostname, '127.0.0.1'); assert.match(target.pathname, /verification|test/i);
  const suffix = crypto.randomBytes(7).toString('hex');
  await mongoose.connect(uri, { dbName: 'classicmart_review_community_test_' + suffix });
  const transports = [];
  try {
    const { createApp } = await import('../src/app.js');
    const { User, PlatformGrant, CountrySetting, Store, StoreMember, Category, Brand, Product, ProductVariant, Order, Notification, ProductQuestion, Review, RiskSignal } = await import('../src/models/index.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { beginMfaEnrollment, confirmMfaEnrollment, totpCode } = await import('../src/services/mfa.js');
    const { readMediaObjectBuffer } = await import('../src/services/object-storage.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const app = createApp(null), password = 'Community-' + suffix + '-A1!', passwordHash = await hashPassword(password);
    let sequence = 0;
    const id = prefix => `${prefix}_${suffix}_${++sequence}`;
    async function actor(role = 'customer', { grant = '' } = {}) {
      const index = ++sequence, email = `community-${suffix}-${index}@example.com`, phone = '+25675' + String(index).padStart(7, '0');
      let user = await User.create({ publicId: id('usr'), name: role + ' community ' + index, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash, role, country: 'UG', currency: 'UGX', locale: 'en-UG', operationalCountries: ['UG'], emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(),
        platformAccessManagedAt: grant ? new Date() : undefined, consents: { terms: true, privacy: true, recordedAt: new Date() } });
      if (grant) await PlatformGrant.create({ publicId: id('pgr'), userId: user._id, role: grant, operationalCountries: ['UG'], status: 'active', startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 86400_000), reason: 'Isolated review community authorization', approvalPublicId: id('apr'), approvedByUserId: new mongoose.Types.ObjectId() });
      const pending = await beginMfaEnrollment(user._id, password), confirmed = await confirmMfaEnrollment(user._id, totpCode(pending.secret));
      user = confirmed.user;
      const transport = new http.Agent({ localAddress: '127.0.0.' + (60 + (index % 90)), keepAlive: false }); transports.push(transport);
      const client = request.agent(app).use(req => req.agent(transport));
      const form = await client.get('/login').expect(200);
      await client.post('/login').type('form').send({ email, password, _csrf: csrf(form.text) }).expect(302);
      const challenge = await client.get('/mfa').expect(200);
      await client.post('/mfa').type('form').send({ code: confirmed.codes[0], _csrf: csrf(challenge.text) }).expect(302);
      const token = (await client.get('/api/v1/cart').expect(200)).body.csrfToken;
      const send = (path, body) => client.post(path).set('Accept', 'application/json').set('x-csrf-token', token).send(body);
      return { user, client, token, send };
    }

    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true, growth: { loyaltyEnabled: false, referralEnabled: false } });
    const seller = await actor('seller'), staff = await actor('customer');
    const store = await Store.create({ publicId: id('sto'), ownerUserId: seller.user._id, name: 'Community store', slug: id('store'), country: 'UG', currency: 'UGX', status: 'verified', verifiedAt: new Date() });
    await StoreMember.create({ publicId: id('stm'), storeId: store._id, userId: staff.user._id, role: 'support', status: 'active', invitedByUserId: seller.user._id, acceptedAt: new Date() });
    const category = await Category.create({ publicId: id('cat'), name: 'Shoes', slug: id('shoes'), countries: ['UG'], active: true });
    const brand = await Brand.create({ publicId: id('brand'), name: 'Community brand', slug: id('brand'), status: 'approved' });
    const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: seller.user._id, categoryId: category._id, brandId: brand._id, title: 'Canvas shoes', slug: id('shoes'),
      description: 'Light canvas shoes.', countries: ['UG'], status: 'published', publishedAt: new Date(), moderation: { riskLevel: 'high', secondReviewRequired: false,
        firstApprovalByUserId: new mongoose.Types.ObjectId(), firstApprovalAt: new Date(), reviewedByUserId: new mongoose.Types.ObjectId(), reviewedAt: new Date() } });
    const variant = await ProductVariant.create({ publicId: id('var'), productId: product._id, storeId: store._id, title: 'Size 42', sku: id('sku'), priceMinor: 30_000, currency: 'UGX', active: true });
    async function delivered(user, quantity = 1) {
      const item = { linePublicId: id('line'), productId: product._id, variantId: variant._id, storeId: store._id, reservationPublicId: id('rsv'), productPublicId: product.publicId, variantPublicId: variant.publicId,
        storePublicId: store.publicId, title: product.title, variantTitle: variant.title, sku: variant.sku, quantity, deliveredQuantity: quantity, unitPriceMinor: 30_000, lineTotalMinor: 30_000 * quantity, currency: 'UGX' };
      return Order.create({ publicId: id('ord'), idempotencyKey: id('order'), checkoutId: id('checkout'), cartPublicId: id('cart'), sessionKey: id('session'), userId: user._id, country: 'UG',
        status: 'paid', paymentState: 'paid', fulfillmentState: 'delivered', paymentMethod: 'mobile', deliveryMethod: 'standard',
        contact: { fullName: user.name, email: user.email, phone: user.phone, address: 'Plot 1 Road', city: 'Kampala', country: 'UG' },
        totals: { subtotalMinor: 30_000 * quantity, shippingMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 30_000 * quantity, currency: 'UGX' }, items: [item], reservationExpiresAt: new Date(Date.now() + 600_000) });
    }
    const asker = await actor(), buyerB = await actor(), buyerC = await actor(), stranger = await actor();
    await delivered(buyerB.user); await delivered(buyerC.user);

    let question;
    await t.test('a question goes to people who bought it, each asked at most once a day', async () => {
      const created = (await asker.send(`/api/v1/storefront/products/${product.publicId}/questions`, { question: 'Do these run small or true to size?' }).expect(201)).body.question;
      assert.equal(created.buyersAsked, 2);
      question = await ProductQuestion.findOne({ publicId: created.id }).lean();
      const notes = await Notification.find({ type: 'buyer_question' }).lean();
      assert.deepEqual(notes.map(note => String(note.userId)).sort(), [String(buyerB.user._id), String(buyerC.user._id)].sort());
      assert.ok(notes.every(note => note.href === `/products/${product.publicId}#question-${created.id}` && /You bought it/.test(note.body)));
      const again = (await asker.send(`/api/v1/storefront/products/${product.publicId}/questions`, { question: 'Is the sole soft enough for long walks?' }).expect(201)).body.question;
      assert.equal(again.buyersAsked, 0, 'nobody is asked twice in a day');
    });

    await t.test('only people who received it can answer, once each, and the seller answers from the seller workspace', async () => {
      assert.deepEqual((await stranger.client.get(`/api/v1/storefront/products/${product.publicId}/buyer-questions`).set('Accept', 'application/json').expect(200)).body, { canAnswer: false, waiting: [] });
      assert.equal((await stranger.send(`/api/v1/storefront/questions/${question.publicId}/answers`, { answer: 'I think so.' }).expect(403)).body.error.code, 'ANSWER_NOT_BUYER');
      await delivered(staff.user);
      assert.equal((await staff.send(`/api/v1/storefront/questions/${question.publicId}/answers`, { answer: 'True to size.' }).expect(403)).body.error.code, 'ANSWER_SELLER_STAFF');
      const waiting = (await buyerB.client.get(`/api/v1/storefront/products/${product.publicId}/buyer-questions`).set('Accept', 'application/json').expect(200)).body;
      assert.equal(waiting.canAnswer, true);
      assert.ok(waiting.waiting.some(row => row.publicId === question.publicId));
      const answer = (await buyerB.send(`/api/v1/storefront/questions/${question.publicId}/answers`, { answer: 'They run a little small. Take one size up.' }).expect(201)).body.answer;
      assert.match(answer.id, /^ans_/);
      assert.equal((await buyerB.send(`/api/v1/storefront/questions/${question.publicId}/answers`, { answer: 'Again' }).expect(409)).body.error.code, 'ANSWER_EXISTS');
      const after = (await buyerB.client.get(`/api/v1/storefront/products/${product.publicId}/buyer-questions`).set('Accept', 'application/json').expect(200)).body;
      assert.equal(after.waiting.some(row => row.publicId === question.publicId), false);
    });

    await t.test('the product page shows buyer answers marked as bought, never who wrote them', async () => {
      const list = (await request(app).get(`/api/v1/storefront/products/${product.publicId}/questions`).set('Accept', 'application/json').expect(200)).body.questions;
      assert.equal(list.length, 1);
      assert.deepEqual(Object.keys(list[0]).sort(), ['answer', 'buyerAnswers', 'createdAt', 'publicId', 'question']);
      assert.equal(list[0].answer, null);
      assert.deepEqual(Object.keys(list[0].buyerAnswers[0]).sort(), ['body', 'createdAt', 'id']);
      assert.equal(list[0].buyerAnswers[0].body, 'They run a little small. Take one size up.');
      const page = await request(app).get(`/products/${product.publicId}`).expect(200);
      assert.doesNotMatch(page.text, new RegExp(String(buyerB.user._id)));
    });

    await t.test('three reports from different shoppers hide an answer and send it to moderation', async () => {
      const answerId = (await ProductQuestion.findById(question._id).lean()).buyerAnswers[0].publicId;
      assert.equal((await buyerB.send(`/api/v1/storefront/questions/${question.publicId}/answers/${answerId}/report`, {}).expect(403)).body.error.code, 'ANSWER_REPORT_OWN');
      assert.equal((await asker.send(`/api/v1/storefront/questions/${question.publicId}/answers/${answerId}/report`, {}).expect(200)).body.hidden, false);
      assert.equal((await asker.send(`/api/v1/storefront/questions/${question.publicId}/answers/${answerId}/report`, {}).expect(200)).body.hidden, false, 'one shopper counts once');
      assert.equal((await stranger.send(`/api/v1/storefront/questions/${question.publicId}/answers/${answerId}/report`, {}).expect(200)).body.hidden, false);
      assert.equal((await buyerC.send(`/api/v1/storefront/questions/${question.publicId}/answers/${answerId}/report`, {}).expect(200)).body.hidden, true);
      const list = (await request(app).get(`/api/v1/storefront/products/${product.publicId}/questions`).set('Accept', 'application/json').expect(200)).body.questions;
      assert.equal(list.length, 0);
      const signal = await RiskSignal.findOne({ type: 'buyer_answer_reported' }).lean();
      assert.deepEqual(signal.evidence, [question.publicId, answerId]);
      assert.equal(signal.subjectPublicId, buyerB.user.publicId);
    });

    await t.test('a buyer adds photos and a video to their review; they are public only once it is published', async () => {
      const review = (await buyerB.send('/api/v1/reviews', { productId: product.publicId, rating: 5, title: 'Comfortable', body: 'Light and comfortable for long days at work.' }).expect(201)).body.review;
      const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#c0392b' } }).jpeg().withMetadata({ exif: { IFD0: { Copyright: 'buyer' } } }).toBuffer();
      const upload = (entry, buffer, filename, contentType) => entry.client.post(`/api/v1/reviews/${review.publicId}/media`).set('Accept', 'application/json').set('x-csrf-token', entry.token).attach('file', buffer, { filename, contentType });
      const first = (await upload(buyerB, photo, 'shoe.jpg', 'image/jpeg').expect(201)).body.media;
      assert.equal(first.kind, 'image');
      assert.equal((await upload(buyerB, sampleVideo(75), 'long.mp4', 'video/mp4').expect(422)).body.error.code, 'REVIEW_VIDEO_TOO_LONG');
      assert.equal((await upload(buyerB, Buffer.from('not really a video at all'), 'fake.mp4', 'video/mp4').expect(422)).body.error.code, 'REVIEW_VIDEO_INVALID');
      const video = (await upload(buyerB, sampleVideo(20), 'walk.mp4', 'video/mp4').expect(201)).body.media;
      assert.equal(video.kind, 'video');
      assert.equal((await upload(buyerB, sampleVideo(5), 'again.mp4', 'video/mp4').expect(409)).body.error.code, 'REVIEW_MEDIA_FULL');
      for (let index = 0; index < 3; index += 1) await upload(buyerB, photo, `shoe-${index}.jpg`, 'image/jpeg').expect(201);
      assert.equal((await upload(buyerB, photo, 'fifth.jpg', 'image/jpeg').expect(409)).body.error.code, 'REVIEW_MEDIA_FULL');
      assert.equal((await upload(buyerC, photo, 'other.jpg', 'image/jpeg').expect(404)).body.error.code, 'REVIEW_NOT_FOUND');
      const stored = await Review.findOne({ publicId: review.publicId }).lean();
      assert.equal(stored.media.length, 5);
      const savedVideo = await readMediaObjectBuffer(stored.media.find(row => row.kind === 'video').storageKey);
      assert.equal(savedVideo.includes(Buffer.from('udta')), false, 'the stored video has no user data box');
      const savedPhoto = await sharp(await readMediaObjectBuffer(stored.media[0].storageKey)).metadata();
      assert.equal(savedPhoto.format, 'webp');
      assert.equal(savedPhoto.exif, undefined, 'photo metadata is dropped');
      const href = `/reviews/${review.publicId}/media/${video.id}`;
      await request(app).get(href).expect(404);
      await buyerB.client.get(href).expect(200);
      const moderator = await actor('customer', { grant: 'moderator' });
      const checked = await moderator.client.get(`/moderation/reviews/${review.publicId}/media/${video.id}`).expect(200);
      assert.equal(checked.headers['content-type'], 'video/mp4');
      await Review.updateOne({ _id: stored._id }, { $set: { status: 'published', publishedAt: new Date() } });
      const ranged = await request(app).get(href).set('Range', 'bytes=0-15').expect(206);
      assert.equal(ranged.headers['content-range'], `bytes 0-15/${savedVideo.length}`);
      assert.equal(ranged.headers['cache-control'], 'public, max-age=300');
      await request(app).get(`/reviews/${review.publicId}/media/${first.id}?size=thumb`).expect(200).expect('content-type', 'image/webp');
      assert.equal((await buyerB.client.post(`/api/v1/reviews/${review.publicId}/media`).set('Accept', 'application/json').set('x-csrf-token', buyerB.token).attach('file', photo, { filename: 'late.jpg', contentType: 'image/jpeg' }).expect(409)).body.error.code, 'REVIEW_MEDIA_CLOSED');
      const listed = (await request(app).get(`/api/v1/reviews/product/${product.publicId}`).query({ media: '1' }).set('Accept', 'application/json').expect(200)).body.reviews;
      assert.equal(listed.length, 1);
      assert.equal(listed[0].media.length, 5);
      assert.ok(listed[0].media.every(row => row.src.startsWith(`/reviews/${review.publicId}/media/`) && !('storageKey' in row)));
    });
  } finally {
    for (const transport of transports) transport.destroy();
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
