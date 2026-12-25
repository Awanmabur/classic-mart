import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';

process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'true';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

test('the buyer\'s pin and arrival estimate come from real coordinates', async () => {
  const { deliveryPin, arrivalEstimate } = await import('../src/services/delivery-live.js');
  assert.deepEqual(deliveryPin('Near Shell Kira. Map pin: https://maps.google.com/?q=0.3476,32.5825 (±12 m)'), { lat: 0.3476, lng: 32.5825 });
  assert.deepEqual(deliveryPin('Map pin: https://maps.google.com/?q=-1.2921,36.8219'), { lat: -1.2921, lng: 36.8219 });
  assert.equal(deliveryPin('Map pin: https://maps.google.com/?q=95,32'), null);
  assert.equal(deliveryPin('Call me at the gate'), null);
  assert.equal(deliveryPin('Map pin: https://evil.example/?q=0.3,32.5'), null);
  // About 3.3 km apart in Kampala: city speed with a detour allowance.
  const estimate = arrivalEstimate({ lat: 0.3476, lng: 32.5525 }, { lat: 0.3476, lng: 32.5825 });
  assert.equal(estimate.distanceKm, 3.3);
  assert.equal(estimate.etaMinutes, 14);
  assert.equal(arrivalEstimate({ lat: 0.3476, lng: 32.5525, speedKph: 30 }, { lat: 0.3476, lng: 32.5825 }).etaMinutes, 9, 'a moving rider uses their real speed');
  assert.equal(arrivalEstimate({ lat: 0.3476, lng: 32.5824 }, { lat: 0.3476, lng: 32.5825 }).etaMinutes, 2, 'never less than two minutes');
  assert.deepEqual(arrivalEstimate(null, { lat: 0, lng: 0 }), { distanceKm: null, etaMinutes: null });
});

