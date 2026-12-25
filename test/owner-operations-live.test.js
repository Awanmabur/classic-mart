import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.MFA_PAUSED = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
for (const key of ['SESSION_SECRET', 'TOKEN_PEPPER', 'SECURITY_INTEGRITY_KEY', 'DATA_ENCRYPTION_KEY']) process.env[key] = crypto.randomBytes(32).toString('hex');
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
if (uri) process.env.MONGO_URI = uri;
const csrf = html => html.match(/(?:name="_csrf"[^>]*value|name="csrf-token" content)="([^"]+)"/)[1];

test('a sole Super Admin can run every staff queue and finish administrative changes', { skip: !uri, timeout: 240_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /test|verification/i);
  const suffix = crypto.randomBytes(7).toString('hex'), transports = [];
  await mongoose.connect(uri, { dbName: 'classicmart_owner_test_' + suffix });
  try {
    const { ApprovalRequest, AuditLog, Category, CountrySetting, FeatureFlag, Notification, PlatformGrant, Product, SellerVerification, Store, StoreMember, User } = await import('../src/models/index.js');
    const { createApp } = await import('../src/app.js');
    const { hashPassword } = await import('../src/core/crypto.js');
    const { queueModerationAlert } = await import('../src/services/moderation-notifications.js');
    const { queueOwnerAlert } = await import('../src/services/owner-alerts.js');
    const { DASHBOARD_PAGES, routeForPage } = await import('../src/dashboard/registry.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    const app = createApp(null), password = 'Owner-' + suffix + '-A1!', passwordHash = await hashPassword(password);
    let sequence = 0;
    const id = prefix => `${prefix}_owner_${suffix}_${++sequence}`;
    await CountrySetting.create([
      { code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' },
      { code: 'KE', name: 'Kenya', currency: 'KES', locale: 'en-KE', timeZone: 'Africa/Nairobi', phonePrefix: '+254' },
    ]);
    async function person(role, { managed = false } = {}) {
      const index = ++sequence, email = `owner-${suffix}-${index}@example.com`, phone = '+25671' + String(index).padStart(7, '0');
      const user = await User.create({ publicId: id('usr'), name: 'Person ' + index, email, emailNormalized: email, phone, phoneNormalized: phone, passwordHash, role, status: 'active',
        country: 'UG', currency: 'UGX', operationalCountries: role === 'super_admin' ? ['*'] : ['UG'], ...(managed ? { platformAccessManagedAt: new Date() } : {}),
        emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), onboardingCompletedAt: new Date(), consents: { terms: true, privacy: true, recordedAt: new Date() } });
      if (managed) await PlatformGrant.create({ publicId: id('pgr'), userId: user._id, role, operationalCountries: role === 'super_admin' ? ['*'] : ['UG'], startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 86_400_000), status: 'active', reason: 'Test fixture grant', approvalPublicId: id('apr'), approvedByUserId: new mongoose.Types.ObjectId() });
      return { user, email };
    }
    async function signIn(entry) {
      const agent = new http.Agent({ localAddress: '127.0.0.' + (++sequence + 50), keepAlive: false });
      transports.push(agent);
      entry.client = request.agent(app).use(req => req.agent(agent));
      const form = await entry.client.get('/login').expect(200);
      await entry.client.post('/login').type('form').send({ email: entry.email, password, _csrf: csrf(form.text) }).expect(302);
      return entry;
    }
    const owner = await signIn(await person('super_admin', { managed: true })), seller = await person('seller');
    owner.csrf = csrf((await owner.client.get('/super/overview').expect(200)).text);
    const post = (path, input, status = 200) => owner.client.post(path).set('accept', 'application/json').set('x-csrf-token', owner.csrf).send(input).expect(status);
    const store = await Store.create({ publicId: id('str'), ownerUserId: seller.user._id, name: 'Waiting Store', slug: 'waiting-' + suffix, country: 'UG', currency: 'UGX', status: 'pending_verification' });
    await StoreMember.create({ publicId: id('stm'), storeId: store._id, userId: seller.user._id, invitedByUserId: seller.user._id, role: 'owner', status: 'active' });

    await t.test('every country, moderation, finance, support and warehouse page opens for the owner with a way back', async () => {
      for (const workspace of ['admin', 'moderator', 'finance', 'support', 'warehouse']) for (const [pageId] of DASHBOARD_PAGES[workspace]) {
        const page = await owner.client.get(routeForPage(pageId)).set('accept', 'text/html').expect(200);
        assert.match(page.text, /href="\/super\/overview" data-owner-area="superadmin"/, pageId);
      }
    });

    await t.test('a submitted store is counted, explained and linked to its decision', async () => {
      const verification = await SellerVerification.create({ publicId: id('kyc'), storeId: store._id, userId: seller.user._id, status: 'draft', sellerType: 'individual', legalName: 'Waiting Legal' });
      const draft = await owner.client.get('/super/sellers?id=' + store.publicId).set('accept', 'text/html').expect(200);
      assert.match(draft.text, /has started but not sent their documents yet/);
      verification.status = 'submitted'; verification.submittedAt = new Date(); await verification.save();
      const overview = await owner.client.get('/super/overview').set('accept', 'text/html').expect(200);
      assert.match(overview.text, /href="\/admin\/seller-approvals" data-owner-work="stores"><span>1<\/span>/);
      const other = await owner.client.get('/super/overview?country=KE').set('accept', 'application/json').expect(200);
      assert.equal(other.body.queue.rows.find(row => row.key === 'stores').count, 0);
      const record = await owner.client.get('/super/sellers?id=' + store.publicId).set('accept', 'text/html').expect(200);
      assert.ok(record.text.includes('href="/admin/seller-approvals/' + verification.publicId + '"'));
      await owner.client.get('/admin/seller-approvals/' + verification.publicId).set('accept', 'text/html').expect(200);
    });

    await t.test('work nobody is assigned to alerts the owner; staffed work does not', async () => {
      const inTransaction = work => mongoose.connection.transaction(work), href = '/moderation/reviews?record=' + id('rev');
      await inTransaction(session => queueModerationAlert({ country: 'UG', href }, session));
      assert.equal(await Notification.countDocuments({ userId: owner.user._id, type: 'owner_work', href }), 1);
      const moderator = await person('moderator', { managed: true });
      await inTransaction(session => queueModerationAlert({ country: 'UG', href }, session));
      assert.equal(await Notification.countDocuments({ userId: owner.user._id, type: 'owner_work', href }), 1);
      assert.equal(await Notification.countDocuments({ userId: moderator.user._id, type: 'moderation_work', href }), 1);
      assert.equal(await inTransaction(session => queueOwnerAlert({ country: 'UG', title: 'A store', body: 'Waiting', href: '/admin/seller-approvals' }, session)), 1);
    });

    await t.test('the owner suspends and restores a store and a product directly, with a reason the seller sees', async () => {
      const category = await Category.create({ publicId: id('cat'), name: 'Owner goods', slug: 'owner-goods-' + suffix, countries: ['UG'] });
      const product = await Product.create({ publicId: id('prd'), storeId: store._id, ownerUserId: seller.user._id, categoryId: category._id, title: 'Owner checked lamp', slug: 'lamp-' + suffix, description: 'A lamp.', countries: ['UG'], status: 'published' });
      for (const [path, Model, row, before] of [['/super/products', Product, product, 'published'], ['/super/sellers', Store, store, 'pending_verification']]) {
        const version = async () => (await Model.findById(row._id).lean()).__v || 0, reason = 'Checked after a seller complaint.';
        await post(`${path}/${row.publicId}/status`, { action: 'suspend', version: 99, reason }, 409);
        await post(`${path}/${row.publicId}/status`, { action: 'suspend', version: await version(), reason: 'short' }, 422);
        await post(`${path}/${row.publicId}/status`, { action: 'suspend', version: await version(), reason });
        assert.equal((await Model.findById(row._id).lean()).status, 'suspended');
        await post(`${path}/${row.publicId}/status`, { action: 'restore', version: await version(), reason });
        assert.equal((await Model.findById(row._id).lean()).status, before);
        assert.equal(await Notification.countDocuments({ userId: seller.user._id, body: reason, title: /suspended|restored/ }), Model === Product ? 2 : 4);
      }
    });

    await t.test('the owner adds and edits a category for every market', async () => {
      const added = await post('/super/categories', { name: 'Kitchen & Dining', countries: '', attributes: 'size | Size | select | yes | Small, Large', reason: 'New range of goods.' });
      assert.deepEqual([added.body.slug, added.body.countries, added.body.attributes[0].options], ['kitchen-dining', [], ['Small', 'Large']]);
      await post('/super/categories', { name: 'Kitchen & Dining', reason: 'Added twice by mistake.' }, 409);
      const detail = await owner.client.get('/admin/categories/' + added.body.publicId + '?type=categories').set('accept', 'text/html').expect(200);
      assert.match(detail.text, /size \| Size \| select \| yes \| Small, Large/);
      await post('/admin/categories/' + added.body.publicId + '/update?type=categories', { name: 'Kitchen', countries: '', version: added.body.__v || 0, reason: 'Shorter name.' });
      assert.equal((await Category.findOne({ publicId: added.body.publicId }).lean()).name, 'Kitchen');
    });

    await t.test('market forms take percentages and everyday money, and the owner approves their own request', async () => {
      const page = await owner.client.get('/super/settings?tab=countries&id=KE').set('accept', 'application/json').expect(200), market = page.body.selected;
      const requested = await post('/super/settings/countries/KE/market', { version: market.version, sourceDigest: market.sourceDigest, policyVersion: '2026-12', taxPercent: '16', platformFeePercent: '7.5',
        freeStandardShippingThresholdAmount: '2500.50', returnWindowDays: 14, defaultStandardSlaHours: 72, defaultExpressSlaHours: 24, loyaltyPointsPer1000Minor: 1, referralRewardPoints: 100, promoterCommissionPercent: '3',
        active: 'on', card: 'on', mobile: 'on', reason: 'Set the Kenya launch rates.' });
      const review = await owner.client.get('/super/settings?tab=approvals&id=' + requested.body.publicId).set('accept', 'text/html').expect(200);
      assert.match(review.text, /You are the only Super Admin, so you can approve your own request/);
      await post('/super/approvals/' + requested.body.publicId + '/decision', { decision: 'approve', version: requested.body.__v || 0, reason: 'Rates checked and correct.' });
      const saved = await CountrySetting.findOne({ code: 'KE' }).lean();
      assert.deepEqual([saved.taxBps, saved.platformFeeBps, saved.freeStandardShippingThresholdMinor, saved.growth.promoterCommissionBps], [1600, 750, 250050, 300]);
      const audit = await AuditLog.findOne({ action: 'country_admin.approval_applied', targetPublicId: requested.body.publicId }).lean();
      assert.equal(audit.metadata.soleAdministrator, true);
    });

    await t.test('money stays with two people, and a second Super Admin ends self approval', async () => {
      const gift = await ApprovalRequest.create({ publicId: id('apr'), type: 'gift_card_issue', country: 'UG', payload: { valueMinor: 5000 }, reason: 'Gift card for a customer.', requestedByUserId: owner.user._id });
      await post('/super/approvals/' + gift.publicId + '/decision', { decision: 'approve', version: 0, reason: 'Trying to approve alone.' }, 403);
      const flag = () => post('/super/settings/features/requests', { key: 'owner.flag', description: 'Test', rolloutPercentage: 10, countries: '', roles: '', enabled: 'on', reason: 'Turn on for a small group.' });
      const first = await flag();
      await person('super_admin', { managed: true });
      await post('/super/approvals/' + first.body.publicId + '/decision', { decision: 'approve', version: 0, reason: 'Second administrator exists now.' }, 403);
      await post('/super/approvals/' + first.body.publicId + '/decision', { decision: 'reject', version: 0, reason: 'Second administrator exists now.' }, 403);
      assert.equal(await FeatureFlag.countDocuments({ key: 'owner.flag' }), 0);
    });

    await t.test('reports show each market and download as a spreadsheet', async () => {
      const page = await owner.client.get('/super/reports?days=7').set('accept', 'text/html').expect(200);
      assert.match(page.text, /By market/); assert.match(page.text, /Kenya/);
      const csv = await owner.client.get('/super/reports/markets.csv?days=7').expect(200);
      assert.match(csv.text, /^"?Market"?,"?Orders"?/); assert.match(csv.text, /Uganda/);
    });
  } finally {
    for (const agent of transports) agent.destroy();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
