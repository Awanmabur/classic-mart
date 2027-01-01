import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { logger } from '../config/logger.js';
import { Notification, Order, PayPlan, Product, ProductMedia, ProductVariant, StockItem, WalletTopUp } from '../models/index.js';
import { writeAudit } from './audit.js';
import { addCartItem } from './checkout.js';
import { currentCustomerAccess } from './customer-access.js';
import { createWalletTopUp, customerWalletSummary, verifyWalletTopUp } from './customer-wallet.js';
import { publicProductImageUrl } from './product-media-url.js';
import { queueWebPush } from './web-push.js';

// Pay in parts: a quarter today, then the rest in weekly parts. Every part is
// paid into the shopper's own Classic Wallet and marked for the plan, so the
// money is never lost: when it is all paid, checkout takes it from the wallet.
// Nothing is lent, and the seller is paid only when the order is placed.

export const PLAN_WEEKS = Object.freeze([2, 4, 6, 8]);
const DEFAULT_WEEKS = 4;
const DAY_MS = 86_400_000;
const MAX_OPEN_PLANS = 3;
const OPEN = ['awaiting_deposit', 'active', 'ready'];
const UNIT = 100; // parts are rounded up to a round amount

// The same minor-unit rule as the wallet, so every part is a valid top-up.
const factor = currency => (['UGX', 'RWF', 'JPY', 'KRW'].includes(String(currency || '').toUpperCase()) ? 1 : 100);
const minimumTotal = currency => (factor(currency) === 1 ? 30_000 : 100_000);
const maximumTopUp = currency => (factor(currency) === 1 ? 20_000_000 : 2_000_000);

function money(minor, currency) {
  const zero = factor(currency) === 1;
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'UGX', maximumFractionDigits: zero ? 0 : 2 }).format(zero ? minor : minor / 100); }
  catch { return `${currency} ${minor}`; }
}

/** A quarter now, then equal weekly parts; the last part takes what is left. */
export function planQuote(totalMinor, weeks = DEFAULT_WEEKS) {
  const total = Math.max(0, Math.round(Number(totalMinor) || 0));
  const depositMinor = Math.min(total, Math.ceil((total * 0.25) / UNIT) * UNIT);
  const rest = total - depositMinor;
  const each = Math.ceil(rest / weeks / UNIT) * UNIT;
  const parts = [];
  let left = rest;
  for (let week = 1; week <= weeks && left > 0; week += 1) {
    const amount = week === weeks ? left : Math.min(each, left);
    parts.push(amount);
    left -= amount;
  }
  return { totalMinor: total, depositMinor, parts, partMinor: parts[0] || 0, lastMinor: parts.at(-1) || 0 };
}

function scheduleFor(quote, start) {
  return [{ number: 0, dueAt: start, amountMinor: quote.depositMinor },
    ...quote.parts.map((amountMinor, index) => ({ number: index + 1, dueAt: new Date(start.getTime() + (index + 1) * 7 * DAY_MS), amountMinor }))];
}

async function availableStock(variantId) {
  const rows = await StockItem.find({ variantId }).select('onHand reserved damaged quarantined').lean();
  return rows.reduce((sum, row) => sum + Math.max(0, (row.onHand || 0) - (row.reserved || 0) - (row.damaged || 0) - (row.quarantined || 0)), 0);
}

/** A product that can be paid in parts here: published, in this market, in stock. */
async function plannable(productPublicId, country, variantPublicId = '') {
  const product = await Product.findOne({ publicId: String(productPublicId || ''), status: 'published', countries: country.code }).select('publicId title storeId').lean();
  if (!product) return null;
  const variant = await ProductVariant.findOne({ productId: product._id, currency: country.currency, active: true,
    ...(variantPublicId ? { publicId: String(variantPublicId) } : {}) }).sort({ priceMinor: 1, _id: 1 }).select('publicId title priceMinor').lean();
  if (!variant || variant.priceMinor < minimumTotal(country.currency)) return null;
  if (await availableStock(variant._id) < 1) return null;
  return { product, variant };
}

const customerOnly = actor => {
  if (actor.role !== 'customer') throw new AppError('Pay in parts is for shopper accounts.', 403, 'PAY_PLAN_CUSTOMER_ONLY');
  return actor;
};