test('live delivery: only the assigned rider shares while carrying the parcel, and only the buyer sees it', { skip: !uri, timeout: 120_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  const suffix = crypto.randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName: `classicmart_delivery_live_test_${suffix}` });
  const storageKeys = [];
  const { putMediaObject, deleteMediaObject } = await import('../src/services/object-storage.js');
  try {
    const { User, CountrySetting, DeliveryProfile, Order, Shipment, RiderLocation, EvidenceDocument } = await import('../src/models/index.js');
    const { shareRiderLocation, stopRiderLocation, orderDeliveryLive, orderDeliveryPhoto } = await import('../src/services/delivery-live.js');
    const { createApp } = await import('../src/app.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const now = new Date();
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' });
    let sequence = 0;
    async function person(name, role, phone) {
      const number = ++sequence, email = `live-${suffix}-${number}@example.com`;
      return User.create({ publicId: `usr_live_${suffix}_${number}`, name, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash: 'unused', role, country: 'UG', currency: 'UGX', locale: 'en-UG', emailVerifiedAt: now, phoneVerifiedAt: now,
        onboardingCompletedAt: now, consents: { terms: true, privacy: true, recordedAt: now } });
    }
    const rider = await person('Musa Kato Okello', 'delivery', '+256772000111'), otherRider = await person('Other Rider', 'delivery', '+256772000222');
    for (const [user, label] of [[rider, 'UBX 123A'], [otherRider, 'UBY 999Z']]) {
      await DeliveryProfile.create({ publicId: `dlp_${suffix}_${user.publicId.slice(-1)}`, userId: user._id, country: 'UG', transport: 'motorcycle', vehicleLabel: label, verificationStatus: 'approved', available: true });
    }
    const orderDoc = { publicId: `ord_live_${suffix}`, sessionKey: 'ses_live_buyer', idempotencyKey: `idem_${suffix}`, userId: null, country: 'UG', paymentState: 'paid', status: 'paid',
      createdAt: now, updatedAt: now, totals: { currency: 'UGX', totalMinor: 1 }, items: [],
      contact: { fullName: 'Amina Buyer', email: `buyer-${suffix}@example.com`, phone: '+256700000001', address: 'Plot 4', city: 'Kampala', country: 'Uganda',
        note: 'Blue gate. Map pin: https://maps.google.com/?q=0.3476,32.5825 (±12 m)' } };
    await Order.collection.insertOne(orderDoc);
    const order = await Order.findOne({ publicId: orderDoc.publicId }).lean();
    const shipment = await Shipment.create({ publicId: `shp_live_${suffix}`, orderId: order._id, orderPublicId: order.publicId, country: 'UG', deliveryUserId: rider._id,
      status: 'assigned', mode: 'standard', cod: { currency: 'UGX' } });

    const riderRequest = (user, body = {}) => ({ user: { _id: user._id, country: 'UG', currency: 'UGX', security: { tokenVersion: user.security?.tokenVersion || 0 } },
      session: {}, params: { publicId: shipment.publicId }, body });
    const buyer = { session: { cartKey: 'ses_live_buyer' } }, stranger = { session: { cartKey: 'ses_someone_else' } };
    const here = { lat: 0.347612345, lng: 32.552511111, accuracy: 18.4, heading: 90, speed: 8.4 };

    // Before collection there is nothing live to share or see.
    await assert.rejects(shareRiderLocation(riderRequest(rider, here)), error => error.code === 'RIDER_LOCATION_STATE');
    assert.equal((await orderDeliveryLive(buyer, order.publicId)).rider, null);

    await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'in_transit' } });
    await assert.rejects(shareRiderLocation(riderRequest(otherRider, here)), error => error.code === 'SHIPMENT_NOT_FOUND', 'another rider cannot report for this parcel');
    await assert.rejects(shareRiderLocation(riderRequest(rider, { lat: 120, lng: 32 })), error => error.name === 'ZodError');
    assert.equal((await shareRiderLocation(riderRequest(rider, here))).sharing, true);
    const stored = await RiderLocation.findOne({ shipmentId: shipment._id }).lean();
    assert.deepEqual([stored.lat, stored.lng, stored.accuracyM, stored.headingDeg, stored.speedKph], [0.34761, 32.55251, 18, 90, 30]);
    assert.ok(stored.expiresAt - stored.recordedAt === 30 * 60_000, 'forgotten 30 minutes after the last update');
    await shareRiderLocation(riderRequest(rider, { ...here, lng: 32.5625 }));
    assert.equal(await RiderLocation.countDocuments({ shipmentId: shipment._id }), 1, 'one row per delivery, replaced');

    const live = await orderDeliveryLive(buyer, order.publicId);
    assert.equal(live.status, 'in_transit');
    assert.deepEqual(live.rider, { name: 'Musa', phone: '+256772000111', transport: 'motorcycle', vehicle: 'UBX 123A' }, 'first name only');
    assert.equal(live.location.lat, 0.34761);
    assert.deepEqual(live.destination, { lat: 0.3476, lng: 32.5825 });
    assert.equal(live.distanceKm, 2.2);
    assert.equal(live.etaMinutes, 6);
    assert.equal(live.refreshSeconds, 20);
    assert.equal(live.photo, null);
    await assert.rejects(orderDeliveryLive(stranger, order.publicId), error => error.code === 'ORDER_TRACKING_VERIFICATION_REQUIRED');

    // Over HTTP a stranger gets nothing; the route is never cached.
    const app = createApp();
    const outsider = await request(app).get(`/api/v1/orders/${order.publicId}/delivery-live`).expect(401);
    assert.doesNotMatch(JSON.stringify(outsider.body), /772000111|0\.3476/);
    assert.match((await request(app).get(`/api/v1/orders/${order.publicId}/delivery-live`)).headers['cache-control'], /no-store/);

    // A stale position is not shown as live.
    await RiderLocation.updateOne({ shipmentId: shipment._id }, { $set: { recordedAt: new Date(Date.now() - 16 * 60_000) } });
    assert.equal((await orderDeliveryLive(buyer, order.publicId)).location, null);
    assert.deepEqual(await stopRiderLocation(riderRequest(rider)), { sharing: false });
    assert.equal(await RiderLocation.countDocuments(), 0);

    // Once delivered: no rider details, no location, and the photo taken at the door.
    await shareRiderLocation(riderRequest(rider, here));
    await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'delivered', deliveredAt: new Date() } });
    await assert.rejects(shareRiderLocation(riderRequest(rider, here)), error => error.code === 'RIDER_LOCATION_STATE');
    assert.equal(await RiderLocation.countDocuments(), 0, 'a late update also clears the old position');
    const noPhoto = await orderDeliveryLive(buyer, order.publicId);
    assert.deepEqual([noPhoto.rider, noPhoto.location, noPhoto.photo, noPhoto.refreshSeconds], [null, null, null, null]);
    await assert.rejects(orderDeliveryPhoto(buyer, order.publicId), error => error.code === 'DELIVERY_PHOTO_NOT_FOUND');

    const image = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#16834d' } }).webp().toBuffer();
    const signatureKey = await putMediaObject(`private/test-delivery-live/${suffix}-signature.webp`, image);
    const photoKey = await putMediaObject(`private/test-delivery-live/${suffix}-photo.webp`, image);
    storageKeys.push(signatureKey, photoKey);
    const evidence = (documentType, storageKey) => EvidenceDocument.create({ publicId: `evd_${suffix}_${documentType}`, ownerUserId: rider._id, country: 'UG', contextType: 'delivery_job',
      contextPublicId: shipment.publicId, documentType, storageKey, mimeType: 'image/webp', size: image.length, sha256: crypto.createHash('sha256').update(image).digest('hex') });
    await evidence('delivery_signature', signatureKey);
    assert.equal((await orderDeliveryLive(buyer, order.publicId)).photo, null, 'a signature stays private');
    await evidence('delivery_photo', photoKey);
    const delivered = await orderDeliveryLive(buyer, order.publicId);
    assert.equal(delivered.photo.href, `/api/v1/orders/${order.publicId}/delivery-photo`);
    assert.deepEqual(await orderDeliveryPhoto(buyer, order.publicId), image);
    await assert.rejects(orderDeliveryPhoto(stranger, order.publicId), error => error.code === 'ORDER_TRACKING_VERIFICATION_REQUIRED');
    await request(app).get(`/api/v1/orders/${order.publicId}/delivery-photo`).expect(401);
  } finally {
    for (const key of storageKeys) await deleteMediaObject(key).catch(() => {});
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
