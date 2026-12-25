import { Product, ProductVariant, SellerOrder, StockItem, Warehouse } from '../models/index.js';
import { sellerOperationsAccess } from './seller-operations-access.js';
import { getStorefront } from './storefront.js';

// The shop coach: a short, plain-language read of what a seller should do next.
// It only reads the seller's own store, and it compares prices against what
// shoppers in the same market can already see on the storefront.

const DAY_MS = 24 * 60 * 60_000;
const PLACEHOLDER = '/assets/product-placeholder.svg';

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function money(value, currency, locale = 'en') {
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: ['UGX', 'RWF', 'KES', 'TZS'].includes(currency) ? 0 : 2 }).format(value); }
  catch { return `${currency} ${Math.round(value)}`; }
}

const editHref = publicId => `/seller/products/${encodeURIComponent(publicId)}`;

// Pricing: compare each listing with at least three similar items from other
// sellers in the same category and currency.
export function pricingTips(own, catalogue, { locale = 'en', limit = 3 } = {}) {
  const tips = [];
  for (const product of own) {
    const peers = catalogue.filter(item => item.category === product.category && item.seller?.id !== product.seller?.id
      && item.currency === product.currency && Number(item.price) > 0);
    if (peers.length < 3 || !(Number(product.price) > 0)) continue;
    const typical = median(peers.map(item => Number(item.price)));
    if (!typical) continue;
    const ratio = Number(product.price) / typical;
    if (ratio >= 1.25) {
      tips.push({ kind: 'price_high', weight: ratio, productId: product.id, href: editHref(product.id),
        text: `${product.name} costs ${Math.round((ratio - 1) * 100)}% more than similar items (most sell near ${money(typical, product.currency, locale)}). A lower price or a clear reason to pay more, like warranty or free delivery, can win more buyers.` });
    } else if (ratio <= 0.6) {
      tips.push({ kind: 'price_low', weight: 1 / ratio, productId: product.id, href: editHref(product.id),
        text: `${product.name} is priced ${Math.round((1 - ratio) * 100)}% below similar items (most sell near ${money(typical, product.currency, locale)}). Check that this price still leaves you a profit.` });
    }
  }
  return tips.sort((a, b) => b.weight - a.weight).slice(0, limit);
}

// Listing quality: photos and descriptions are what shoppers judge first.
export function listingTips(own, { limit = 3 } = {}) {
  const tips = [];
  for (const product of own) {
    if (!product.image || product.image === PLACEHOLDER) {
      tips.push({ kind: 'add_photo', productId: product.id, href: editHref(product.id), text: `${product.name} has no photo. Listings with clear photos sell far more often. Add one taken in good light.` });
    } else if (String(product.description || '').trim().length < 60) {
      tips.push({ kind: 'describe', productId: product.id, href: editHref(product.id), text: `${product.name} needs a fuller description. Say the size, material, condition and what is in the box.` });
    }
  }
  return tips.slice(0, limit);
}

// Restock: variants at or below their reorder point, ordered by how fast they sell.
export function restockTips(rows, salesByVariant, { limit = 3 } = {}) {
  return rows.map(row => {
    const sold30 = Number(salesByVariant.get(row.variantPublicId) || 0);
    const weekly = Math.round((sold30 / 30) * 7 * 10) / 10;
    const left = Math.max(0, Number(row.available) || 0);
    const daysLeft = sold30 > 0 ? Math.floor(left / (sold30 / 30)) : null;
    const name = row.variantTitle && row.variantTitle !== 'Default' ? `${row.productTitle} (${row.variantTitle})` : row.productTitle;
    const text = left === 0
      ? `${name} is out of stock${sold30 ? ` and sold ${sold30} in the last 30 days` : ''}. Restock it so buyers can order again.`
      : `${name} has only ${left} left${daysLeft !== null ? `, about ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} of sales at ${weekly} a week` : ''}. Restock soon.`;
    return { kind: 'restock', weight: (sold30 + 1) / (left + 1), productId: row.productPublicId, href: editHref(row.productPublicId), text };
  }).sort((a, b) => b.weight - a.weight).slice(0, limit);
}

