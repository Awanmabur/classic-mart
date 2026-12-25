import crypto from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { AppError } from '../core/errors.js';
import { hashToken } from '../core/crypto.js';
import { publicId } from '../core/ids.js';
import { decryptSensitive, encryptSensitive } from '../core/sensitive.js';
import { translateSiteText } from '../i18n/site-language.js';
import { Notification, Order, OutboxEvent, User, WebPushKey, WebPushSubscription } from '../models/index.js';
import { customerNotificationEnabled, optionalNotificationRecipient } from './customer-notification-policy.js';
import { addOutboxEvent } from './outbox.js';
import { orderAccessQuery } from './order-access.js';
import { SITE_URL } from './seo.js';

// Phone alerts for shoppers, sent straight to the browser's own push service
// (Web Push: RFC 8030, message encryption RFC 8291, server identity RFC 8292).
// No outside account is needed: the server signs with its own key pair.

const SUBSCRIPTION_LIFETIME_MS = 180 * 24 * 60 * 60_000;
const MAX_ORDERS_PER_DEVICE = 20;
const RECORD_SIZE = 4096;
const MESSAGE_TTL_SECONDS = 2 * 24 * 60 * 60;
const SITE_LANGUAGES = ['en', 'sw', 'lg', 'fr', 'ar'];

// Only the push services browsers really use. The server posts to the
// endpoint a browser hands it, so anything else is refused (no server-side
// request to an address a visitor chose).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/];

export const base64url = {
  encode: value => Buffer.from(value).toString('base64url'),
  decode: value => Buffer.from(String(value || ''), 'base64url'),
};

export function pushEndpointAllowed(endpoint) {
  let url;
  try { url = new URL(String(endpoint || '')); } catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443')
    && String(endpoint).length <= 1000 && PUSH_HOSTS.some(pattern => pattern.test(url.hostname));
}

function validClientKey(p256dh) {
  const key = base64url.decode(p256dh);
  if (key.length !== 65 || key[0] !== 4) return false;
  // Throws for a point that is not on the curve.
  try { crypto.ECDH.convertKey(key, 'prime256v1', undefined, undefined, 'uncompressed'); return true; } catch { return false; }
}

// ---------- Server key pair ----------
let keyTask = null;
function keyPairFromJwk(jwk) {
  const publicRaw = Buffer.concat([Buffer.from([4]), base64url.decode(jwk.x), base64url.decode(jwk.y)]);
  return { publicKey: base64url.encode(publicRaw), privateKey: crypto.createPrivateKey({ key: jwk, format: 'jwk' }) };
}
export function generateVapidKeys() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { publicKey: keyPairFromJwk(jwk).publicKey, privateKey: jwk.d };
}
function keysFromParts(publicKey, privateKey) {
  const raw = base64url.decode(publicKey);
  if (raw.length !== 65 || raw[0] !== 4 || base64url.decode(privateKey).length !== 32) throw new AppError('The phone alert keys are not valid P-256 keys.', 500, 'WEB_PUSH_KEYS_INVALID');
  const jwk = { kty: 'EC', crv: 'P-256', x: base64url.encode(raw.subarray(1, 33)), y: base64url.encode(raw.subarray(33)), d: privateKey };
  return keyPairFromJwk(jwk);
}
export async function vapidKeys() {
  if (env.stage11.webPushPublicKey && env.stage11.webPushPrivateKey) return keysFromParts(env.stage11.webPushPublicKey, env.stage11.webPushPrivateKey);
  if (!keyTask) {
    keyTask = (async () => {
      let row = await WebPushKey.findOne({ name: 'vapid' }).select('+privateKeyEncrypted').lean();
      if (!row) {
        const fresh = generateVapidKeys();
        try {
          await WebPushKey.create({ name: 'vapid', publicKey: fresh.publicKey, privateKeyEncrypted: encryptSensitive(fresh.privateKey) });
        } catch (error) { if (error?.code !== 11000) throw error; }
        // Every instance uses whichever pair was stored first.
        row = await WebPushKey.findOne({ name: 'vapid' }).select('+privateKeyEncrypted').lean();
      }
      return keysFromParts(row.publicKey, decryptSensitive(row.privateKeyEncrypted));
    })();
    keyTask.catch(() => { keyTask = null; });
  }
  return keyTask;
}
export function resetVapidKeyCache() { keyTask = null; }

function vapidSubject() {
  const configured = String(env.stage11.webPushSubject || '').trim();
  if (/^(mailto:|https:\/\/)/.test(configured)) return configured;
  return SITE_URL.startsWith('https://') ? SITE_URL : 'https://classic-mart.com';
}

