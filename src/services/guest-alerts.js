import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { hashToken, randomToken } from '../core/crypto.js';
import { decryptSensitive, encryptSensitive } from '../core/sensitive.js';
import { GuestProductAlert, Product, ProductVariant, StockItem, WebPushSubscription } from '../models/index.js';
import { endpointKey, queueWebPush } from './web-push.js';
import { addOutboxEvent } from './outbox.js';
import { SITE_URL } from './seo.js';

// Price-drop and back-in-stock alerts for shoppers who never made an account.
// One email per alert at most, a stop link in every email, and the address is
// kept encrypted and forgotten 90 days later.
const ALERT_LIFETIME_MS = 90 * 24 * 60 * 60_000;
const MAX_ACTIVE_PER_EMAIL = 20;

export const guestAlertSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  type: z.enum(['price_drop', 'restock']),
  // The phone-alert subscription of this browser, when it turned alerts on.
  device: z.string().trim().url().max(1000).optional(),
}).strict();

const emailKey = email => hashToken(`guest-alert:${email}`);

async function productState(productId) {
  const variants = await ProductVariant.find({ productId, active: true }).select('_id priceMinor currency').lean();
  if (!variants.length) return { priceMinor: null, currency: '', available: 0 };
  const cheapest = variants.reduce((best, row) => (best && best.priceMinor <= row.priceMinor ? best : row), null);
  const stock = await StockItem.aggregate([
    { $match: { variantId: { $in: variants.map(variant => variant._id) } } },
    { $group: { _id: null, onHand: { $sum: '$onHand' }, reserved: { $sum: '$reserved' }, damaged: { $sum: '$damaged' }, quarantined: { $sum: '$quarantined' } } },
    { $project: { available: { $max: [0, { $subtract: ['$onHand', { $add: ['$reserved', '$damaged', '$quarantined'] }] }] } } },
  ]);
  return { priceMinor: Number(cheapest.priceMinor), currency: cheapest.currency || '', available: stock[0]?.available || 0 };
}

export async function createGuestAlert(request, product, input) {
  const { email, type, device } = guestAlertSchema.parse(input || {});
  const phone = device ? await WebPushSubscription.findOne({ endpointHash: endpointKey(device), status: 'active' }).select('_id').lean() : null;
  const emailHash = emailKey(email);
  const state = await productState(product._id);
  if (type === 'restock' && state.available > 0) throw new AppError('This product is already in stock.', 409, 'PRODUCT_ALREADY_IN_STOCK');
  const active = await GuestProductAlert.countDocuments({ emailHash, status: 'active' });
  if (active >= MAX_ACTIVE_PER_EMAIL) throw new AppError('This email already follows many products. Stop an older alert first.', 429, 'GUEST_ALERT_LIMIT');
  const stopToken = randomToken(24);
  const row = await GuestProductAlert.findOneAndUpdate(
    { emailHash, productId: product._id, type },
    {
      $set: { status: 'active', country: request.country.code, productPublicId: product.publicId, emailCiphertext: encryptSensitive(email),
        stopTokenHash: hashToken(`guest-alert-stop:${stopToken}`), lastKnownPriceMinor: Number.isFinite(state.priceMinor) ? state.priceMinor : undefined,
        ...(phone ? { pushSubscriptionId: phone._id } : {}),
        expiresAt: new Date(Date.now() + ALERT_LIFETIME_MS) },
      $setOnInsert: { publicId: publicId('gal') },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  return { id: row.publicId, productId: row.productPublicId, type: row.type, status: row.status, phone: Boolean(row.pushSubscriptionId) };
}

export async function stopGuestAlert(token) {
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(String(token || ''))) return false;
  const result = await GuestProductAlert.updateOne({ stopTokenHash: hashToken(`guest-alert-stop:${token}`), status: 'active' }, { $set: { status: 'cancelled' } });
  return result.matchedCount === 1;
}

function money(minor, currency) {
  const zero = ['UGX', 'RWF', 'BIF', 'KMF', 'DJF', 'GNF', 'XAF', 'XOF'].includes(currency);
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'UGX', maximumFractionDigits: zero ? 0 : 2 }).format(zero ? minor : minor / 100); }
  catch { return `${currency} ${minor}`; }
}