/** The pay-in-parts box on a product. */
export async function productPayOffer(request, productPublicId, variantPublicId = '') {
  const variantId = /^[a-z][a-z0-9_-]{4,99}$/.test(String(variantPublicId || '')) ? String(variantPublicId) : '';
  const found = await plannable(productPublicId, request.country, variantId) || (variantId ? await plannable(productPublicId, request.country) : null);
  if (!found) return { offer: null, plan: null, signedIn: Boolean(request.user), currency: request.country.currency };
  const { variant } = found;
  const options = PLAN_WEEKS.map(weeks => { const quote = planQuote(variant.priceMinor, weeks); return { weeks, partMinor: quote.partMinor, depositMinor: quote.depositMinor }; });
  const plan = request.user?._id ? await PayPlan.findOne({ userId: request.user._id, productId: found.product._id, status: { $in: OPEN } }).select('publicId status paidMinor totalMinor').lean() : null;
  return {
    offer: { priceMinor: variant.priceMinor, currency: request.country.currency, depositMinor: options.find(option => option.weeks === DEFAULT_WEEKS).depositMinor, defaultWeeks: DEFAULT_WEEKS, options },
    plan: plan ? { id: plan.publicId, status: plan.status, paidMinor: plan.paidMinor, totalMinor: plan.totalMinor } : null,
    signedIn: Boolean(request.user), currency: request.country.currency,
  };
}

const startSchema = z.object({
  productId: z.string().trim().regex(/^[a-z][a-z0-9_-]{4,99}$/),
  variantId: z.string().trim().regex(/^[a-z][a-z0-9_-]{4,99}$/).optional().or(z.literal('')),
  weeks: z.coerce.number().int().refine(value => PLAN_WEEKS.includes(value), 'Choose 2, 4, 6 or 8 weeks.'),
});

async function payTopUp(request, plan, amountMinor, key) {
  try {
    const topup = await createWalletTopUp(request, { amountMinor, idempotencyKey: `ppl:${plan.publicId}:${key}`.slice(0, 140), payPlanPublicId: plan.publicId,
      description: `Classic Mart pay in parts: ${plan.title}` });
    return { checkoutUrl: topup.status === 'succeeded' ? '' : topup.checkoutUrl || '', problem: '' };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { checkoutUrl: '', problem: error.message };
  }
}

/** Starts a plan and opens the deposit payment. */
export async function startPayPlan(request, raw) {
  const input = startSchema.parse(raw || {});
  const actor = customerOnly(await currentCustomerAccess(request));
  const found = await plannable(input.productId, request.country, input.variantId || '');
  if (!found) throw new AppError('This item cannot be paid in parts right now.', 409, 'PAY_PLAN_UNAVAILABLE');
  const { product, variant } = found;
  const existing = await PayPlan.findOne({ userId: actor._id, variantId: variant._id, status: { $in: OPEN } });
  if (existing) {
    if (existing.status !== 'awaiting_deposit') return { plan: existing.publicId, checkoutUrl: '', existing: true };
    return { plan: existing.publicId, existing: true, ...await payTopUp(request, existing, existing.depositMinor, 'deposit') };
  }
  if (await PayPlan.countDocuments({ userId: actor._id, status: { $in: OPEN } }) >= MAX_OPEN_PLANS) {
    throw new AppError(`You can pay for up to ${MAX_OPEN_PLANS} items in parts at a time. Finish or cancel one first.`, 409, 'PAY_PLAN_LIMIT');
  }
  const quote = planQuote(variant.priceMinor, input.weeks);
  if (quote.depositMinor > maximumTopUp(request.country.currency)) throw new AppError('This item is too expensive to pay in parts here.', 409, 'PAY_PLAN_TOO_LARGE');
  const now = new Date();
  const plan = await PayPlan.create({ publicId: publicId('ppl'), userId: actor._id, userPublicId: actor.publicId, country: request.country.code, currency: request.country.currency,
    productId: product._id, productPublicId: product.publicId, variantId: variant._id, variantPublicId: variant.publicId, title: product.title, variantTitle: variant.title || '',
    quantity: 1, priceMinor: variant.priceMinor, totalMinor: quote.totalMinor, depositMinor: quote.depositMinor, weeks: input.weeks, schedule: scheduleFor(quote, now) });
  await writeAudit(request, 'customer.pay_plan_started', { targetType: 'pay_plan', targetPublicId: plan.publicId, country: plan.country,
    metadata: { totalMinor: plan.totalMinor, depositMinor: plan.depositMinor, weeks: plan.weeks, productPublicId: plan.productPublicId } });
  return { plan: plan.publicId, ...await payTopUp(request, plan, plan.depositMinor, 'deposit') };
}

