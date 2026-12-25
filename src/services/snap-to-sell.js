import sharp from 'sharp';
import { AppError } from '../core/errors.js';
import { logger } from '../config/logger.js';
import { visualSearchProducts } from './visual-search.js';
import { productSku, sellerProductOptions } from './seller-products.js';
import { getCountry } from './country.js';
import { configuredModel, describeListing, providerConfigured } from './ai-provider.js';

// A small named palette is enough to tell a seller "this looks blue".
const PALETTE = [
  ['Black', [24, 24, 27]], ['White', [244, 244, 245]], ['Grey', [140, 140, 145]], ['Red', [200, 36, 36]],
  ['Orange', [240, 128, 32]], ['Yellow', [236, 204, 44]], ['Green', [46, 140, 72]], ['Blue', [40, 96, 200]],
  ['Navy', [28, 38, 82]], ['Purple', [122, 64, 160]], ['Pink', [236, 140, 180]], ['Brown', [118, 74, 42]], ['Beige', [216, 196, 156]],
];
const COLOR_WORDS = /\b(black|white|grey|gray|red|orange|yellow|green|blue|navy|purple|pink|brown|beige|silver|gold|cream|maroon|khaki)\b/i;
const STOP_WORDS = new Set(['and', 'for', 'the', 'with', 'of', 'in', 'a', 'an', 'to', 'new', 'best', 'pack', 'set']);

function nearestColor(rgb) {
  let best = PALETTE[0], bestDistance = Infinity;
  for (const entry of PALETTE) {
    const [r, g, b] = entry[1];
    const distance = (rgb[0] - r) ** 2 + (rgb[1] - g) ** 2 + (rgb[2] - b) ** 2;
    if (distance < bestDistance) { best = entry; bestDistance = distance; }
  }
  return best[0];
}

