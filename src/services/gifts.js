import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { hashToken, randomToken } from '../core/crypto.js';
import { publicId } from '../core/ids.js';
import { canonicalPhone } from '../core/phone.js';
import { decryptSensitive, encryptSensitive } from '../core/sensitive.js';
import { GiftOrder, Notification, Order, ProductMedia } from '../models/index.js';
import { publicProductImageUrl } from './product-media-url.js';
import { queueWebPush } from './web-push.js';

// Send a gift: the giver pays at checkout and gives the receiver's name, phone
// and town (which sets the delivery fee). The receiver opens a private link,
// chooses the address, the best day and time, and never sees a price. Until
// they do, the order's address says the receiver will confirm it.

export const GIFT_ADDRESS_PENDING = 'The receiver will confirm the address';
// Paid before it leaves: a gift never asks the receiver for money.
export const GIFT_PAYMENT_METHODS = ['card', 'mobile', 'wallet'];
const WINDOWS = { morning: 'Morning (8 am to 12 noon)', afternoon: 'Afternoon (12 noon to 4 pm)', evening: 'Evening (4 pm to 8 pm)', any: 'Any time of day' };
// The receiver can change their answers until the parcel leaves the seller.
const EDITABLE_FULFILMENT = new Set(['unfulfilled', 'processing', 'partially_ready', 'ready']);
const PAID_STATES = new Set(['paid', 'authorized', 'partially_refunded']);

export const giftInputSchema = z.object({
  from: z.string().trim().min(1, 'Add your name so they know who it is from.').max(60),
  message: z.string().trim().max(200).default(''),
}).strict();

const tokenKey = token => hashToken(`gift:${String(token || '')}`);
const giftLink = token => `/gift/${encodeURIComponent(token)}`;

/** Checks a gift at checkout, before any stock is held. */
export function assertGiftCheckout(input) {
  if (!input.gift) return null;
  const gift = giftInputSchema.parse(input.gift);
  if (!GIFT_PAYMENT_METHODS.includes(input.paymentMethod)) throw new AppError('A gift is paid before it is sent. Choose card, mobile money or Classic Wallet.', 409, 'GIFT_PAYMENT_REQUIRED');
  if (input.deliveryMethod === 'pickup') throw new AppError('A gift is delivered to the receiver. Choose standard or express delivery.', 409, 'GIFT_DELIVERY_REQUIRED');
  if (input.addressPublicId) throw new AppError('The receiver confirms the address for a gift. Enter their details instead of a saved address.', 409, 'GIFT_ADDRESS_INVALID');
  return gift;
}

/** Inside the order transaction: records the gift and its private link. */
export async function createGiftForOrder(order, gift, session) {
  const token = randomToken(18);
  await GiftOrder.create([{ publicId: publicId('gft'), orderId: order._id, orderPublicId: order.publicId, tokenHash: tokenKey(token), tokenEncrypted: encryptSensitive(token),
    from: gift.from, message: gift.message || '', receiverName: order.contact.fullName, city: order.contact.city }], { session });
  order.timeline.push({ type: 'gift', message: `Sent as a gift to ${order.contact.fullName}. They choose where and when.`.slice(0, 240), at: new Date() });
}

function firstName(value) { return String(value || '').trim().split(/\s+/)[0] || 'them'; }
function chosenWhen(gift) {
  if (!gift.day) return '';
  const day = new Date(`${gift.day}T12:00:00Z`);
  const label = Number.isFinite(day.getTime()) ? day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : gift.day;
  return `${label}, ${(WINDOWS[gift.window] || WINDOWS.any).toLowerCase()}`;
}

/** For the giver's order page: the link to send and whether the receiver answered. */
export async function giftForOrder(orderPublicId) {
  const gift = await GiftOrder.findOne({ orderPublicId: String(orderPublicId || '') }).select('+tokenEncrypted').lean();
  if (!gift) return null;
  let link = '';
  try { link = giftLink(decryptSensitive(gift.tokenEncrypted)); } catch { link = ''; }
  return { link, receiverName: gift.receiverName, firstName: firstName(gift.receiverName), from: gift.from, status: gift.status,
    when: chosenWhen(gift), confirmedAt: gift.confirmedAt || null };
}