/** The Authorization header that proves the message comes from this server (RFC 8292). */
export function vapidAuthorization(endpoint, keys, { subject = vapidSubject(), now = Date.now() } = {}) {
  const header = base64url.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = base64url.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: subject }));
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${base64url.encode(signature)}, k=${keys.publicKey}`;
}

/** Encrypts one message for one browser (RFC 8291, aes128gcm). */
export function encryptPushMessage({ p256dh, auth }, plaintext, { salt = crypto.randomBytes(16), serverECDH = null } = {}) {
  const clientKey = base64url.decode(p256dh), authSecret = base64url.decode(auth);
  if (clientKey.length !== 65 || authSecret.length !== 16) throw new AppError('This device subscription is not valid.', 422, 'WEB_PUSH_SUBSCRIPTION_INVALID');
  const ecdh = serverECDH || crypto.createECDH('prime256v1');
  if (!serverECDH) ecdh.generateKeys();
  const serverKey = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(clientKey);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), clientKey, serverKey]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const contentKey = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = Buffer.from(plaintext);
  if (data.length > RECORD_SIZE - 17 - 103) throw new AppError('This alert is too long to send.', 413, 'WEB_PUSH_PAYLOAD_TOO_LARGE');
  const cipher = crypto.createCipheriv('aes-128-gcm', contentKey, nonce);
  // One record: the message, then the 0x02 "last record" delimiter.
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([data, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(serverKey.length, 20);
  return Buffer.concat([header, serverKey, encrypted]);
}

// ---------- Devices ----------
const subscriptionSchema = z.object({
  subscription: z.object({
    endpoint: z.string().trim().url().max(1000),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: z.string().trim().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().trim().regex(/^[A-Za-z0-9_-]{16,32}$/) }).strict(),
  }).strict(),
  orderId: z.string().trim().regex(/^ord_[A-Za-z0-9_-]{4,60}$/).optional(),
  language: z.enum(['en', 'sw', 'lg', 'fr', 'ar']).optional(),
}).strict();
const endpointSchema = z.object({ endpoint: z.string().trim().url().max(1000) }).strict();
const statusSchema = endpointSchema.extend({ orderId: z.string().trim().regex(/^ord_[A-Za-z0-9_-]{4,60}$/).optional() }).strict();
export const endpointKey = endpoint => hashToken(`web-push:${String(endpoint || '').trim()}`);

export async function webPushSettings() {
  const keys = await vapidKeys();
  return { publicKey: keys.publicKey };
}

export async function subscribeWebPush(request, input) {
  const { subscription, orderId, language } = subscriptionSchema.parse(input || {});
  if (!pushEndpointAllowed(subscription.endpoint)) throw new AppError('This browser uses a push service we do not support yet.', 422, 'WEB_PUSH_ENDPOINT_UNSUPPORTED');
  if (!validClientKey(subscription.keys.p256dh) || base64url.decode(subscription.keys.auth).length !== 16) throw new AppError('This device subscription is not valid.', 422, 'WEB_PUSH_SUBSCRIPTION_INVALID');
  let orderPublicId = '';
  if (orderId) {
    // Only an order this visitor may already open can send alerts here.
    const order = await Order.findOne(orderAccessQuery(request, orderId)).select('publicId').lean();
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    orderPublicId = order.publicId;
  }
  const endpointHash = endpointKey(subscription.endpoint);
  const existing = await WebPushSubscription.findOne({ endpointHash }).select('orderPublicIds').lean();
  const orders = [...new Set([...(existing?.orderPublicIds || []), orderPublicId].filter(Boolean))].slice(-MAX_ORDERS_PER_DEVICE);
  const now = new Date();
  const row = await WebPushSubscription.findOneAndUpdate(
    { endpointHash },
    {
      $set: {
        endpointHost: new URL(subscription.endpoint).hostname,
        subscriptionEncrypted: encryptSensitive(JSON.stringify({ endpoint: subscription.endpoint, keys: subscription.keys })),
        // The device follows whoever uses it now; a guest device has no account.
        userId: request.user?._id || null,
        orderPublicIds: orders,
        country: request.country?.code || undefined,
        language: SITE_LANGUAGES.includes(language) ? language : 'en',
        status: 'active', failureCount: 0, lastSeenAt: now,
        expiresAt: new Date(now.getTime() + SUBSCRIPTION_LIFETIME_MS),
      },
      $setOnInsert: { publicId: publicId('wps') },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  return { id: row.publicId, account: Boolean(row.userId), orders: row.orderPublicIds.length, language: row.language };
}

export async function unsubscribeWebPush(input) {
  const { endpoint } = endpointSchema.parse(input || {});
  const result = await WebPushSubscription.updateOne({ endpointHash: endpointKey(endpoint), status: 'active' }, { $set: { status: 'revoked' } });
  return { stopped: result.modifiedCount === 1 };
}

export async function webPushDeviceStatus(request, input) {
  const { endpoint, orderId } = statusSchema.parse(input || {});
  const row = await WebPushSubscription.findOne({ endpointHash: endpointKey(endpoint), status: 'active' }).select('userId orderPublicIds language').lean();
  if (!row) return { active: false };
  return { active: true, account: Boolean(row.userId && request.user?._id && String(row.userId) === String(request.user._id)), orders: row.orderPublicIds.length,
    ...(orderId ? { following: row.orderPublicIds.includes(orderId) } : {}), language: row.language };
}

// ---------- Sending ----------
/**
 * Queues one alert for an account's devices and/or the devices that asked to
 * follow an order. Does nothing when no device asked for alerts.
 */
export async function queueWebPush({ userId = null, orderPublicId = '', subscriptionId = null, category = 'orders', title, body, url = '/', tag = '' }, { session = null } = {}) {
  const targets = [userId ? { userId } : null, orderPublicId ? { orderPublicIds: orderPublicId } : null, subscriptionId ? { _id: subscriptionId } : null].filter(Boolean);
  if (!targets.length) return null;
  const query = WebPushSubscription.exists({ status: 'active', $or: targets });
  if (!await (session ? query.session(session) : query)) return null;
  return addOutboxEvent({
    type: 'web.push', aggregateType: 'web_push', aggregatePublicId: orderPublicId || String(userId || subscriptionId),
    payload: {
      userId: userId ? String(userId) : '', orderPublicId, subscriptionId: subscriptionId ? String(subscriptionId) : '', notificationCategory: category,
      title: String(title || 'Classic Mart').slice(0, 120), body: String(body || '').slice(0, 300),
      url: String(url || '/').startsWith('/') ? String(url).slice(0, 500) : '/', tag: String(tag || '').slice(0, 64),
    },
  }, session);
}

function message(payload, language) {
  return JSON.stringify({
    title: translateSiteText(language, payload.title), body: translateSiteText(language, payload.body),
    deepLink: payload.url || '/', tag: payload.tag || 'classic-mart-update', lang: language,
  });
}

/** Sends one alert to one device. Returns 'sent', 'gone' or throws to retry. */
export async function deliverWebPush(device, payload, { fetchImpl = fetch, keys = null } = {}) {
  const stored = JSON.parse(decryptSensitive(device.subscriptionEncrypted));
  if (!pushEndpointAllowed(stored.endpoint)) return 'gone';
  const signing = keys || await vapidKeys();
  const body = encryptPushMessage(stored.keys, message(payload, device.language || 'en'));
  const response = await fetchImpl(stored.endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), body,
    headers: {
      'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: String(MESSAGE_TTL_SECONDS),
      Urgency: payload.notificationCategory === 'orders' ? 'high' : 'normal', Authorization: vapidAuthorization(stored.endpoint, signing),
      ...(payload.tag && /^[A-Za-z0-9_-]{1,32}$/.test(payload.tag) ? { Topic: payload.tag } : {}),
    },
  });
  if (response.ok) return 'sent';
  // The browser dropped the subscription, or it can never accept this message.
  if ([404, 410].includes(response.status)) return 'gone';
  if ([400, 403, 413].includes(response.status)) return 'rejected';
  throw new Error(`Push service answered ${response.status}.`);
}

async function devicesFor(payload) {
  const found = new Map();
  if (payload.userId && await optionalNotificationRecipient(payload.userId, payload.notificationCategory || 'orders')) {
    for (const row of await WebPushSubscription.find({ userId: payload.userId, status: 'active' }).select('+subscriptionEncrypted').lean()) found.set(String(row._id), row);
  }
  if (payload.orderPublicId) {
    // A device that follows an order but now belongs to another account still gets that order's own updates.
    for (const row of await WebPushSubscription.find({ orderPublicIds: payload.orderPublicId, status: 'active' }).select('+subscriptionEncrypted').lean()) found.set(String(row._id), row);
  }
  if (payload.subscriptionId && /^[a-f0-9]{24}$/.test(payload.subscriptionId)) {
    // One device that asked to follow something without an account (a guest price alert).
    const row = await WebPushSubscription.findOne({ _id: payload.subscriptionId, status: 'active' }).select('+subscriptionEncrypted').lean();
    if (row) found.set(String(row._id), row);
  }
  return [...found.values()];
}

export async function processWebPushOutbox({ limit = 50, workerId = `web-push:${process.pid}`, leaseMs = 60_000, fetchImpl = fetch } = {}) {
  let checked = 0, processed = 0, failed = 0, sent = 0;
  for (let index = 0; index < Math.min(Math.max(Number(limit) || 50, 1), 100); index += 1) {
    const now = new Date();
    const event = await OutboxEvent.findOneAndUpdate(
      { type: 'web.push', availableAt: { $lte: now }, $or: [{ status: { $in: ['pending', 'failed'] } }, { status: 'processing', lockedUntil: { $lte: now } }] },
      { $set: { status: 'processing', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (!event) break;
    checked += 1;
    try {
      const payload = event.payload || {};
      const done = new Set(Array.isArray(payload.delivered) ? payload.delivered : []);
      let retry = null;
      for (const device of await devicesFor(payload)) {
        if (done.has(device.publicId)) continue;
        try {
          const outcome = await deliverWebPush(device, payload, { fetchImpl });
          if (outcome === 'sent') {
            sent += 1;
            done.add(device.publicId);
            await WebPushSubscription.updateOne({ _id: device._id }, { $set: { failureCount: 0, lastSentAt: new Date() } });
          } else if (outcome === 'gone') {
            await WebPushSubscription.updateOne({ _id: device._id }, { $set: { status: 'invalid' } });
          } else {
            const failures = Number(device.failureCount || 0) + 1;
            await WebPushSubscription.updateOne({ _id: device._id }, { $set: { failureCount: failures, ...(failures >= 5 ? { status: 'invalid' } : {}) } });
          }
        } catch (error) { retry = error; }
      }
      // Devices that already got the alert are not sent it twice on a retry.
      event.payload = { ...payload, delivered: [...done].slice(-50) };
      event.markModified('payload');
      if (retry) throw retry;
      event.status = 'processed'; event.processedAt = new Date(); event.lastError = '';
      processed += 1;
    } catch (error) {
      event.status = event.attempts >= 6 ? 'dead' : 'failed';
      event.lastError = String(error.message || error).slice(0, 1000);
      event.availableAt = new Date(Date.now() + Math.min(30, 2 ** Math.min(5, event.attempts)) * 60_000);
      failed += 1;
    }
    event.lockedBy = ''; event.lockedUntil = null;
    await event.save();
  }
  return { checked, processed, failed, sent };
}

// ---------- Order progress ----------
const ORDER_COPY = Object.freeze({
  ready: ['Your order is packed', 'The seller has packed your order. A rider will collect it soon.'],
  picked_up: ['Your order is with the rider', 'The rider has collected your parcel and will bring it to you.'],
  in_transit: ['Your order is on the way', 'Your parcel is on its way. Keep your phone near you for the rider.'],
  delivered: ['Your order was delivered', 'Enjoy your purchase. Open your order to rate it or get help.'],
  failed: ['We could not deliver your order', 'The rider could not complete the delivery. We will contact you to try again.'],
  rescheduled: ['Your delivery has a new time', 'Your delivery was moved. Open your order to see when it comes.'],
});
export const ORDER_ALERT_STAGES = Object.freeze(Object.keys(ORDER_COPY));

/**
 * Tells the shopper how their order is moving: an in-app notice for an
 * account (unless one was just written by the caller) and a phone alert for
 * any device that follows the order or the account.
 */
export async function alertOrderProgress(orderId, stage, { session = null, notify = true } = {}) {
  const copy = ORDER_COPY[stage];
  if (!copy) return null;
  const query = Order.findById(orderId).select('publicId userId country');
  const order = await (session ? query.session(session) : query).lean();
  if (!order) return null;
  const href = `/track-order?order=${encodeURIComponent(order.publicId)}`;
  let userId = null;
  if (order.userId) {
    const userQuery = User.findOne({ _id: order.userId, status: 'active' }).select('preferences.notifications');
    const user = await (session ? userQuery.session(session) : userQuery).lean();
    if (user) {
      if (notify) {
        await Notification.create([{ publicId: publicId('ntf'), userId: user._id, country: order.country, type: 'order.delivery',
          title: copy[0], body: copy[1], href, importance: stage === 'failed' ? 'high' : 'normal' }], session ? { session } : undefined);
      }
      if (customerNotificationEnabled(user, 'orders')) userId = user._id;
    }
  }
  return queueWebPush({ userId, orderPublicId: order.publicId, category: 'orders', title: copy[0], body: copy[1], url: href, tag: `order-${order.publicId}`.slice(0, 32) }, { session });
}

