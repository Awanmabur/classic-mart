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

test('products show the arrival day and delivery cost checkout will charge for the shopper town', { skip: !uri, timeout: 120_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /test|verification/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_delivery_estimate_test_${suffix}` });
  try {
    const { CountrySetting, ShippingZone, PickupPoint, CustomerAddress, User } = await import('../src/models/index.js');
    const { createApp } = await import('../src/app.js');
    const { deliveryEstimate, arrivalDay, localDay } = await import('../src/services/delivery-estimate.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256',
      freeStandardShippingThresholdMinor: 200_000, delivery: { standardEnabled: true, expressEnabled: true, pickupEnabled: true } });
    await ShippingZone.create([
      { publicId: `zone_kla_${suffix}`, country: 'UG', name: 'Kampala', cities: ['Kampala', 'Ntinda'], standardFeeMinor: 5000, expressFeeMinor: 10_000, currency: 'UGX', standardSlaHours: 120, expressSlaHours: 48 },
      { publicId: `zone_ebb_${suffix}`, country: 'UG', name: 'Entebbe road', cities: ['Entebbe', 'Kampala'], standardFeeMinor: 8000, expressFeeMinor: 15_000, currency: 'UGX', standardSlaHours: 72, expressSlaHours: 24 },
      { publicId: `zone_old_${suffix}`, country: 'UG', name: 'Closed zone', cities: ['Gulu'], standardFeeMinor: 1000, currency: 'UGX', active: false },
      { publicId: `zone_usd_${suffix}`, country: 'UG', name: 'Wrong currency', cities: ['Jinja'], standardFeeMinor: 500, currency: 'USD' },
    ]);
    await PickupPoint.create([
      { publicId: `pick_a_${suffix}`, country: 'UG', name: 'Kampala collection A', city: 'Kampala', address: 'Road A' },
      { publicId: `pick_b_${suffix}`, country: 'UG', name: 'Kampala collection B', city: 'kampala', address: 'Road B' },
      { publicId: `pick_c_${suffix}`, country: 'UG', name: 'Closed collection', city: 'Kampala', address: 'Road C', active: false },
    ]);
    const app = createApp(null);
    const now = new Date();

    await t.test('a guest without a town sees every town and the lowest delivery fee', async () => {
      const response = await request(app).get('/api/v1/delivery/estimate').expect(200);
      assert.match(response.headers['cache-control'], /private, no-store/);
      const body = response.body;
      assert.deepEqual(body.cities, ['Entebbe', 'Kampala', 'Ntinda']);
      assert.equal(body.city, '');
      assert.equal(body.known, false);
      assert.equal(body.cheapestStandardFee, 5000);
      assert.equal(body.freeStandardThreshold, 200_000);
      assert.equal(body.currency, 'UGX');
      assert.equal(body.locale, 'en-UG');
      assert.equal(body.today, localDay(now, 'Africa/Kampala'));
    });

    await t.test('a town gets the same zone, fee and promise checkout uses, counted in the country time zone', async () => {
      const body = (await request(app).get('/api/v1/delivery/estimate').query({ city: '  kampala ' }).expect(200)).body;
      assert.equal(body.known, true);
      assert.equal(body.city, 'Kampala');
      // Checkout picks the first matching active zone in the same way.
      const zone = await ShippingZone.findOne({ country: 'UG', active: true, cities: { $elemMatch: { $regex: '^kampala$', $options: 'i' } } }).lean();
      assert.equal(body.standard.fee, zone.standardFeeMinor);
      assert.equal(body.standard.by, arrivalDay(zone.standardSlaHours, 'Africa/Kampala', now));
      assert.equal(body.express.fee, zone.expressFeeMinor);
      assert.equal(body.express.by, arrivalDay(zone.expressSlaHours, 'Africa/Kampala', now));
      assert.equal(body.pickupPoints, 2);
    });

    await t.test('closed zones, other currencies and unknown towns are never promised', async () => {
      for (const city of ['Gulu', 'Jinja', 'Nowhere']) {
        const body = (await request(app).get('/api/v1/delivery/estimate').query({ city }).expect(200)).body;
        assert.equal(body.known, false, city);
        assert.equal(body.standard, null, city);
        assert.equal(body.express, null, city);
      }
      await request(app).get('/api/v1/delivery/estimate').query({ city: 'x'.repeat(121) }).expect(422);
    });

    await t.test('switched-off express delivery and standard delivery are not offered', async () => {
      await CountrySetting.updateOne({ code: 'UG' }, { $set: { 'delivery.expressEnabled': false } });
      let body = (await request(app).get('/api/v1/delivery/estimate').query({ city: 'Entebbe' }).expect(200)).body;
      assert.equal(body.express, null);
      assert.equal(body.standard.fee, 8000);
      await CountrySetting.updateOne({ code: 'UG' }, { $set: { 'delivery.standardEnabled': false, 'delivery.expressEnabled': true } });
      body = (await request(app).get('/api/v1/delivery/estimate').query({ city: 'Entebbe' }).expect(200)).body;
      assert.equal(body.standard, null);
      assert.equal(body.cheapestStandardFee, null);
      assert.equal(body.express.fee, 15_000);
      await CountrySetting.updateOne({ code: 'UG' }, { $set: { 'delivery.standardEnabled': true } });
    });

    await t.test('a signed-in shopper sees their saved town until they choose another', async () => {
      const user = await User.create({ publicId: `usr_delivery_${suffix}`, name: 'Delivery shopper', email: `delivery-${suffix}@example.com`, emailNormalized: `delivery-${suffix}@example.com`,
        phone: '+256700000202', phoneNormalized: '+256700000202', passwordHash: 'not-used', role: 'customer', status: 'active', country: 'UG', currency: 'UGX',
        consents: { terms: true, privacy: true, recordedAt: new Date() } });
      await CustomerAddress.create([
        { publicId: `adr_a_${suffix}`, userId: user._id, fullName: 'Delivery shopper', phone: '+256700000202', address: 'Old road', city: 'Kampala', country: 'UG' },
        { publicId: `adr_b_${suffix}`, userId: user._id, fullName: 'Delivery shopper', phone: '+256700000202', address: 'Home road', city: 'Entebbe', country: 'UG', isDefault: true },
      ]);
      const shopper = { country: { code: 'UG' }, user };
      assert.equal((await deliveryEstimate(shopper)).city, 'Entebbe');
      assert.equal((await deliveryEstimate(shopper, 'Ntinda')).city, 'Ntinda');
      assert.equal((await deliveryEstimate({ country: { code: 'UG' } })).city, '');
    });
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});

test('arrival days are counted in the country time zone', async () => {
  const { arrivalDay, localDay } = await import('../src/services/delivery-estimate.js');
  // 22:30 UTC is already 01:30 the next day in Kampala (UTC+3).
  const late = new Date('2026-12-22T22:30:00Z');
  assert.equal(localDay(late, 'Africa/Kampala'), '2026-12-23');
  assert.equal(localDay(late, 'UTC'), '2026-12-22');
  assert.equal(arrivalDay(24, 'Africa/Kampala', late), '2026-12-24');
  assert.equal(arrivalDay(120, 'Africa/Kampala', late), '2026-12-28');
  assert.equal(arrivalDay(0, 'Africa/Kampala', late), '2026-12-23');
  assert.equal(localDay(late, 'Not/AZone'), '2026-12-22');
});
