import crypto from 'node:crypto';
import sharp from 'sharp';
import { AppError } from '../core/errors.js';
import { logger } from '../config/logger.js';
import { visualSearchProducts } from './visual-search.js';
import { sellerProductOptions } from './seller-products.js';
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

export function suggestTitle({ aiTerms = '', nearestTitle = '', titles = [], color = '', categoryName = '' }) {
  const fromAi = String(aiTerms || '').split(/[,\n]/)[0].split(/\s+/).filter(Boolean).slice(0, 8).join(' ');
  if (fromAi.length >= 3) return titleCase(fromAi).slice(0, 180);
  if (nearestTitle) {
    const base = COLOR_WORDS.test(nearestTitle) && color ? nearestTitle.replace(COLOR_WORDS, color.toLowerCase()) : nearestTitle;
    const shared = sharedWords([nearestTitle, ...titles]);
    // When several listings agree, keep only what they agree on; one match is copied with the colour updated.
    const words = shared.length >= 2 ? `${shared.join(' ')}${color ? ` ${color.toLowerCase()}` : ''}` : base;
    return titleCase(words).slice(0, 180);
  }
  // Without a match or a vision model there is no honest name to suggest.
  return categoryName ? titleCase(`${color ? `${color} ` : ''}${categoryName.toLowerCase()}`).slice(0, 180) : '';
}

function skuFor(categoryName) {
  const prefix = String(categoryName || 'ITEM').normalize('NFKD').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'ITM';
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

const cleanText = (value, max) => String(value || '').replace(/[^\S\n]+/g, ' ').trim().slice(0, max);

/** What the vision model says about the photo. Empty when none is set up or it fails, so the seller can carry on. */
async function readWithVision({ buffer, market, categories, describe }) {
  const nothing = { title: '', terms: '', description: '', category: '', tags: [], color: '' };
  try {
    // Only spend time preparing the photo when a vision model is really set up.
    if (describe === describeListing && !providerConfigured(await configuredModel('vision', { country: market.code, role: 'seller' }))) return nothing;
    const photo = await sharp(buffer).rotate().resize(768, 768, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
    const described = await describe({ dataUrl: `data:image/jpeg;base64,${photo.toString('base64')}`, categories: categories.map(category => category.name), country: market.code, role: 'seller' });
    const listing = described?.listing;
    if (!listing) return { ...nothing, terms: described?.text || '' };
    if (!listing.itemVisible) return nothing;
    const title = titleCase(cleanText(listing.title, 180));
    return { title: title.length >= 3 ? title : '', terms: '', description: cleanText(listing.description, 5000), category: cleanText(listing.category, 180),
      tags: (Array.isArray(listing.tags) ? listing.tags : []).map(tag => cleanText(tag, 40).replace(/,/g, ' ')).slice(0, 8), color: titleCase(cleanText(listing.color, 30)) };
  } catch (error) {
    if (!['AI_PROVIDER_UNAVAILABLE', 'AI_VISION_UNAVAILABLE'].includes(error?.code)) logger.warn({ err: error }, 'Snap to sell could not describe the photo');
    return nothing;
  }
}

/**
 * Snap to sell: from one photo, suggest a listing the seller then checks and saves.
 * Matches the photo against this market's catalogue, which also gives the price range.
 * A configured vision model writes the name, description, category and tags, so items
 * nobody sells here yet are filled in too.
 */
export async function snapToSellSuggestion(request, buffer, { describe = describeListing } = {}) {
  const options = await sellerProductOptions(request);
  const market = request.country?.code === options.store.country ? request.country : await getCountry(options.store.country);
  return suggestListing({ buffer, market, categories: options.categories, currency: options.currency, describe });
}

/** The listing suggestion itself, for a market and the categories this seller may use. */
export async function suggestListing({ buffer, market, categories, currency, describe = describeListing }) {
  const measuredColor = await dominantColor(buffer);
  const allowed = new Map(categories.map(category => [category.name.toLowerCase(), category]));
  const matches = (await visualSearchProducts(market, buffer, { limit: 12 }))
    .filter(product => Number.isFinite(product.visualMatchScore) && product.currency === currency);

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
  const ai = await readWithVision({ buffer, market, categories, describe });
  // A model that saw the item beats look-alike pictures; the pictures decide when it has no answer.
  const chosen = allowed.get(ai.category.toLowerCase()) || [...votes.values()].sort((a, b) => b.weight - a.weight)[0]?.category || null;
  const peers = chosen ? matches.filter(product => String(product.categoryName || '').toLowerCase() === chosen.name.toLowerCase()) : [];
  const prices = peers.map(product => Number(product.price)).filter(price => Number.isFinite(price) && price > 0);
  const best = peers[0] || null;

  const color = ai.color || measuredColor;
  const categoryName = chosen?.name || '';
  const title = ai.title || suggestTitle({ aiTerms: ai.terms, nearestTitle: best?.name || '', titles: peers.slice(1, 5).map(product => product.name), color, categoryName });
  const price = friendlyPrice(median(prices));
  const low = prices.length ? friendlyPrice(Math.min(...prices)) : null, high = prices.length ? friendlyPrice(Math.max(...prices)) : null;
  const description = ai.description.length >= 20 ? ai.description : !title ? '' : [
    `${title}${color && !title.toLowerCase().includes(color.toLowerCase()) ? ` in ${color.toLowerCase()}` : ''}.`,
    categoryName ? `Part of our ${categoryName.toLowerCase()} range, ready to order today.` : 'Ready to order today.',
    '',
    `What you get: 1 x ${title}.`,
    'Condition: brand new.',
  ].join('\n').slice(0, 5000);
  const tags = [...new Set([...ai.tags, categoryName, color, ...sharedWords([title, ...peers.map(product => product.name)]).slice(0, 4)].map(tag => String(tag || '').toLowerCase()).filter(Boolean))].slice(0, 8);
  const confidence = !chosen ? 'none' : ai.title ? 'high' : (best?.visualMatchScore || 0) >= 0.8 ? 'high' : 'low';

  return {
    found: Boolean(chosen),
    confidence,
    title,
    categoryPublicId: chosen?.publicId || '',
    categoryName,
    price,
    priceRange: low && high ? { low, high } : null,
    currency,
    description,
    tags: tags.join(', '),
    variantTitle: color || 'Standard',
    sku: skuFor(categoryName),
    color,
    similar: peers.slice(0, 3).map(product => ({ id: product.id, name: product.name, price: product.price, image: product.image })),
  };
}
