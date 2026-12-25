import QRCode from 'qrcode';
import { env } from '../config/env.js';
import { AppError } from '../core/errors.js';
import { CountrySetting } from '../models/index.js';
import { publishedProduct } from './storefront.js';

// Seller share cards: a picture of a published product with its price, the
// shop name and a scan code, sized for WhatsApp Status, TikTok and Facebook.
// The seller's own browser draws the picture (so the words use the fonts and
// language on their screen); this file gives it exactly what shoppers see on
// the public product page, and the scan code for the product link.

export function shareCardLink(product, store) {
  const url = new URL(`/products/${encodeURIComponent(product.publicId)}`, env.baseUrl);
  url.searchParams.set('country', store.country);
  return url.href;
}

export async function shareCardFor(product, store) {
  if (product?.status !== 'published' || store?.status !== 'verified') return null;
  const setting = await CountrySetting.findOne({ code: store.country }).select('code name currency locale').lean();
  const country = { code: store.country, currency: store.currency, locale: setting?.locale || 'en', name: setting?.name || store.country };
  // Only what the public page shows: a product hidden from shoppers gets no card.
  const shown = await publishedProduct(product.publicId, country);
  if (!shown) return null;
  return {
    title: shown.name,
    price: shown.price,
    oldPrice: shown.oldPrice > shown.price ? shown.oldPrice : 0,
    currency: shown.currency,
    locale: country.locale,
    shop: store.name,
    image: shown.images?.[0] || shown.image,
    link: shareCardLink(product, store),
    qr: `/seller/products/${encodeURIComponent(product.publicId)}/share-qr.png`,
  };
}

export async function shareCardQr(product, store) {
  if (product?.status !== 'published') throw new AppError('Publish the product before making a share card.', 409, 'SHARE_CARD_NOT_PUBLISHED');
  return QRCode.toBuffer(shareCardLink(product, store), {
    type: 'png', width: 480, margin: 1, errorCorrectionLevel: 'M',
    color: { dark: '#111827', light: '#ffffff' },
  });
}
