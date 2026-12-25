import mongoose from 'mongoose';
import { Product, ProductQuestion, ReturnRequest, Review, SellerShipment, Store } from '../models/index.js';

// Seller trust score, shown on every product. It is built only from what
// the seller controls and what buyers can check:
//   - ships on time: parcels handed over within two days of the order;
//   - ratings from buyers who received the product;
//   - few returns for problems (damaged, wrong, not as described, missing
//     parts or suspected fake), against delivered orders;
//   - answers buyers' questions within two days.
// A seller needs five delivered orders in the last 180 days for a score.
// Until then buyers see "New seller" with whatever facts exist, never a low
// number made from too little data. Parts without enough data are left out
// and the rest are weighted up, so one quiet month does not sink a seller.

export const TRUST_WINDOW_DAYS = 180;
export const SHIP_WITHIN_HOURS = 48;
export const ANSWER_WITHIN_HOURS = 48;
export const TRUST_MIN_ORDERS = 5;
export const TRUST_STALE_MS = 6 * 60 * 60_000;
const PROBLEM_REASONS = ['damaged', 'wrong_item', 'not_as_described', 'counterfeit_suspected', 'missing_parts'];
const WEIGHTS = { onTime: 40, rating: 30, returns: 20, answers: 10 };
const LEVELS = [[90, 'excellent'], [80, 'very_good'], [65, 'good'], [0, 'fair']];
export const TRUST_LABELS = { excellent: 'Excellent', very_good: 'Very good', good: 'Good', fair: 'Mixed record', new: 'New seller' };

const pct = (part, whole) => whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;

/** The score and level from measured facts. Pure, so the rules can be tested on their own. */
export function trustScore(facts) {
  const parts = [];
  if (facts.shippedTracked >= 3 && facts.onTimePct !== null) parts.push([WEIGHTS.onTime, facts.onTimePct / 100]);
  if (facts.ratingCount >= 3 && facts.ratingAverage !== null) parts.push([WEIGHTS.rating, Math.max(0, Math.min(1, (facts.ratingAverage - 1) / 4))]);
  if (facts.deliveredOrders >= TRUST_MIN_ORDERS && facts.problemReturnPct !== null) parts.push([WEIGHTS.returns, Math.max(0, 1 - (facts.problemReturnPct / 100) * 5)]);
  if (facts.questionsTracked >= 3 && facts.answerPct !== null) parts.push([WEIGHTS.answers, facts.answerPct / 100]);
  if (facts.deliveredOrders < TRUST_MIN_ORDERS || !parts.length) return { score: null, level: 'new' };
  const weight = parts.reduce((sum, [w]) => sum + w, 0);
  const score = Math.round((100 * parts.reduce((sum, [w, value]) => sum + w * value, 0)) / weight);
  return { score, level: LEVELS.find(([floor]) => score >= floor)[1] };
}

/** Measures one store from its orders, parcels, returns, reviews and questions. */
export async function measureStoreTrust(store, now = new Date()) {
  const storeId = store._id;
  const since = new Date(now.getTime() - TRUST_WINDOW_DAYS * 86_400_000);
  const shipBy = SHIP_WITHIN_HOURS * 3_600_000, answerBy = ANSWER_WITHIN_HOURS * 3_600_000;
  const overdueBefore = new Date(now.getTime() - shipBy), unansweredBefore = new Date(now.getTime() - answerBy);
  const handed = { $ifNull: ['$handedOverAt', false] };
  const [shipping] = await SellerShipment.aggregate([
    { $match: { storeId, createdAt: { $gte: since }, status: { $ne: 'cancelled' } } },
    { $group: { _id: null,
      handed: { $sum: { $cond: [handed, 1, 0] } },
      onTime: { $sum: { $cond: [{ $and: [handed, { $lte: [{ $subtract: ['$handedOverAt', '$createdAt'] }, shipBy] }] }, 1, 0] } },
      overdue: { $sum: { $cond: [{ $and: [{ $not: [handed] }, { $lt: ['$createdAt', overdueBefore] }] }, 1, 0] } },
      delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } } } },
  ]);
  const problemOrders = await ReturnRequest.distinct('orderId', { 'items.storeId': storeId, createdAt: mongoose.trusted({ $gte: since }),
    reason: mongoose.trusted({ $in: PROBLEM_REASONS }), status: mongoose.trusted({ $nin: ['rejected'] }) });
  const productIds = await Product.find({ storeId }).select('_id').limit(5000).lean().then(rows => rows.map(row => row._id));
  const [ratings] = productIds.length ? await Review.aggregate([
    { $match: { productId: { $in: productIds }, status: 'published', verifiedPurchase: true } },
    { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]) : [];
  const answeredInTime = { $and: [{ $ifNull: ['$answer.answeredAt', false] }, { $lte: [{ $subtract: ['$answer.answeredAt', '$createdAt'] }, answerBy] }] };
  const [questions] = await ProductQuestion.aggregate([
    { $match: { storeId, status: { $ne: 'hidden' }, createdAt: { $gte: since, $lt: unansweredBefore } } },
    { $group: { _id: null, tracked: { $sum: 1 }, answered: { $sum: { $cond: [answeredInTime, 1, 0] } } } },
  ]);
  const shippedTracked = Number(shipping?.handed || 0) + Number(shipping?.overdue || 0);
  const deliveredOrders = Number(shipping?.delivered || 0);
  const facts = {
    deliveredOrders,
    shippedTracked,
    onTimePct: pct(Number(shipping?.onTime || 0), shippedTracked),
    ratingAverage: ratings?.count ? Math.round(ratings.average * 10) / 10 : null,
    ratingCount: Number(ratings?.count || 0),
    problemReturnPct: deliveredOrders ? pct(Math.min(problemOrders.length, deliveredOrders), deliveredOrders) : null,
    questionsTracked: Number(questions?.tracked || 0),
    answerPct: pct(Number(questions?.answered || 0), Number(questions?.tracked || 0)),
  };
  return { ...facts, ...trustScore(facts), computedAt: now };
}