function deliveryStage(order) {
  if (order.cancellationState === 'cancelled' || ['cancelled', 'expired', 'refunded'].includes(order.status)) return 'cancelled';
  if (!PAID_STATES.has(order.paymentState)) return 'unpaid';
  if (order.fulfillmentState === 'delivered') return 'delivered';
  if (['shipped', 'partially_shipped', 'partially_delivered'].includes(order.fulfillmentState)) return 'on_the_way';
  return 'preparing';
}

async function findGift(token, { session = null } = {}) {
  const value = String(token || '');
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(value)) return null;
  const query = GiftOrder.findOne({ tokenHash: tokenKey(value) });
  return session ? query.session(session) : query;
}

/** The receiver's page: who it is from, what is coming (no prices), and their choices. */
export async function giftPage(token) {
  const gift = await (await findGift(token))?.toObject?.();
  if (!gift) throw new AppError('This gift link does not work. Ask the person who sent it for a new one.', 404, 'GIFT_NOT_FOUND');
  const order = await Order.findById(gift.orderId).select('status paymentState fulfillmentState cancellationState items.productId items.title items.variantTitle items.quantity country').lean();
  if (!order) throw new AppError('This gift link does not work. Ask the person who sent it for a new one.', 404, 'GIFT_NOT_FOUND');
  const productIds = [...new Set(order.items.map(item => String(item.productId)))];
  const media = await ProductMedia.find({ productId: { $in: productIds }, status: 'approved' }).sort({ position: 1, createdAt: 1 }).lean();
  const imageFor = productId => publicProductImageUrl(media.find(row => String(row.productId) === String(productId)), false);
  const stage = deliveryStage(order);
  return {
    from: gift.from, message: gift.message, receiverName: gift.receiverName, firstName: firstName(gift.receiverName), city: gift.city,
    items: order.items.map(item => ({ title: item.title, variant: item.variantTitle === 'Default' ? '' : item.variantTitle, quantity: item.quantity, image: imageFor(item.productId) })),
    stage, status: gift.status, editable: stage === 'preparing' && EDITABLE_FULFILMENT.has(order.fulfillmentState),
    when: chosenWhen(gift),
    form: { address: gift.address, landmark: gift.landmark, day: gift.day, window: gift.window, otherPhone: gift.otherPhone, riderNote: gift.riderNote,
      optionRequest: gift.optionRequest, pinned: Boolean(gift.pin) },
    country: order.country,
  };
}

const today = () => new Date().toISOString().slice(0, 10);
const confirmSchema = z.object({
  address: z.string().trim().max(240).default(''),
  landmark: z.string().trim().max(120).default(''),
  day: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the best day.'),
  window: z.enum(['morning', 'afternoon', 'evening', 'any']),
  otherPhone: z.string().trim().max(32).default(''),
  riderNote: z.string().trim().max(200).default(''),
  optionRequest: z.string().trim().max(160).default(''),
  pin: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().int().min(1).max(100_000) }).nullable().optional(),
}).strict();

function riderNote(gift) {
  const parts = [`Gift for ${gift.receiverName}. Do not show prices`, `Best time: ${chosenWhen(gift)}`];
  if (gift.landmark) parts.push(`Landmark: ${gift.landmark}`);
  if (gift.pin) parts.push(`Map pin: https://maps.google.com/?q=${gift.pin.lat},${gift.pin.lng} (±${gift.pin.accuracy} m)`);
  if (gift.otherPhone) parts.push(`Also call: ${gift.otherPhone}`);
  if (gift.riderNote) parts.push(gift.riderNote);
  if (gift.optionRequest) parts.push(`Receiver asks, if possible: ${gift.optionRequest}`);
  return parts.join(' · ').slice(0, 500);
}

