import mongoose from 'mongoose';
import { PriceHistory, ProductVariant } from '../models/index.js';
import { scanMaintenanceBatch } from './maintenance-scan.js';
import { publishedProduct } from './storefront.js';

// Fair prices. Every product option's price is written down once a day (and
// again whenever it changes), so shoppers can see the last 30 days, whether
// today's price is a good one, and whether a "was" price was ever really
// charged. Nothing is judged until there are at least two weeks of prices.

const KEEP_DAYS = 120;
const WINDOW_DAYS = 30;
const JUDGE_AFTER_DAYS = 14;
const SCAN_BATCH = 500;

export function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function dayBefore(day, days) {
  return utcDay(new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000));
}

function sellable(variant) {
  return variant?.active === true && Number.isSafeInteger(variant.priceMinor) && variant.priceMinor > 0 && Boolean(variant.currency);
}

// Writes today's row for each option, keeping the day's lowest and highest
// price. Options already written today at the same price are skipped.
export async function recordVariantPrices(variants, { now = new Date(), session = null, force = false } = {}) {
  const rows = (variants || []).filter(sellable);
  if (!rows.length) return 0;
  const day = utcDay(now);
  let known = new Map();
  if (!force) {
    let query = PriceHistory.find({ day, variantId: mongoose.trusted({ $in: rows.map(row => row._id) }) }).select('variantId lastMinor compareAtMinor');
    if (session) query = query.session(session);
    known = new Map((await query.lean()).map(row => [String(row.variantId), row]));
  }
  const expiresAt = new Date(now.getTime() + KEEP_DAYS * 86_400_000);
  const operations = rows
    .filter(row => {
      const today = known.get(String(row._id));
      return !today || today.lastMinor !== row.priceMinor || Number(today.compareAtMinor || 0) !== Number(row.compareAtMinor || 0);
    })
    .map(row => ({
      updateOne: {
        filter: { variantId: row._id, day },
        update: {
          $setOnInsert: { productId: row.productId, currency: row.currency, expiresAt },
          $min: { lowMinor: row.priceMinor },
          $max: { highMinor: row.priceMinor },
          $set: { lastMinor: row.priceMinor, compareAtMinor: Number(row.compareAtMinor || 0) },
        },
        upsert: true,
      },
    }));
  if (!operations.length) return 0;
  await PriceHistory.bulkWrite(operations, { ordered: false, ...(session ? { session } : {}) });
  return operations.length;
}

// Maintenance: walks every active option, a batch at a time, so prices
// changed by any route (seller pages, price schedules, the seller API,
// imports) are written down.
export async function recordPriceHistoryBatch({ now = new Date(), limit = SCAN_BATCH } = {}) {
  const scan = await scanMaintenanceBatch(ProductVariant, 'price_history_daily', { active: true }, { limit, select: 'productId currency priceMinor compareAtMinor active' });
  const written = await recordVariantPrices(scan.rows, { now });
  return { checked: scan.rows.length, written, passCompleted: scan.passCompleted };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function fractionDigits(currency) {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; } catch { return 2; }
}

// What shoppers see: the last 30 days of one option and a plain verdict.
export async function productPriceHistory(productPublicId, country, { variantPublicId = '', now = new Date() } = {}) {
  const product = await publishedProduct(productPublicId, country);
  if (!product) return null;
  const option = (product.variants || []).find(row => row.id === variantPublicId) || (product.variants || []).find(row => row.id === product.variantId);
  if (!option) return null;
  const variant = await ProductVariant.findOne({ publicId: option.id, active: true, currency: country.currency }).select('_id productId priceMinor compareAtMinor currency').lean();
  if (!variant) return null;
  const today = utcDay(now);
  const from = dayBefore(today, WINDOW_DAYS - 1);
  const [rows, first] = await Promise.all([
    PriceHistory.find({ variantId: variant._id, day: mongoose.trusted({ $gte: from, $lte: today }) }).sort({ day: 1 }).lean(),
    PriceHistory.findOne({ variantId: variant._id }).sort({ day: 1 }).select('day').lean(),
  ]);
  const factor = 10 ** fractionDigits(variant.currency);
  const major = minor => Number(minor || 0) / factor;
  const current = variant.priceMinor;
  // Today counts at today's price even before the first write of the day.
  const days = rows.map(row => ({ day: row.day, price: major(row.day === today ? current : row.lowMinor) }));
  if (!days.length || days.at(-1).day !== today) days.push({ day: today, price: major(current) });
  const tracked = first ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first.day}T00:00:00Z`)) / 86_400_000) + 1 : 1;
  const lows = rows.map(row => (row.day === today ? Math.min(row.lowMinor, current) : row.lowMinor));
  const highs = rows.map(row => row.highMinor);
  lows.push(current);
  highs.push(current);
  const lowest = Math.min(...lows);
  const highest = Math.max(...highs);
  const usual = median(rows.filter(row => row.day !== today).map(row => row.lastMinor));
  const judged = tracked >= JUDGE_AFTER_DAYS && usual > 0;
  let verdict = null;
  if (judged) {
    if (current <= lowest && highest > current) verdict = 'lowest';
    else if (current < usual * 0.97) verdict = 'below_usual';
    else if (current <= usual * 1.03) verdict = 'usual';
    else verdict = 'above_usual';
  }
  // A "was" price is honest only if it was really charged in the last 30 days.
  const compareAt = Number(variant.compareAtMinor || 0);
  const oldPriceReal = compareAt > current && judged ? highest >= compareAt : null;
  return {
    productId: product.id,
    variantId: option.id,
    currency: variant.currency,
    locale: country.locale || 'en',
    price: major(current),
    days,
    trackedDays: Math.min(tracked, WINDOW_DAYS),
    lowest: major(lowest),
    highest: major(highest),
    usual: usual ? major(usual) : null,
    verdict,
    oldPrice: compareAt > current ? major(compareAt) : null,
    oldPriceReal,
  };
}