/** Measures and stores a seller's trust. The store's own version and dates are left alone. */
export async function refreshStoreTrust(store, now = new Date()) {
  const trust = await measureStoreTrust(store, now);
  await Store.updateOne({ _id: store._id }, { $set: { trust } }, { timestamps: false });
  return trust;
}

/** For the worker: refreshes verified sellers whose score is older than six hours. */
export async function refreshStaleStoreTrust({ now = new Date(), limit = 25 } = {}) {
  const staleBefore = new Date(now.getTime() - TRUST_STALE_MS);
  const stores = await Store.find({ status: 'verified', $or: [{ 'trust.computedAt': null }, { 'trust.computedAt': mongoose.trusted({ $lt: staleBefore }) }] })
    .select('_id publicId').sort({ 'trust.computedAt': 1, _id: 1 }).limit(limit).lean();
  let refreshed = 0, failed = 0;
  for (const store of stores) {
    try { await refreshStoreTrust(store, now); refreshed += 1; } catch { failed += 1; }
  }
  return { checked: stores.length, refreshed, failed };
}

/** What buyers see. Only facts with enough data are shown. */
export function publicTrust(trust, verifiedAt = null, now = new Date()) {
  const months = verifiedAt ? Math.max(0, Math.floor((now.getTime() - new Date(verifiedAt).getTime()) / (30.44 * 86_400_000))) : null;
  if (!trust?.computedAt) return { score: null, level: 'new', label: TRUST_LABELS.new, monthsSelling: months, facts: [] };
  const facts = [];
  if (trust.shippedTracked >= 3 && trust.onTimePct !== null) facts.push({ key: 'onTime', value: trust.onTimePct, text: `Ships within 2 days: ${Math.round(trust.onTimePct)}%` });
  if (trust.ratingCount >= 1 && trust.ratingAverage !== null) facts.push({ key: 'rating', value: trust.ratingAverage, count: trust.ratingCount, text: `Rated ${trust.ratingAverage.toFixed(1)} of 5 by ${trust.ratingCount} buyer${trust.ratingCount === 1 ? '' : 's'}` });
  if (trust.deliveredOrders >= TRUST_MIN_ORDERS && trust.problemReturnPct !== null) facts.push({ key: 'returns', value: trust.problemReturnPct, text: `Returns for problems: ${Math.round(trust.problemReturnPct)}%` });
  if (trust.questionsTracked >= 3 && trust.answerPct !== null) facts.push({ key: 'answers', value: trust.answerPct, text: `Answers questions within 2 days: ${Math.round(trust.answerPct)}%` });
  const level = trust.level || 'new';
  return { score: Number.isFinite(trust.score) ? trust.score : null, level, label: TRUST_LABELS[level] || TRUST_LABELS.new, deliveredOrders: Number(trust.deliveredOrders || 0), monthsSelling: months, facts };
}

/** The short form carried with every product in the catalogue. */
export function compactTrust(trust) {
  if (!trust?.computedAt) return { score: null, level: 'new', label: TRUST_LABELS.new };
  const level = trust.level || 'new';
  return { score: Number.isFinite(trust.score) ? trust.score : null, level, label: TRUST_LABELS[level] || TRUST_LABELS.new };
}