/** What is owed by the next part, given what has been paid so far. */
function progress(plan, now = new Date()) {
  let cumulative = 0, next = null, late = false;
  const rows = plan.schedule.map(part => {
    cumulative += part.amountMinor;
    const covered = plan.paidMinor >= cumulative;
    const state = covered ? 'paid' : part.dueAt <= now ? 'due' : 'upcoming';
    if (!covered && !next) next = { number: part.number, dueAt: part.dueAt, amountMinor: Math.min(part.amountMinor, cumulative - plan.paidMinor), cumulative };
    if (!covered && part.dueAt.getTime() + DAY_MS < now.getTime()) late = true;
    return { number: part.number, dueAt: part.dueAt, amountMinor: part.amountMinor, state };
  });
  return { rows, next, late, leftMinor: Math.max(0, plan.totalMinor - plan.paidMinor) };
}

async function ownPlan(request, planPublicId, { session = null } = {}) {
  const actor = customerOnly(await currentCustomerAccess(request));
  const query = PayPlan.findOne({ publicId: String(planPublicId || ''), userId: actor._id });
  const plan = await (session ? query.session(session) : query);
  if (!plan) throw new AppError('This plan was not found.', 404, 'PAY_PLAN_NOT_FOUND');
  return { actor, plan };
}

const paySchema = z.object({
  amount: z.enum(['next', 'rest']).default('next'),
  idempotencyKey: z.string().trim().min(12).max(80).regex(/^[A-Za-z0-9_-]+$/),
});

/** Opens the payment for the next part, or for everything that is left. */
export async function payPlanPart(request, planPublicId, raw) {
  const input = paySchema.parse(raw || {});
  const { plan } = await ownPlan(request, planPublicId);
  if (!['awaiting_deposit', 'active'].includes(plan.status)) throw new AppError(plan.status === 'ready' ? 'This plan is fully paid.' : 'This plan is closed.', 409, 'PAY_PLAN_CLOSED');
  const { next, leftMinor } = progress(plan);
  const amountMinor = plan.status === 'awaiting_deposit' ? Math.max(1, plan.depositMinor - plan.paidMinor) : input.amount === 'rest' ? leftMinor : next?.amountMinor || leftMinor;
  if (amountMinor < 1) throw new AppError('This plan is fully paid.', 409, 'PAY_PLAN_CLOSED');
  const result = await payTopUp(request, plan, amountMinor, input.idempotencyKey);
  if (result.problem) throw new AppError(result.problem, 409, 'PAY_PLAN_PAYMENT_UNAVAILABLE');
  return { plan: plan.publicId, amountMinor, checkoutUrl: result.checkoutUrl };
}

async function notify(plan, title, body, kind) {
  const href = `/pay-in-parts/${plan.publicId}`;
  await Notification.create({ publicId: publicId('ntf'), userId: plan.userId, country: plan.country, type: `pay_plan.${kind}`, title, body, href, importance: kind === 'ready' ? 'high' : 'normal' });
  await queueWebPush({ userId: plan.userId, category: 'orders', title, body, url: href, tag: `plan-${plan.publicId}`.slice(0, 32) });
}

