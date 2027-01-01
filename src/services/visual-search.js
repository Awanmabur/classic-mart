import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { Product, ProductMedia } from '../models/index.js';
import { getStorefront } from './storefront.js';
import { readMediaObjectBuffer } from './object-storage.js';
import { AppError } from '../core/errors.js';
import { env } from '../config/env.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const signatureCache = new Map();
const MAX_CANDIDATES = 120;
const SIGNATURE_CONCURRENCY = 8;

// A photo is described by its shape (a small greyscale layout of the item with
// plain borders trimmed away, so framing and padding matter less) and by its
// colours (a coarse colour histogram, so lighting and small turns matter less).
const LAYOUT_SIDE = 12;
async function signature(input) {
  let prepared;
  try {
    prepared = await sharp(input, { failOn: 'warning', limitInputPixels: 25_000_000 })
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize(256, 256, { fit: 'inside' })
      .png()
      .toBuffer();
  } catch {
    throw new AppError('The selected file is not a valid product image.', 422, 'VISUAL_SEARCH_IMAGE_INVALID');
  }
  try {
    const trimmed = await sharp(prepared).trim({ threshold: 30 }).png().toBuffer({ resolveWithObject: true });
    if (trimmed.info.width >= 24 && trimmed.info.height >= 24) prepared = trimmed.data;
  } catch {
    // A photo with no plain border to trim is used as it is.
  }
  const layout = [...await sharp(prepared).resize(LAYOUT_SIDE, LAYOUT_SIDE, { fit: 'fill' }).greyscale().raw().toBuffer()];
  const mean = layout.reduce((sum, value) => sum + value, 0) / layout.length;
  const spread = Math.sqrt(layout.reduce((sum, value) => sum + (value - mean) ** 2, 0) / layout.length) || 1;
  const colour = await sharp(prepared).resize(48, 48, { fit: 'inside' }).removeAlpha().raw().toBuffer();
  const histogram = new Array(64).fill(0);
  let pixels = 0;
  for (let index = 0; index + 2 < colour.length; index += 3) {
    histogram[(colour[index] >> 6) * 16 + (colour[index + 1] >> 6) * 4 + (colour[index + 2] >> 6)] += 1;
    pixels += 1;
  }
  return { layout: layout.map((value) => (value - mean) / spread), histogram: histogram.map((value) => value / Math.max(1, pixels)) };
}

function distance(left, right) {
  if (!left?.layout?.length || left.layout.length !== right?.layout?.length || left.histogram?.length !== right?.histogram?.length) return Number.POSITIVE_INFINITY;
  let shape = 0;
  for (let index = 0; index < left.layout.length; index += 1) shape += (left.layout[index] - right.layout[index]) ** 2;
  let shared = 0;
  for (let index = 0; index < left.histogram.length; index += 1) shared += Math.min(left.histogram[index], right.histogram[index]);
  // Both halves run from 0 (same) to about 1 (unlike).
  return 0.5 * (Math.sqrt(shape / left.layout.length) / 2) + 0.5 * (1 - shared);
}

async function mediaInput(media) {
  if (media.source === 'seed_asset' && env.mediaStorageDriver !== 'r2') {
    const safeName = path.basename(String(media.originalName || ''));
    return path.join(root, 'public', 'assets', 'products', safeName);
  }
  return readMediaObjectBuffer(media.thumbnailStorageKey || media.storageKey);
}

async function mediaSignature(media) {
  const cacheKey = `${media.publicId}:${media.updatedAt?.getTime?.() || 0}:${media.sizeBytes || 0}`;
  if (signatureCache.has(cacheKey)) return signatureCache.get(cacheKey);
  const computed = await signature(await mediaInput(media));
  signatureCache.set(cacheKey, computed);
  if (signatureCache.size > 600) signatureCache.delete(signatureCache.keys().next().value);
  return computed;
}

export async function visualSearchProducts(country, imageBuffer, { limit = 16 } = {}) {
  const querySignature = await signature(imageBuffer);
  const productRows = await Product.find({ status: 'published', countries: country.code })
    .select('_id publicId')
    .sort({ publishedAt: -1, _id: -1 })
    .limit(MAX_CANDIDATES)
    .lean();
  if (!productRows.length) return [];

  const mediaRows = await ProductMedia.find({
    productId: { $in: productRows.map((product) => product._id) },
    status: { $in: ['ready', 'approved'] },
  })
    .select('+storageKey +thumbnailStorageKey publicId productId source originalName sizeBytes position updatedAt')
    .sort({ productId: 1, position: 1, createdAt: 1 })
    .lean();

  const primaryMedia = new Map();
  for (const media of mediaRows) {
    const key = String(media.productId);
    if (!primaryMedia.has(key)) primaryMedia.set(key, media);
  }

  // Read candidate images several at a time. One at a time, a cold cache
  // waited on up to 120 storage reads in sequence before answering.
  const candidates = productRows
    .map((product) => ({ product, media: primaryMedia.get(String(product._id)) }))
    .filter((item) => item.media);
  const scored = [];
  let next = 0;
  async function worker() {
    while (next < candidates.length) {
      const { product, media } = candidates[next++];
      try {
        const candidate = await mediaSignature(media);
        scored.push({ id: product.publicId, score: distance(querySignature, candidate) });
      } catch {
        // Skip media that is missing or no longer decodable without failing the whole search.
      }
    }
  }
  const [catalogue] = await Promise.all([
    getStorefront(country),
    ...Array.from({ length: Math.min(SIGNATURE_CONCURRENCY, candidates.length) }, worker),
  ]);
  const byId = new Map((catalogue.products || []).map((product) => [product.id, product]));
  const ranked = scored
    .filter((item) => Number.isFinite(item.score) && byId.has(item.id))
    .sort((a, b) => a.score - b.score)
    .slice(0, Math.max(1, Math.min(40, Number(limit) || 16)))
    .map((item) => ({ ...byId.get(item.id), visualMatchScore: Number((1 / (1 + item.score)).toFixed(4)) }));

  return ranked.length ? ranked : (catalogue.products || []).slice(0, Math.max(1, Math.min(40, Number(limit) || 16)));
}
