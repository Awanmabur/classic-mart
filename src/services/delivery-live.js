import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { decryptPrivateBuffer } from '../core/sensitive.js';
import { DeliveryProfile, EvidenceDocument, Order, RiderLocation, Shipment, User } from '../models/index.js';
import { getOrderForTracking } from './checkout.js';
import { deliveryAccess } from './delivery-workspace-access.js';
import { readMediaObject } from './object-storage.js';

// Live delivery for the buyer: where the rider is while the parcel is with
// them, a one-tap call to the rider, and the photo taken at the door.

const LIVE_STATUSES = Object.freeze(['picked_up', 'in_transit']);
const LOCATION_LIFETIME_MS = 30 * 60_000;
const FRESH_MS = 15 * 60_000;
const CITY_SPEED_KPH = 18;

const locationSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  accuracy: z.coerce.number().min(0).max(100_000).optional(),
  heading: z.coerce.number().min(0).max(360).nullable().optional(),
  speed: z.coerce.number().min(0).max(120).nullable().optional(),
}).passthrough();
const publicIdSchema = z.string().trim().regex(/^[a-z][a-z0-9_-]{4,99}$/);

function haversineKm(from, to) {
  const rad = value => value * Math.PI / 180;
  const dLat = rad(to.lat - from.lat), dLng = rad(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** The pin the buyer dropped at checkout ("Map pin: https://maps.google.com/?q=LAT,LNG"). */
export function deliveryPin(note) {
  const match = String(note || '').match(/Map pin: https:\/\/maps\.google\.com\/\?q=(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/);
  if (!match) return null;
  const lat = Number(match[1]), lng = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** A rough arrival estimate: straight-line distance with a detour allowance. */
export function arrivalEstimate(rider, destination) {
  if (!rider || !destination) return { distanceKm: null, etaMinutes: null };
  const distanceKm = haversineKm(rider, destination);
  const speed = Number(rider.speedKph) >= 8 ? Math.min(Number(rider.speedKph), 45) : CITY_SPEED_KPH;
  return { distanceKm: Math.round(distanceKm * 10) / 10, etaMinutes: Math.max(2, Math.round(distanceKm * 1.3 / speed * 60)) };
}

async function riderShipment(request, access) {
  const shipmentPublicId = publicIdSchema.parse(request.params.publicId);
  const shipment = await Shipment.findOne({ publicId: shipmentPublicId, deliveryUserId: access.actor._id, country: access.market.code }).select('publicId orderId orderPublicId country status kind').lean();
  if (!shipment) throw new AppError('Assigned delivery not found.', 404, 'SHIPMENT_NOT_FOUND');
  return shipment;
}

/** The rider's phone reports where it is, while the parcel is with the rider. */
export async function shareRiderLocation(request) {
  const access = await deliveryAccess(request, { approved: true });
  const shipment = await riderShipment(request, access);
  if (shipment.kind !== 'outbound' || !LIVE_STATUSES.includes(shipment.status)) {
    await RiderLocation.deleteOne({ shipmentId: shipment._id });
    throw new AppError('Live location is shared only while the parcel is with you.', 409, 'RIDER_LOCATION_STATE');
  }
  const input = locationSchema.parse(request.body || {});
  const now = new Date();
  await RiderLocation.updateOne({ shipmentId: shipment._id }, {
    $set: {
      lat: Math.round(input.lat * 1e5) / 1e5, lng: Math.round(input.lng * 1e5) / 1e5, accuracyM: Math.round(input.accuracy ?? 0),
      headingDeg: Number.isFinite(input.heading) ? Math.round(input.heading) : null,
      speedKph: Number.isFinite(input.speed) ? Math.round(input.speed * 3.6) : null,
      recordedAt: now, expiresAt: new Date(now.getTime() + LOCATION_LIFETIME_MS),
    },
    $setOnInsert: { shipmentPublicId: shipment.publicId, orderId: shipment.orderId, orderPublicId: shipment.orderPublicId, deliveryUserId: access.actor._id, country: shipment.country },
  }, { upsert: true });
  return { sharing: true, at: now.toISOString() };
}

export async function stopRiderLocation(request) {
  const access = await deliveryAccess(request);
  const shipment = await riderShipment(request, access);
  await RiderLocation.deleteOne({ shipmentId: shipment._id, deliveryUserId: access.actor._id });
  return { sharing: false };
}

async function deliveryPhotoRow(shipment) {
  if (!shipment?.deliveryUserId || shipment.status !== 'delivered') return null;
  return EvidenceDocument.findOne({ ownerUserId: shipment.deliveryUserId, country: shipment.country, contextType: 'delivery_job',
    contextPublicId: shipment.publicId, documentType: 'delivery_photo', status: 'ready' }).sort({ createdAt: -1 }).select('+storageKey publicId createdAt').lean();
}

async function trackedShipment(request, orderId) {
  const order = await getOrderForTracking(request, orderId);
  const shipment = await Shipment.findOne({ orderPublicId: order.id, kind: 'outbound' }).select('publicId orderId country status deliveryUserId pickedUpAt deliveredAt').lean();
  return { order, shipment };
}

/** What the buyer sees on the tracking page while the order is on its way. */
export async function orderDeliveryLive(request, orderId) {
  const { order, shipment } = await trackedShipment(request, orderId);
  if (!shipment) return { status: null, rider: null, location: null, destination: null, distanceKm: null, etaMinutes: null, photo: null, refreshSeconds: null };
  const live = LIVE_STATUSES.includes(shipment.status);
  let rider = null, location = null, destination = null;
  if (live && shipment.deliveryUserId) {
    const [user, profile, stored, row] = await Promise.all([
      User.findById(shipment.deliveryUserId).select('name phone').lean(),
      DeliveryProfile.findOne({ userId: shipment.deliveryUserId, country: shipment.country }).select('transport vehicleLabel').lean(),
      RiderLocation.findOne({ shipmentId: shipment._id }).lean(),
      Order.findOne({ publicId: order.id }).select('contact.note').lean(),
    ]);
    // Only a first name and a number to call, and only while the rider has the parcel.
    rider = user ? { name: String(user.name || '').trim().split(/\s+/)[0] || 'Your rider', phone: String(user.phone || ''),
      transport: profile?.transport || '', vehicle: profile?.vehicleLabel || '' } : null;
    if (stored && Date.now() - new Date(stored.recordedAt).getTime() <= FRESH_MS) {
      location = { lat: stored.lat, lng: stored.lng, accuracyM: stored.accuracyM, headingDeg: stored.headingDeg, speedKph: stored.speedKph, at: stored.recordedAt };
    }
    destination = deliveryPin(row?.contact?.note);
  }
  const photo = await deliveryPhotoRow(shipment);
  const estimate = arrivalEstimate(location, destination);
  return {
    status: shipment.status, rider, location, destination, ...estimate,
    photo: photo ? { href: `/api/v1/orders/${encodeURIComponent(order.id)}/delivery-photo`, at: photo.createdAt } : null,
    deliveredAt: shipment.deliveredAt || null, refreshSeconds: live ? 20 : null,
  };
}

/** The photo the rider took at the door, for whoever can open the order. */
export async function orderDeliveryPhoto(request, orderId) {
  const { shipment } = await trackedShipment(request, orderId);
  const row = await deliveryPhotoRow(shipment);
  if (!row) throw new AppError('No delivery photo for this order.', 404, 'DELIVERY_PHOTO_NOT_FOUND');
  const stored = await readMediaObject(row.storageKey);
  return row.storageKey.endsWith('.cmv') ? decryptPrivateBuffer(stored.body, row.storageKey) : stored.body;
}