/** Saves where and when, and passes it to the seller and rider through the order. */
export async function confirmGift(token, raw, { country } = {}) {
  const input = confirmSchema.parse(raw || {});
  if (!input.address && input.landmark.length < 2) throw new AppError('Add the address or the nearest landmark.', 422, 'GIFT_ADDRESS_REQUIRED');
  const latest = new Date(Date.now() + 60 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  if (input.day < today() || input.day > latest) throw new AppError('Choose a day from today within the next two months.', 422, 'GIFT_DAY_INVALID');
  let otherPhone = '';
  if (input.otherPhone) otherPhone = canonicalPhone(input.otherPhone, input.otherPhone.startsWith('+') ? undefined : country);
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const gift = await findGift(token, { session });
      if (!gift) throw new AppError('This gift link does not work. Ask the person who sent it for a new one.', 404, 'GIFT_NOT_FOUND');
      const order = await Order.findById(gift.orderId).session(session);
      if (!order) throw new AppError('This gift link does not work. Ask the person who sent it for a new one.', 404, 'GIFT_NOT_FOUND');
      const stage = deliveryStage(order);
      if (stage === 'unpaid') throw new AppError('This gift is not paid for yet. Try again a little later.', 409, 'GIFT_NOT_READY');
      if (stage !== 'preparing' || !EDITABLE_FULFILMENT.has(order.fulfillmentState)) throw new AppError('This gift has already left the seller, so the details can no longer change. Call the rider if needed.', 409, 'GIFT_LOCKED');
      const first = gift.status === 'waiting';
      Object.assign(gift, { address: input.address, landmark: input.landmark, day: input.day, window: input.window, otherPhone, riderNote: input.riderNote,
        optionRequest: input.optionRequest, pin: input.pin || null, status: 'confirmed', confirmedAt: gift.confirmedAt || new Date() });
      await gift.save({ session });
      // Sellers and riders already read the order's address and note.
      order.contact.address = (input.address || `Near ${input.landmark}`).slice(0, 240);
      order.contact.note = riderNote(gift);
      order.timeline.push({ type: 'gift_confirmed', message: first ? `${firstName(gift.receiverName)} chose where and when to receive the gift.` : `${firstName(gift.receiverName)} changed the gift delivery details.`, at: new Date() });
      await order.save({ session });
      const title = first ? `${firstName(gift.receiverName)} chose a delivery time` : `${firstName(gift.receiverName)} changed the delivery details`;
      const body = `Your gift will be delivered ${chosenWhen(gift)}.`;
      const href = `/track-order?order=${encodeURIComponent(order.publicId)}`;
      if (order.userId) await Notification.create([{ publicId: publicId('ntf'), userId: order.userId, country: order.country, type: 'gift.confirmed', title, body, href, importance: 'normal' }], { session });
      await queueWebPush({ userId: order.userId || null, orderPublicId: order.publicId, category: 'orders', title, body, url: href, tag: `gift-${order.publicId}`.slice(0, 32) }, { session });
      result = { status: gift.status, when: chosenWhen(gift) };
    });
    return result;
  } finally { await session.endSession(); }
}

/** Maintenance: a day after a paid gift, if the receiver has not chosen yet, nudge the giver once. */
export async function remindGifts({ now = new Date(), limit = 100 } = {}) {
  const waiting = await GiftOrder.find({ status: 'waiting', remindedAt: null, createdAt: { $lte: new Date(now.getTime() - 24 * 60 * 60_000) } }).sort({ createdAt: 1 }).limit(limit).lean();
  let reminded = 0;
  for (const gift of waiting) {
    const order = await Order.findById(gift.orderId).select('publicId userId country paymentState fulfillmentState cancellationState status').lean();
    // Only once, and only while the receiver can still answer.
    const claimed = await GiftOrder.updateOne({ _id: gift._id, remindedAt: null }, { $set: { remindedAt: now } });
    if (!claimed.modifiedCount || !order || deliveryStage(order) !== 'preparing') continue;
    const title = `${firstName(gift.receiverName)} has not chosen a delivery time yet`;
    const body = 'Send them the gift link again so the seller knows where and when to deliver.';
    const href = `/track-order?order=${encodeURIComponent(order.publicId)}`;
    if (order.userId) await Notification.create({ publicId: publicId('ntf'), userId: order.userId, country: order.country, type: 'gift.reminder', title, body, href, importance: 'normal' });
    await queueWebPush({ userId: order.userId || null, orderPublicId: order.publicId, category: 'orders', title, body, url: href, tag: `gift-${order.publicId}`.slice(0, 32) });
    reminded += 1;
  }
  return { reminded };
}