/** Recounts what was paid into a plan and moves it on. Safe to call any time. */
export async function recordPlanPayment(planPublicId) {
  const plan = await PayPlan.findOne({ publicId: String(planPublicId || '') });
  if (!plan || !OPEN.includes(plan.status)) return plan;
  const [sum] = await WalletTopUp.aggregate([{ $match: { payPlanPublicId: plan.publicId, status: 'succeeded' } },
    { $group: { _id: null, paid: { $sum: '$amountMinor' }, last: { $max: '$paidAt' } } }]);
  const paid = sum?.paid || 0;
  const status = paid >= plan.totalMinor ? 'ready' : paid >= plan.depositMinor ? 'active' : 'awaiting_deposit';
  if (paid === plan.paidMinor && status === plan.status) return plan;
  const becameReady = status === 'ready' && plan.status !== 'ready';
  const update = { paidMinor: paid, lastPaidAt: sum?.last || new Date(), status, ...(becameReady ? { readyAt: new Date() } : {}) };
  const changed = await PayPlan.findOneAndUpdate({ _id: plan._id, status: plan.status, paidMinor: plan.paidMinor }, { $set: update, $inc: { __v: 1 } }, { new: true });
  if (changed && becameReady) {
    await notify(changed, 'All paid: it is yours', `${changed.title} is fully paid. Tap to choose delivery and get it.`, 'ready').catch(error => logger.warn({ err: error, plan: changed.publicId }, 'Pay plan notice failed'));
  }
  return changed || plan;
}

/** A ready plan is done once the shopper has bought the item with the wallet. */
async function settleBoughtPlan(plan) {
  if (plan.status !== 'ready' || !plan.readyAt) return plan;
  const order = await Order.findOne({ userId: plan.userId, paymentMethod: 'wallet', paymentState: 'paid', 'items.variantPublicId': plan.variantPublicId,
    createdAt: { $gte: new Date(plan.readyAt.getTime() - 60_000) } }).select('publicId').lean();
  if (!order) return plan;
  return await PayPlan.findOneAndUpdate({ _id: plan._id, status: 'ready' }, { $set: { status: 'completed', orderPublicId: order.publicId, completedAt: new Date() }, $inc: { __v: 1 } }, { new: true }) || plan;
}

function planSummary(plan, now = new Date()) {
  const { rows, next, late, leftMinor } = progress(plan, now);
  return {
    id: plan.publicId, status: plan.status, title: plan.title, variantTitle: plan.variantTitle, productPublicId: plan.productPublicId, currency: plan.currency,
    quantity: plan.quantity, priceMinor: plan.priceMinor, totalMinor: plan.totalMinor, paidMinor: plan.paidMinor, leftMinor, weeks: plan.weeks,
    percent: Math.min(100, Math.floor((plan.paidMinor / plan.totalMinor) * 100)), schedule: rows, next, late, orderPublicId: plan.orderPublicId || '',
    createdAt: plan.createdAt, readyAt: plan.readyAt || null,
  };
}

/** The plan page: what is paid, what is next, and the buy button once it is all paid. */
export async function payPlanView(request, planPublicId) {
  let { actor, plan } = await ownPlan(request, planPublicId);
  // A payment that came back while the shopper was away is checked here too.
  if (OPEN.includes(plan.status)) {
    const waiting = await WalletTopUp.find({ payPlanPublicId: plan.publicId, status: { $in: ['requires_action', 'pending'] }, providerTrackingId: { $ne: '' },
      createdAt: { $gt: new Date(Date.now() - 3 * DAY_MS) } }).sort({ createdAt: -1 }).limit(2);
    for (const topup of waiting) await verifyWalletTopUp(topup, topup.providerTrackingId).catch(() => null);
    plan = await settleBoughtPlan(await recordPlanPayment(plan.publicId));
  }
  const [variant, media, wallet, stock] = await Promise.all([
    ProductVariant.findOne({ _id: plan.variantId, active: true }).select('priceMinor currency').lean(),
    ProductMedia.findOne({ productId: plan.productId, status: 'approved' }).sort({ position: 1, createdAt: 1 }).lean(),
    customerWalletSummary(actor, { includeTopUps: false }).catch(() => ({ balanceMinor: 0 })),
    availableStock(plan.variantId),
  ]);
  const nowPriceMinor = variant && variant.currency === plan.currency ? variant.priceMinor * plan.quantity : null;
  const needMinor = nowPriceMinor === null ? null : Math.max(0, nowPriceMinor - wallet.balanceMinor);
  return {
    ...planSummary(plan), image: publicProductImageUrl(media, false), nowPriceMinor, inStock: stock >= plan.quantity, walletMinor: wallet.balanceMinor,
    priceUp: nowPriceMinor !== null && nowPriceMinor > plan.totalMinor, priceDown: nowPriceMinor !== null && nowPriceMinor < plan.totalMinor,
    canBuy: plan.status === 'ready' && nowPriceMinor !== null && stock >= plan.quantity && needMinor === 0, needMinor,
  };
}

