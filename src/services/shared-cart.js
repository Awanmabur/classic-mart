import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { hashToken, randomToken } from '../core/crypto.js';
import { canonicalPhone } from '../core/phone.js';
import { ProductVariant, SharedCart } from '../models/index.js';
import { addCartItem, cartView, getOrCreateCart } from './checkout.js';

// "Ask someone to pay": a shopper turns their cart into a link that a parent,
// partner, employer or friend opens and pays for. The payer's own cart gets the
// items; nothing in the sharer's cart changes, and no account is needed on
// either side.
export const SHARED_CART_TTL_MS = 7 * 24 * 60 * 60_000;

const text = (max) => z.string().trim().max(max).default('');
export const shareCartSchema = z.object({
  requesterName: text(60),
  message: text(280),
  deliverTo: z.object({
    fullName: text(120),
    phone: text(32),
    address: text(240),
    city: text(120),
    note: text(500),
  }).nullish(),
}).strict();

const tokenShape = /^[A-Za-z0-9_-]{24,64}$/;

function cleanRecipient(input, country) {
  if (!input) return null;
  const row = { ...input };
  if (!Object.values(row).some(Boolean)) return null;
  if (row.phone) {
    try { row.phone = canonicalPhone(row.phone, row.phone.startsWith('+') ? undefined : country); }
    catch { throw new AppError('Check the delivery phone number.', 422, 'SHARED_CART_PHONE_INVALID'); }
  }
  return row;
}

export async function shareCart(request, input) {
  const details = shareCartSchema.parse(input || {});
  const cart = await getOrCreateCart(request);
  const view = await cartView(cart);
  if (!view.items.length) throw new AppError('Add something to your cart before asking someone to pay.', 409, 'CART_EMPTY');
  const sellable = new Set(view.items.map(item => item.variantId));
  const ids = await sellableIds(cart, sellable);
  const token = randomToken(24);
  const row = await SharedCart.create({
    publicId: publicId('shc'),
    tokenHash: hashToken(`shared-cart:${token}`),
    country: request.country.code,
    userId: request.user?._id,
    items: ids,
    requesterName: details.requesterName,
    message: details.message,
    deliverTo: cleanRecipient(details.deliverTo, request.country.code),
    expiresAt: new Date(Date.now() + SHARED_CART_TTL_MS),
  });
  return { id: row.publicId, token, path: `/cart/shared/${token}`, expiresAt: row.expiresAt.toISOString(), items: ids.length };
}

/** A WhatsApp or SMS shopper's own cart, opened on the site to pay. */
export async function createChannelCart({ country, items, phone, source }) {
  if (!['whatsapp', 'sms'].includes(source)) throw new AppError('Unknown cart source.', 500, 'SHARED_CART_SOURCE');
  if (!items.length) throw new AppError('Add something to your cart first.', 409, 'CART_EMPTY');
  const token = randomToken(24);
  await SharedCart.create({
    publicId: publicId('shc'),
    tokenHash: hashToken(`shared-cart:${token}`),
    country,
    source,
    items: items.slice(0, 50).map(item => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity })),
    deliverTo: phone ? { phone } : null,
    expiresAt: new Date(Date.now() + SHARED_CART_TTL_MS),
  });
  return { token, path: `/cart/shared/${token}` };
}

// Keeps only lines the cart view still shows as sellable, in cart order.
async function sellableIds(cart, sellable) {
  const variants = await ProductVariant.find({ _id: mongoose.trusted({ $in: cart.items.map(item => item.variantId) }) }).select('_id publicId').lean();
  const publicById = new Map(variants.map(row => [String(row._id), row.publicId]));
  return cart.items
    .filter(item => sellable.has(publicById.get(String(item.variantId))))
    .map(item => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity }));
}

async function findShared(token) {
  if (!tokenShape.test(String(token || ''))) throw new AppError('This shared cart link is not valid.', 404, 'SHARED_CART_NOT_FOUND');
  const row = await SharedCart.findOne({ tokenHash: hashToken(`shared-cart:${token}`), expiresAt: mongoose.trusted({ $gt: new Date() }) });
  if (!row) throw new AppError('This shared cart has expired or the link is wrong. Ask for a new link.', 404, 'SHARED_CART_NOT_FOUND');
  return row;
}

function publicRecipient(row) {
  const to = row.deliverTo;
  if (!to || !Object.values(to.toObject?.() || to).some(Boolean)) return null;
  return { fullName: to.fullName || '', city: to.city || '' };
}

export async function sharedCartPage(request, token) {
  const row = await findShared(token);
  await SharedCart.updateOne({ _id: row._id }, { $inc: { openCount: 1 } });
  const view = await cartView({ items: row.items, country: row.country, promotionCodes: [], publicId: row.publicId });
  return {
    id: row.publicId,
    source: row.source || 'share',
    country: row.country,
    sameCountry: row.country === request.country.code,
    requesterName: row.requesterName,
    message: row.message,
    deliverTo: publicRecipient(row),
    expiresAt: row.expiresAt.toISOString(),
    items: view.items.map(item => ({ name: item.name, variant: item.variant, quantity: item.quantity, priceMinor: item.priceMinor, currency: item.currency, image: item.image, available: item.available })),
    totals: view.totals,
  };
}

// Adds the shared items to the payer's own cart. Lines that sold out or were
// unpublished since are reported, not silently dropped.
export async function claimSharedCart(request, token) {
  const row = await findShared(token);
  if (row.country !== request.country.code) {
    throw new AppError(`This cart was made for the ${row.country} store. Switch your country to ${row.country} to pay for it.`, 409, 'SHARED_CART_COUNTRY');
  }
  const view = await cartView({ items: row.items, country: row.country, promotionCodes: [], publicId: row.publicId });
  const added = [];
  const skipped = [];
  for (const item of view.items) {
    try {
      await addCartItem(request, { productId: item.productId, variantId: item.variantId, quantity: Math.min(item.quantity, Math.max(1, item.available)) });
      added.push(item.name);
    } catch (error) {
      skipped.push({ name: item.name, reason: error.message || 'Unavailable' });
    }
  }
  const missing = row.items.length - view.items.length;
  for (let index = 0; index < missing; index += 1) skipped.push({ name: 'An item', reason: 'It is no longer for sale.' });
  if (!added.length) throw new AppError('None of these items can be bought right now.', 409, 'SHARED_CART_UNAVAILABLE');
  await SharedCart.updateOne({ _id: row._id }, { $inc: { claimCount: 1 } });
  const to = row.deliverTo?.toObject?.() || row.deliverTo || null;
  return {
    added,
    skipped,
    requesterName: row.requesterName,
    source: row.source || 'share',
    deliverTo: to && Object.values(to).some(Boolean) ? { fullName: to.fullName, phone: to.phone, address: to.address, city: to.city, note: to.note } : null,
  };
}