/** The main colour of the item, ignoring a plain background around it. */
export async function dominantColor(buffer) {
  let image;
  try {
    image = await sharp(buffer, { failOn: 'warning', limitInputPixels: 25_000_000 }).rotate().resize(48, 48, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch {
    throw new AppError('This photo could not be read. Take another photo or choose a JPG or PNG.', 422, 'SNAP_IMAGE_INVALID');
  }
  const { data } = image, side = 48;
  const pixel = (x, y) => { const index = (y * side + x) * 3; return [data[index], data[index + 1], data[index + 2]]; };
  const border = [];
  for (let i = 0; i < side; i++) border.push(pixel(i, 0), pixel(i, side - 1), pixel(0, i), pixel(side - 1, i));
  const background = [0, 1, 2].map(channel => border.reduce((sum, rgb) => sum + rgb[channel], 0) / border.length);
  const counts = new Map();
  for (let y = 8; y < side - 8; y++) for (let x = 8; x < side - 8; x++) {
    const rgb = pixel(x, y);
    if (Math.hypot(rgb[0] - background[0], rgb[1] - background[1], rgb[2] - background[2]) < 48) continue;
    const name = nearestColor(rgb);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  if (!counts.size) return nearestColor(pixel(side / 2, side / 2));
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

/** Round a price to something a person would write: 47,300 becomes 47,000. */
export function friendlyPrice(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (amount < 10) return Math.round(amount * 100) / 100;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(amount)) - 1);
  return Math.max(step, Math.round(amount / step) * step);
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function titleCase(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean ? clean[0].toUpperCase() + clean.slice(1) : '';
}

/** Words that several similar listings share, in the order the closest one uses them. */
function sharedWords(titles) {
  const tokenized = titles.map(title => String(title || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  const counts = new Map();
  for (const words of tokenized) for (const word of new Set(words)) counts.set(word, (counts.get(word) || 0) + 1);
  return (tokenized[0] || []).filter(word => word.length > 2 && !STOP_WORDS.has(word) && !COLOR_WORDS.test(word) && counts.get(word) >= 2);
}

/** A name copied from look-alike listings. Used only when no vision model is set up. */
export function suggestTitle({ nearestTitle = '', titles = [], color = '', categoryName = '' }) {
  if (nearestTitle) {
    const base = COLOR_WORDS.test(nearestTitle) && color ? nearestTitle.replace(COLOR_WORDS, color.toLowerCase()) : nearestTitle;
    const shared = sharedWords([nearestTitle, ...titles]);
    // When several listings agree, keep only what they agree on; one match is copied with the colour updated.
    const words = shared.length >= 2 ? `${shared.join(' ')}${color ? ` ${color.toLowerCase()}` : ''}` : base;
    return titleCase(words).slice(0, 180);
  }
  // Without a match there is no honest name to suggest.
  return categoryName ? titleCase(`${color ? `${color} ` : ''}${categoryName.toLowerCase()}`).slice(0, 180) : '';
}

const cleanText = (value, max) => String(value || '').replace(/[^\S\n]+/g, ' ').trim().slice(0, max);
const asPhoto = async buffer => `data:image/jpeg;base64,${(await sharp(buffer).rotate().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer()).toString('base64')}`;

/** What the vision model read from the photos: `off` when none is set up, `failed`, `empty` (no item seen) or `read`. */
async function readWithVision({ buffers, market, categories, describe }) {
  try {
    // Only spend time preparing the photos when a vision model is really set up.
    if (describe === describeListing && !providerConfigured(await configuredModel('vision', { country: market.code, role: 'seller' }))) return { state: 'off' };
    const dataUrls = await Promise.all(buffers.slice(0, 4).map(asPhoto));
    const { listing } = await describe({ dataUrls, categories, country: market.code, role: 'seller' }) || {};
    const title = titleCase(cleanText(listing?.title, 180));
    if (!listing?.itemVisible || title.length < 3) return { state: 'empty' };
    return { state: 'read', title, description: cleanText(listing.description, 5000), category: cleanText(listing.category, 180), brand: cleanText(listing.brand, 120),
      tags: (Array.isArray(listing.tags) ? listing.tags : []).map(tag => cleanText(tag, 40).replace(/,/g, ' ').toLowerCase()).filter(Boolean).slice(0, 8),
      color: titleCase(cleanText(listing.color, 30)), details: Array.isArray(listing.details) ? listing.details : [] };
  } catch (error) {
    if (['AI_PROVIDER_UNAVAILABLE', 'AI_VISION_UNAVAILABLE'].includes(error?.code)) return { state: 'off' };
    logger.warn({ err: error, code: error?.code, providerStatus: error?.details?.providerStatus, providerMessage: error?.details?.providerMessage }, 'Snap to sell could not describe the photo');
    return { state: 'failed' };
  }
}

/** The details the model read, kept only when the category really accepts that value. */
export function attributesFromDetails(category, details) {
  const wanted = new Map();
  for (const field of category?.attributes || []) for (const name of [field.label, field.key]) wanted.set(String(name).toLowerCase(), field);
  const result = {};
  for (const detail of details || []) {
    const field = wanted.get(String(detail?.name || '').trim().toLowerCase()), raw = cleanText(detail?.value, 500);
    if (!field || !raw) continue;
    let value = raw;
    if (field.type === 'select') value = (field.options || []).find(option => option.toLowerCase() === raw.toLowerCase());
    else if (field.type === 'boolean') value = /^(true|yes)$/i.test(raw) ? 'true' : /^(false|no)$/i.test(raw) ? 'false' : '';
    else if (field.type === 'number') value = /^-?\d{1,12}(?:\.\d{1,6})?/.exec(raw.replace(/,/g, ''))?.[0];
    if (value) result[field.key] = value;
  }
  return result;
}

/** Prices of listings that name the same thing in the same category. A look-alike picture alone is not enough. */
function comparablePrices(matches, { title, categoryName }) {
  const words = text => new Set((String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(word => word.length > 2 && !STOP_WORDS.has(word) && !COLOR_WORDS.test(word)));
  const wanted = words(title);
  return matches.filter(product => String(product.categoryName || '').toLowerCase() === categoryName.toLowerCase()
    && [...words(product.name)].filter(word => wanted.has(word)).length >= 2);
}

function priceRange(products) {
  const prices = products.map(product => Number(product.price)).filter(price => Number.isFinite(price) && price > 0);
  return { price: friendlyPrice(median(prices)), range: prices.length ? { low: friendlyPrice(Math.min(...prices)), high: friendlyPrice(Math.max(...prices)) } : null };
}

/**
 * Snap to sell: from photos of one item, suggest a listing the seller then checks and saves.
 * The vision model writes the name, description, category, tags and details from the photos. Only
 * when no model is set up is the listing copied from look-alike products, and the answer says so.
 */
export async function snapToSellSuggestion(request, buffers, { describe = describeListing } = {}) {
  const options = await sellerProductOptions(request);
  const market = request.country?.code === options.store.country ? request.country : await getCountry(options.store.country);
  return suggestListing({ buffers, market, categories: options.categories, brands: options.brands, currency: options.currency, describe });
}

/**
 * The listing suggestion itself, for a market and the categories this seller may use.
 * `source` says where it came from: 'ai', 'catalogue' (copied from similar items) or 'none'.
 * `reason` is 'ai_failed' or 'no_item' when the model wrote nothing.
 */
export async function suggestListing({ buffers, market, categories, brands = [], currency, describe = describeListing }) {
  const color = await dominantColor(buffers[0]);
  const blank = { found: false, source: 'none', reason: '', confidence: 'none', title: '', categoryPublicId: '', categoryName: '', brandPublicId: '', brandName: '', attributes: {},
    price: null, priceRange: null, currency, description: '', tags: '', variantTitle: '', sku: productSku(''), color: '', similar: [] };
  const lookAlikes = () => visualSearchProducts(market, buffers[0], { limit: 12 })
    .then(products => products.filter(product => Number.isFinite(product.visualMatchScore) && product.currency === currency));
  // Look-alikes only add a price range to what the model wrote, so a failure there never costs the seller their listing.
  const [ai, similar] = await Promise.all([readWithVision({ buffers, market, categories, describe }), lookAlikes().then(products => ({ products }), error => ({ error, products: [] }))]);
  if (ai.state === 'failed') return { ...blank, reason: 'ai_failed' };
  if (ai.state === 'empty') return { ...blank, reason: 'no_item' };
  if (ai.state === 'read') {
    const category = categories.find(item => item.name.toLowerCase() === ai.category.toLowerCase()) || null;
    const brand = ai.brand && brands.find(item => item.name.toLowerCase() === ai.brand.toLowerCase()) || null;
    return { ...blank, found: true, source: 'ai', confidence: category ? 'high' : 'low', title: ai.title, description: ai.description, color: ai.color || color, variantTitle: ai.color || 'Standard',
      categoryPublicId: category?.publicId || '', categoryName: category?.name || '', brandPublicId: brand?.publicId || '', brandName: ai.brand,
      attributes: attributesFromDetails(category, ai.details), tags: [...new Set(ai.tags)].join(', '), sku: productSku(ai.title),
      priceRange: category ? priceRange(comparablePrices(similar.products, { title: ai.title, categoryName: category.name })).range : null };
  }
  if (similar.error) throw similar.error;
  return copiedFromSimilar({ blank, color, matches: similar.products, categories });
}

/** Without a vision model: the listing that look-alike products suggest, for the seller to correct. */
function copiedFromSimilar({ blank, color, matches, categories }) {
  const allowed = new Map(categories.map(category => [category.name.toLowerCase(), category]));
  // The category most of the closest products share, weighted by how close they are.
  // Only products about as close as the best one vote, so many weak look-alikes
  // cannot outvote one clear match.
  const distanceOf = product => 1 / product.visualMatchScore - 1;
  const bestDistance = matches.length ? distanceOf(matches[0]) : Infinity;
  const close = matches.slice(0, 8).filter(product => distanceOf(product) <= bestDistance * 1.5 + 0.05);
  const votes = new Map();
  for (const product of close) {
    const category = allowed.get(String(product.categoryName || '').toLowerCase());
    if (!category) continue;
    const vote = votes.get(category.publicId) || { category, weight: 0 };
    vote.weight += product.visualMatchScore;
    votes.set(category.publicId, vote);
  }
  const chosen = [...votes.values()].sort((a, b) => b.weight - a.weight)[0]?.category;
  if (!chosen) return blank;
  const peers = matches.filter(product => String(product.categoryName || '').toLowerCase() === chosen.name.toLowerCase());
  const best = peers[0];
  const title = suggestTitle({ nearestTitle: best?.name || '', titles: peers.slice(1, 5).map(product => product.name), color, categoryName: chosen.name });
  const { price, range } = priceRange(peers);
  const description = [
    `${title}${color && !title.toLowerCase().includes(color.toLowerCase()) ? ` in ${color.toLowerCase()}` : ''}.`,
    `Part of our ${chosen.name.toLowerCase()} range, ready to order today.`,
    '',
    `What you get: 1 x ${title}.`,
  ].join('\n').slice(0, 5000);
  const tags = [...new Set([chosen.name, color, ...sharedWords([title, ...peers.map(product => product.name)]).slice(0, 4)].map(tag => String(tag || '').toLowerCase()).filter(Boolean))].slice(0, 8);
  return { ...blank, found: true, source: 'catalogue', confidence: (best?.visualMatchScore || 0) >= 0.8 ? 'high' : 'low', title, description, color, variantTitle: color || 'Standard',
    categoryPublicId: chosen.publicId, categoryName: chosen.name, price, priceRange: range, tags: tags.join(', '), sku: productSku(chosen.name),
    similar: peers.slice(0, 3).map(product => ({ id: product.id, name: product.name, price: product.price, image: product.image })) };
}
