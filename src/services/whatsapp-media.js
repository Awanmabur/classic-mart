import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { assertAiQuota, hybridSearch, recordAiUsage } from './ai.js';
import { describeImage, transcribeAudio, transcriptionConfigured } from './ai-provider.js';
import { scanUpload } from './malware.js';
import { readMediaObjectBuffer } from './object-storage.js';
import { readablePublicCatalogueImage } from './public-catalogue-media.js';
import { visualSearchProducts } from './visual-search.js';

// Voice notes and photos coming in, product pictures going out. Nothing a
// shopper sends is stored: it is read once and forgotten.

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/assets/products');
const PICTURE_DAYS = 25; // WhatsApp keeps an uploaded picture for 30
const PICTURES_KEPT = 1000;
const VISION_OFF = new Set(['AI_PROVIDER_UNAVAILABLE', 'AI_VISION_UNAVAILABLE', 'AI_PROVIDER_ERROR', 'AI_PROVIDER_TIMEOUT', 'AI_QUOTA_EXCEEDED', 'AI_BUDGET_EXCEEDED']);
const sessionHash = request => crypto.createHash('sha256').update(request.session.cartKey).digest('hex');

async function readVoice(service, file, { market, request }) {
  if (!transcriptionConfigured()) return { failed: 'typed_only' };
  const sessionKeyHash = sessionHash(request), usage = { feature: 'whatsapp_voice', country: market.code, sessionKeyHash, toolNames: ['transcribe'] };
  try {
    await assertAiQuota({ sessionKeyHash, country: market.code });
    const { buffer, contentType } = await service.downloadMedia(file.id);
    const spoken = await transcribeAudio({ buffer, contentType });
    await recordAiUsage({ ...usage, provider: spoken.provider, model: spoken.model, inputChars: buffer.length, outputChars: spoken.text.length,
      estimatedCostMicros: spoken.estimatedCostMicros, latencyMs: spoken.latencyMs, outcome: 'success' }).catch(() => {});
    return /[\p{L}\p{N}]/u.test(spoken.text) ? { heard: spoken.text } : { failed: 'voice_failed' };
  } catch (error) {
    logger.warn({ err: error, code: error?.code }, 'WhatsApp voice note could not be read');
    return { failed: 'voice_failed' };
  }
}

// The same photo search the website uses: a vision model names the item, or,
// without one, the photo is compared with the catalogue's own pictures.
async function readPhoto(service, file, { market, request }) {
  try {
    const { buffer } = await service.downloadMedia(file.id);
    await scanUpload(buffer);
    const photo = await sharp(buffer, { failOn: 'warning', limitInputPixels: 25_000_000 }).rotate().resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    const sessionKeyHash = sessionHash(request), started = Date.now();
    try {
      await assertAiQuota({ sessionKeyHash, country: market.code });
      const seen = await describeImage({ dataUrl: `data:image/jpeg;base64,${photo.toString('base64')}`, instructions: 'Name the shopping item in this photo in at most 8 English words: what it is, colour and brand if readable.', country: market.code, role: 'customer' });
      await recordAiUsage({ feature: 'whatsapp_photo', country: market.code, sessionKeyHash, provider: seen.provider, model: seen.model, outputChars: seen.text.length, latencyMs: Date.now() - started, outcome: 'success', toolNames: ['vision'] }).catch(() => {});
      const query = `${file.caption} ${seen.text}`.replace(/\s+/g, ' ').trim().slice(0, 120);
      const { products } = await hybridSearch(market, { query, limit: 8 });
      if (products.length) return { query, products };
    } catch (error) { if (!VISION_OFF.has(error?.code)) throw error; }
    const products = (await visualSearchProducts(market, photo, { limit: 8 })).filter(product => product.stock > 0 && product.currency === market.currency);
    return { query: '', products };
  } catch (error) {
    logger.warn({ err: error, code: error?.code }, 'WhatsApp photo could not be read');
    return { failed: 'photo_failed' };
  }
}

export const readShopperMedia = (service, file, context) => (file.kind === 'voice' ? readVoice : readPhoto)(service, file, context);

async function pictureBytes(url) {
  const { pathname } = new URL(url, env.baseUrl);
  const asset = /^\/assets\/products\/([a-z0-9][a-z0-9_-]*\.(?:svg|jpe?g|png|webp))$/i.exec(decodeURIComponent(pathname));
  if (asset) return path.join(assets, asset[1]);
  const id = /^\/media\/catalogue\/([a-z][a-z0-9_-]{4,99})$/.exec(pathname)?.[1];
  const image = id && await readablePublicCatalogueImage(id);
  return image ? readMediaObjectBuffer(image.media.storageKey) : null;
}

const pictures = new Map();
/**
 * A product picture as WhatsApp needs it: a JPEG it already holds. Gives '' if
 * that is not possible, so the product is still shown, without a picture.
 */
export async function pictureFor(service, url) {
  const known = pictures.get(url);
  if (known && known.until > Date.now()) return known.id;
  try {
    const source = await pictureBytes(url);
    if (!source) return '';
    const jpeg = await sharp(source).resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
    const id = await service.uploadImage(jpeg);
    if (id) pictures.set(url, { id, until: Date.now() + PICTURE_DAYS * 86_400_000 });
    if (pictures.size > PICTURES_KEPT) pictures.delete(pictures.keys().next().value);
    return id;
  } catch (error) {
    logger.warn({ err: error, code: error?.code }, 'Product picture could not be sent to WhatsApp');
    return '';
  }
}