/** Every plan of the signed-in shopper, newest first. */
export async function myPayPlans(request) {
  const actor = customerOnly(await currentCustomerAccess(request));
  const plans = await PayPlan.find({ userId: actor._id }).sort({ createdAt: -1 }).limit(30);
  return plans.map(plan => planSummary(plan));
}

/** Puts the paid-for item in the cart; checkout then pays with the wallet. */
export async function buyPlanItem(request, planPublicId) {
  const view = await payPlanView(request, planPublicId);
  if (view.status !== 'ready') throw new AppError('Finish paying first. The item is yours once it is all paid.', 409, 'PAY_PLAN_NOT_READY');
  if (!view.inStock || view.nowPriceMinor === null) throw new AppError('This item is out of stock right now. Your money is safe in your Classic Wallet.', 409, 'PAY_PLAN_OUT_OF_STOCK');
  if (view.needMinor > 0) throw new AppError(`The price went up. Add ${money(view.needMinor, view.currency)} to your wallet to get it.`, 409, 'PAY_PLAN_PRICE_UP');
  await addCartItem(request, { productId: view.productPublicId, variantId: (await PayPlan.findOne({ publicId: view.id }).select('variantPublicId').lean()).variantPublicId, quantity: view.quantity });
  return { checkout: '/checkout?pay=wallet' };
}

/** Stops a plan. Whatever was paid stays in the shopper's wallet. */
export async function cancelPayPlan(request, planPublicId) {
  const { plan } = await ownPlan(request, planPublicId);
  if (!OPEN.includes(plan.status)) throw new AppError('This plan is already closed.', 409, 'PAY_PLAN_CLOSED');
  const changed = await PayPlan.findOneAndUpdate({ _id: plan._id, status: plan.status }, { $set: { status: 'cancelled', cancelledAt: new Date() }, $inc: { __v: 1 } }, { new: true });
  if (!changed) throw new AppError('This plan changed. Refresh and try again.', 409, 'PAY_PLAN_CHANGED');
  await writeAudit(request, 'customer.pay_plan_cancelled', { targetType: 'pay_plan', targetPublicId: plan.publicId, country: plan.country, metadata: { paidMinor: plan.paidMinor } });
  return { plan: changed.publicId, paidMinor: changed.paidMinor };
}

/** Maintenance: reminders a day before each part, finished plans, and unstarted plans tidied away. */
export async function remindPayPlans({ now = new Date(), limit = 200 } = {}) {
  let reminded = 0, completed = 0, closed = 0;
  const plans = await PayPlan.find({ status: { $in: ['active'] }, 'schedule.dueAt': { $lte: new Date(now.getTime() + DAY_MS) } }).limit(limit);
  for (const plan of plans) {
    const { next } = progress(plan, now);
    if (!next || next.number < 1 || next.number <= plan.remindedPart || next.dueAt.getTime() > now.getTime() + DAY_MS) continue;
    const marked = await PayPlan.updateOne({ _id: plan._id, remindedPart: plan.remindedPart, status: 'active' }, { $set: { remindedPart: next.number }, $inc: { __v: 1 } });
    if (marked.modifiedCount !== 1) continue;
    await notify(plan, `Part ${next.number} of ${plan.weeks} is due`, `Pay ${money(next.amountMinor, plan.currency)} for ${plan.title}. Your money is kept in your Classic Wallet.`, 'reminder')
      .catch(error => logger.warn({ err: error, plan: plan.publicId }, 'Pay plan reminder failed'));
    reminded += 1;
  }
  for (const plan of await PayPlan.find({ status: 'ready' }).limit(limit)) if ((await settleBoughtPlan(plan)).status === 'completed') completed += 1;
  const stale = await PayPlan.updateMany({ status: 'awaiting_deposit', paidMinor: 0, createdAt: { $lt: new Date(now.getTime() - 3 * DAY_MS) } }, { $set: { status: 'cancelled', cancelledAt: now }, $inc: { __v: 1 } });
  closed = stale.modifiedCount || 0;
  return { reminded, completed, closed };
}

export { money as planMoney };