// Runs with the maintenance cycle. A new stop token is minted for the email so
// the link inside it works even though only token hashes are stored.
export async function evaluateGuestProductAlerts({ limit = 250 } = {}) {
  const alerts = await GuestProductAlert.find({ status: 'active', expiresAt: mongoose.trusted({ $gt: new Date() }) }).sort({ updatedAt: 1 }).limit(limit).lean();
  const states = new Map();
  let triggered = 0;
  for (const alert of alerts) {
    const key = String(alert.productId);
    if (!states.has(key)) states.set(key, await productState(alert.productId));
    const state = states.get(key);
    const previous = alert.lastKnownPriceMinor;
    const priceDrop = alert.type === 'price_drop' && state.priceMinor != null && previous != null && state.priceMinor < previous;
    const restocked = alert.type === 'restock' && state.available > 0;
    if (!priceDrop && !restocked) {
      // Touching the row moves it to the back of the queue for the next cycle.
      const changed = state.priceMinor != null && state.priceMinor !== previous;
      await GuestProductAlert.updateOne({ _id: alert._id, status: 'active' }, changed ? { $set: { lastKnownPriceMinor: state.priceMinor } } : { $currentDate: { updatedAt: true } });
      continue;
    }
    const product = await Product.findOne({ _id: alert.productId, status: 'published' }).select('title publicId').lean();
    if (!product) { await GuestProductAlert.updateOne({ _id: alert._id }, { $set: { status: 'cancelled' } }); continue; }
    const stopToken = randomToken(24);
    const productUrl = `${SITE_URL}/products/${encodeURIComponent(product.publicId)}?country=${encodeURIComponent(alert.country)}`;
    const stopUrl = `${SITE_URL}/alerts/stop/${stopToken}`;
    const body = priceDrop
      ? `Good news: ${product.title} is now ${money(state.priceMinor, state.currency)} on Classic Mart (it was ${money(previous, state.currency)}).\n\nBuy it here, no account needed: ${productUrl}\n\nStop this alert: ${stopUrl}`
      : `Good news: ${product.title} is back in stock on Classic Mart.\n\nBuy it here before it sells out, no account needed: ${productUrl}\n\nStop this alert: ${stopUrl}`;
    const session = await mongoose.startSession();
    let sent = 0;
    try {
      await session.withTransaction(async () => {
        sent = 0;
        const updated = await GuestProductAlert.updateOne({ _id: alert._id, status: 'active', __v: alert.__v || 0 },
          { $set: { status: 'triggered', triggeredAt: new Date(), lastKnownPriceMinor: state.priceMinor ?? previous, stopTokenHash: hashToken(`guest-alert-stop:${stopToken}`) }, $inc: { __v: 1 } }, { session });
        if (updated.modifiedCount !== 1) return;
        await addOutboxEvent({ type: 'guest.product_alert', aggregateType: 'guest_product_alert', aggregatePublicId: alert.publicId,
          payload: { email: decryptSensitive(alert.emailCiphertext), subject: priceDrop ? `Price drop: ${product.title}`.slice(0, 180) : `Back in stock: ${product.title}`.slice(0, 180), body } }, session);
        if (alert.pushSubscriptionId) {
          await queueWebPush({ subscriptionId: alert.pushSubscriptionId, category: 'wishlist',
            title: priceDrop ? `Price drop: ${product.title}` : `Back in stock: ${product.title}`,
            body: priceDrop ? `Now ${money(state.priceMinor, state.currency)}. Tap to buy, no account needed.` : 'Tap to buy it before it sells out, no account needed.',
            url: `/products/${encodeURIComponent(product.publicId)}?country=${encodeURIComponent(alert.country)}`, tag: `alert-${alert.publicId}`.slice(0, 32) }, { session });
        }
        sent = 1;
      });
    } finally { await session.endSession(); }
    triggered += sent;
  }
  return { checked: alerts.length, triggered };
}