export async function sellerCoach(request, { now = new Date() } = {}) {
  const { store } = await sellerOperationsAccess(request, 'staff');
  const country = request.country?.code === store.country ? request.country : { ...request.country, code: store.country, currency: store.currency };
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const [catalogue, prepare, awaiting, drafts, lowStock, sales] = await Promise.all([
    getStorefront(country).catch(() => ({ products: [] })),
    SellerOrder.countDocuments({ storeId: store._id, status: { $in: ['confirmed', 'processing'] } }),
    SellerOrder.countDocuments({ storeId: store._id, status: 'pending_payment' }),
    Product.countDocuments({ storeId: store._id, status: 'draft' }),
    StockItem.aggregate([{ $match: { storeId: store._id } },
      { $set: { available: { $subtract: ['$onHand', { $add: [{ $ifNull: ['$reserved', 0] }, { $ifNull: ['$damaged', 0] }, { $ifNull: ['$quarantined', 0] }] }] } } },
      { $match: { $expr: { $lte: ['$available', { $ifNull: ['$reorderPoint', 0] }] } } },
      { $lookup: { from: Warehouse.collection.name, localField: 'warehouseId', foreignField: '_id', as: 'warehouse',
        pipeline: [{ $match: { storeId: store._id, active: true } }, { $project: { _id: 1 } }] } },
      { $unwind: '$warehouse' },
      { $group: { _id: '$variantId', available: { $sum: '$available' } } },
      { $lookup: { from: ProductVariant.collection.name, localField: '_id', foreignField: '_id', as: 'variant',
        pipeline: [{ $match: { storeId: store._id } }, { $project: { publicId: 1, title: 1, productId: 1 } }] } },
      { $unwind: '$variant' },
      { $lookup: { from: Product.collection.name, localField: 'variant.productId', foreignField: '_id', as: 'product',
        pipeline: [{ $match: { storeId: store._id, status: { $in: ['published', 'approved', 'submitted'] } } }, { $project: { publicId: 1, title: 1 } }] } },
      { $unwind: '$product' },
      { $limit: 50 },
      { $project: { _id: 0, available: 1, variantPublicId: '$variant.publicId', variantTitle: '$variant.title', productPublicId: '$product.publicId', productTitle: '$product.title' } }]),
    SellerOrder.aggregate([{ $match: { storeId: store._id, createdAt: { $gte: since }, status: { $in: ['confirmed', 'processing', 'ready', 'fulfilled'] } } },
      { $unwind: '$items' }, { $group: { _id: '$items.variantPublicId', quantity: { $sum: '$items.quantity' } } }]),
  ]);
  const salesByVariant = new Map(sales.map(row => [row._id, row.quantity]));
  const products = Array.isArray(catalogue?.products) ? catalogue.products : [];
  const own = products.filter(product => product.seller?.id === store.publicId);
  const locale = request.country?.locale || 'en';
  const restock = restockTips(lowStock, salesByVariant);
  const pricing = pricingTips(own, products, { locale });
  const listing = listingTips(own);
  const tips = [
    ...(prepare ? [{ kind: 'orders', href: '/seller/orders?status=processing', text: `${prepare} ${prepare === 1 ? 'order is' : 'orders are'} paid and waiting for you to prepare. Buyers trust shops that hand over within a day.` }] : []),
    ...restock, ...pricing, ...listing,
    ...(drafts ? [{ kind: 'drafts', href: '/seller/products', text: `You have ${drafts} unfinished ${drafts === 1 ? 'listing' : 'listings'}. Finish ${drafts === 1 ? 'it' : 'them'} so shoppers can find ${drafts === 1 ? 'it' : 'them'}.` }] : []),
    ...(!own.length ? [{ kind: 'first_listing', href: '/seller/products/new', text: 'You have no products live yet. Say "list a product" and I will help you add your first one.' }] : []),
  ].map(({ weight, ...tip }) => tip).slice(0, 8);
  return {
    store: { name: store.name, publicId: store.publicId },
    summary: { prepare, awaiting, lowStock: lowStock.length, live: own.length, drafts },
    tips,
  };
}
