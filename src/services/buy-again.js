import mongoose from 'mongoose';
import { Notification, Order, Product, ProductVariant, RepeatReminder, REPEAT_REMINDER_INTERVALS, User } from '../models/index.js';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { addCartItem, cartView, getOrCreateCart } from './checkout.js';
import { publishedProductsByPublicIds } from './storefront.js';
import { queuePushNotification } from './stage11.js';
import { customerNotificationEnabled, optionalNotificationRecipient } from './customer-notification-policy.js';
import { addOutboxEvent } from './outbox.js';
import { absoluteUrl } from './seo.js';

// Orders whose items the shopper actually paid for and can sensibly buy again.
const BOUGHT_STATES = ['paid', 'credit_due', 'partially_refunded'];
const DAY_MS = 86_400_000;
const MAX_REMINDERS = 50;

export const INTERVAL_LABELS = Object.freeze({ 7: 'week', 14: '2 weeks', 30: 'month', 60: '2 months' });

export function intervalLabel(days) {
  return INTERVAL_LABELS[days] || `${days} days`;
}

/** The reminder interval closest to how often someone really buys an item. */
export function suggestedInterval(dates) {
  const times = [...new Set((dates || []).map(value => new Date(value).getTime()).filter(Number.isFinite))].sort((a, b) => a - b);
  if (times.length < 2) return null;
  const gaps = times.slice(1).map((time, index) => (time - times[index]) / DAY_MS).filter(gap => gap >= 1);
  if (!gaps.length) return null;
  const average = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  if (average < 4 || average > 80) return null;
  return REPEAT_REMINDER_INTERVALS.reduce((best, days) => (Math.abs(days - average) < Math.abs(best - average) ? days : best));
}

/** When a new or changed reminder should first fire. */
export function firstDueAt(lastBoughtAt, intervalDays, now = new Date()) {
  const fromPurchase = lastBoughtAt ? new Date(lastBoughtAt).getTime() + intervalDays * DAY_MS : 0;
  return new Date(Math.max(fromPurchase, now.getTime() + DAY_MS));
}

function boughtScope(request) {
  return { userId: request.user._id, country: request.country.code, paymentState: { $in: BOUGHT_STATES } };
}

/** Everything the shopper has bought here before, newest first, one row per option. */
export async function buyAgainItems(request, { limit = 12 } = {}) {
  const rows = await Order.aggregate([
    { $match: boughtScope(request) },
    { $sort: { createdAt: -1 } },
    { $limit: 200 },
    { $unwind: '$items' },
    { $group: {
      _id: '$items.variantPublicId',
      productPublicId: { $first: '$items.productPublicId' },
      title: { $first: '$items.title' },
      variantTitle: { $first: '$items.variantTitle' },
      quantity: { $first: '$items.quantity' },
      lastBoughtAt: { $max: '$createdAt' },
      dates: { $push: '$createdAt' },
      orders: { $addToSet: '$_id' },
    } },
    // Newest first; among things bought together, the ones bought most often lead.
    { $addFields: { timesBought: { $size: '$orders' } } },
    { $sort: { lastBoughtAt: -1, timesBought: -1, _id: 1 } },
    { $limit: 60 },
  ]);
  if (!rows.length) return [];
  const [products, reminders] = await Promise.all([
    publishedProductsByPublicIds(rows.map(row => row.productPublicId), request.country),
    RepeatReminder.find({ userId: request.user._id, country: request.country.code }).lean(),
  ]);
  const productById = new Map(products.map(product => [product.id, product]));
  const reminderByVariant = new Map(reminders.map(reminder => [reminder.variantPublicId, reminder]));
  const picked = [];
  for (const row of rows) {
    const product = productById.get(row.productPublicId);
    if (!product) continue;
    // An option that is no longer sold falls back to the product's main option.
    const variant = (product.variants || []).find(entry => entry.id === row._id) || (product.variants || []).find(entry => entry.id === product.variantId);
    if (!variant) continue;
    picked.push({ row, product, variant });
    if (picked.length >= limit) break;
  }
  const prices = new Map((await ProductVariant.find({ publicId: { $in: picked.map(entry => entry.variant.id) }, active: true })
    .select('publicId priceMinor currency').lean()).map(entry => [entry.publicId, entry]));
  const items = [];
  for (const { row, product, variant } of picked) {
    const reminder = reminderByVariant.get(row._id);
    const price = prices.get(variant.id);
    items.push({
      productPublicId: row.productPublicId,
      variantPublicId: variant.id,
      boughtVariantPublicId: row._id,
      priceMinor: price?.priceMinor ?? null,
      currency: price?.currency || product.currency,
      available: Math.max(0, Number(variant.stock) || 0),
      title: row.title,
      variantTitle: row.variantTitle,
      quantity: Math.max(1, Math.min(99, Number(row.quantity) || 1)),
      timesBought: row.orders.length,
      lastBoughtAt: row.lastBoughtAt,
      suggestedIntervalDays: suggestedInterval(row.dates),
      reminder: reminder ? { publicId: reminder.publicId, intervalDays: reminder.intervalDays, status: reminder.status, nextDueAt: reminder.nextDueAt } : null,
      product,
    });
  }
  return items;
}

async function addLines(request, lines) {
  const added = [], skipped = [];
  for (const line of lines) {
    const quantity = Math.max(1, Math.min(99, Number(line.quantity) || 1));
    try {
      await addCartItem(request, { productId: line.productPublicId, variantId: line.variantPublicId, quantity });
      added.push({ title: line.title, quantity });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // Fewer left than last time: still add one so the shopper can adjust it.
      if (error.code === 'INSUFFICIENT_STOCK' && quantity > 1) {
        try {
          await addCartItem(request, { productId: line.productPublicId, variantId: line.variantPublicId, quantity: 1 });
          added.push({ title: line.title, quantity: 1 });
          continue;
        } catch (retry) { if (!(retry instanceof AppError)) throw retry; }
      }
      skipped.push({ title: line.title, reason: error.code === 'PRODUCT_UNAVAILABLE' || error.code === 'VARIANT_UNAVAILABLE' ? 'No longer sold' : error.code === 'OUT_OF_STOCK' ? 'Out of stock' : error.message });
    }
  }
  const cart = await cartView(await getOrCreateCart(request));
  return { added, skipped, cart };
}

/** Put every item of one of the shopper's own past orders back in the cart. */
export async function reorderOrder(request, orderPublicId) {
  const id = String(orderPublicId || '');
  if (!id || id.length > 100) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
  const order = await Order.findOne({ publicId: id, userId: request.user._id }).select('publicId country items').lean();
  if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
  if (order.country !== request.country.code) throw new AppError('This order was placed in another country. Switch to that country to buy it again.', 409, 'BUY_AGAIN_COUNTRY');
  return { orderPublicId: order.publicId, ...await addLines(request, order.items) };
}

/** "Buy my last order again": the newest paid order in this country. */
export async function reorderLastOrder(request) {
  const order = await Order.findOne(boughtScope(request)).sort({ createdAt: -1 }).select('publicId').lean();
  if (!order) throw new AppError('You have no past orders to buy again yet.', 404, 'BUY_AGAIN_NONE');
  return reorderOrder(request, order.publicId);
}

/** Turn a buy-again reminder on, change how often it comes, or switch it off (0). */
export async function setRepeatReminder(request, { variantPublicId, intervalDays }) {
  const variant = String(variantPublicId || '');
  const days = Number(intervalDays);
  if (!variant || variant.length > 100) throw new AppError('Choose an item you bought before.', 422, 'REMINDER_ITEM_INVALID');
  if (days !== 0 && !REPEAT_REMINDER_INTERVALS.includes(days)) throw new AppError('Choose every week, 2 weeks, month or 2 months.', 422, 'REMINDER_INTERVAL_INVALID');
  if (days === 0) {
    await RepeatReminder.deleteOne({ userId: request.user._id, variantPublicId: variant });
    return null;
  }
  const order = await Order.findOne({ ...boughtScope(request), 'items.variantPublicId': variant }).sort({ createdAt: -1 }).select('createdAt items').lean();
  const line = order?.items.find(item => item.variantPublicId === variant);
  if (!line) throw new AppError('Reminders are for items you have bought before.', 404, 'REMINDER_ITEM_NOT_FOUND');
  const existing = await RepeatReminder.findOne({ userId: request.user._id, variantId: line.variantId }).select('_id').lean();
  if (!existing && await RepeatReminder.countDocuments({ userId: request.user._id }) >= MAX_REMINDERS) {
    throw new AppError(`You can keep up to ${MAX_REMINDERS} reminders. Switch one off first.`, 409, 'REMINDER_LIMIT');
  }
  const reminder = await RepeatReminder.findOneAndUpdate(
    { userId: request.user._id, variantId: line.variantId },
    {
      $set: { country: request.country.code, productId: line.productId, productPublicId: line.productPublicId, variantPublicId: variant,
        title: line.title, quantity: Math.max(1, Math.min(99, line.quantity)), intervalDays: days, status: 'active', nextDueAt: firstDueAt(order.createdAt, days) },
      $setOnInsert: { publicId: publicId('rmd'), userId: request.user._id, variantId: line.variantId },
    },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).lean();
  return { publicId: reminder.publicId, intervalDays: reminder.intervalDays, status: reminder.status, nextDueAt: reminder.nextDueAt, title: reminder.title };
}

function reminderCopy(reminder) {
  const every = intervalLabel(reminder.intervalDays);
  return {
    title: `Time to restock: ${reminder.title}`.slice(0, 180),
    body: `You asked us to remind you every ${every}. Add it to your cart in one tap.`,
    href: `/products/${encodeURIComponent(reminder.productPublicId)}`,
  };
}

/** Worker: send the reminders that are due, then schedule the next one. */
export async function sendDueRepeatReminders({ limit = 100, now = new Date() } = {}) {
  const due = await RepeatReminder.find({ status: 'active', nextDueAt: { $lte: now } }).sort({ nextDueAt: 1 }).limit(Math.min(Math.max(Number(limit) || 100, 1), 500)).lean();
  let sent = 0, paused = 0, skipped = 0;
  for (const reminder of due) {
    const nextDueAt = new Date(now.getTime() + reminder.intervalDays * DAY_MS);
    const available = await Product.exists({ _id: reminder.productId, status: 'published', countries: reminder.country });
    if (!available) {
      // The item is no longer sold here: stop reminding instead of sending a dead link.
      const result = await RepeatReminder.updateOne({ _id: reminder._id, status: 'active', nextDueAt: reminder.nextDueAt }, { $set: { status: 'paused' } });
      paused += result.modifiedCount;
      continue;
    }
    const session = await mongoose.startSession();
    try {
      let outcome = 'skipped';
      await session.withTransaction(async () => {
        outcome = 'skipped';
        const claim = await RepeatReminder.updateOne({ _id: reminder._id, status: 'active', nextDueAt: reminder.nextDueAt },
          { $set: { nextDueAt, lastSentAt: now }, $inc: { sentCount: 1 } }, { session });
        if (claim.modifiedCount !== 1) return;
        // Muted order updates or a closed account: move the schedule on and send nothing.
        const user = await optionalNotificationRecipient(reminder.userId, 'orders', { session });
        if (!user) return;
        const copy = reminderCopy(reminder);
        await Notification.create([{ publicId: publicId('ntf'), userId: reminder.userId, country: reminder.country, type: 'repeat_reminder',
          title: copy.title, body: copy.body, href: copy.href, expiresAt: nextDueAt }], { session });
        await queuePushNotification({ userId: reminder.userId, category: 'orders', title: copy.title, body: copy.body,
          deepLink: `/open/product/${encodeURIComponent(reminder.productPublicId)}` }, { session });
        await addOutboxEvent({ type: 'customer.repeat_reminder', aggregateType: 'repeat_reminder', aggregatePublicId: reminder.publicId,
          payload: { reminderPublicId: reminder.publicId, userId: String(reminder.userId), sentCount: Number(reminder.sentCount || 0) + 1 } }, session);
        outcome = 'sent';
      });
      if (outcome === 'sent') sent += 1; else skipped += 1;
    } finally { await session.endSession(); }
  }
  return { checked: due.length, sent, paused, skipped };
}

/** Outbox: build the reminder email only if the reminder and the shopper's choices still allow it. */
export async function prepareRepeatReminderDelivery(event) {
  const payload = event.payload || {};
  if (typeof payload.reminderPublicId !== 'string' || typeof payload.userId !== 'string' || !mongoose.isValidObjectId(payload.userId)) return null;
  const reminder = await RepeatReminder.findOne({ publicId: payload.reminderPublicId, userId: payload.userId, status: 'active' }).lean();
  if (!reminder || Number(reminder.sentCount || 0) !== Number(payload.sentCount || 0)) return null;
  const user = await User.findOne({ _id: reminder.userId, status: 'active', emailVerifiedAt: { $type: 'date' } }).select('email name preferences.notifications').lean();
  if (!user?.email || !customerNotificationEnabled(user, 'orders')) return null;
  const copy = reminderCopy(reminder);
  const first = String(user.name || '').trim().split(/\s+/)[0] || 'there';
  return {
    email: user.email,
    subject: copy.title,
    text: `Hi ${first},\n\nIt is time to restock ${reminder.title}. ${copy.body}\n\n${absoluteUrl(copy.href)}\n\nChange or stop this reminder on your orders page: ${absoluteUrl('/orders#buy-again')}\n\nClassic Mart`,
  };
}
