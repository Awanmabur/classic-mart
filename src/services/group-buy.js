import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { hashToken, randomToken } from '../core/crypto.js';
import { publicId } from '../core/ids.js';
import { decryptSensitive, encryptSensitive } from '../core/sensitive.js';
import { Coupon, GroupBuy, GroupDeal, Notification, Product, ProductMedia, ProductVariant, SellerPromotion, WebPushSubscription } from '../models/index.js';
import { writeAudit } from './audit.js';
import { addCartItem, applyCartPromotionCode } from './checkout.js';
import { publicProductImageUrl } from './product-media-url.js';
import { lockSellerGrowthStore } from './seller-growth-pages.js';
import { sellerOperationsAccess } from './seller-operations-access.js';
import { endpointKey, queueWebPush } from './web-push.js';

// Group buy: friends join one group to unlock a lower price the seller set.
// Nobody pays to join. When the group fills, each member gets a one-time
// code for one item at the group price, valid for 48 hours, and buys with
// the normal checkout. If the group does not fill in time, nothing happens.

const PRICE_WINDOW_MS = 48 * 60 * 60_000;
const OPEN_GROUPS_SHOWN = 3;

async function transaction(work) {
  const session = await mongoose.startSession();
  try { let result; await session.withTransaction(async () => { result = await work(session); }); return result; }
  finally { await session.endSession(); }
}

function money(minor, currency) {
  const zero = ['UGX', 'RWF', 'BIF', 'KMF', 'DJF', 'GNF', 'XAF', 'XOF', 'JPY', 'KRW'].includes(currency);
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'UGX', maximumFractionDigits: zero ? 0 : 2 }).format(zero ? minor : minor / 100); }
  catch { return `${currency} ${minor}`; }
}

/** The product's lowest active price: the group price is measured against it. */
async function cheapestVariant(productId, currency, session = null) {
  const query = ProductVariant.findOne({ productId, currency, active: true }).sort({ priceMinor: 1, _id: 1 }).select('publicId priceMinor minimumPriceMinor title');
  return (session ? query.session(session) : query).lean();
}

// ---------- Seller ----------
const dealSchema = z.object({
  productPublicId: z.string().trim().regex(/^[a-z][a-z0-9_-]{4,99}$/),
  groupPriceMinor: z.coerce.number().int().min(1).max(2_000_000_000),
  groupSize: z.coerce.number().int().min(2).max(20),
  windowHours: z.coerce.number().int().refine(value => [24, 48, 72].includes(value), 'Choose 24, 48 or 72 hours.'),
}).passthrough();

export async function sellerGroupDeals(store) {
  const [deals, products] = await Promise.all([
    GroupDeal.find({ storeId: store._id }).sort({ status: 1, createdAt: -1 }).limit(50).lean(),
    Product.find({ storeId: store._id, countries: store.country, status: { $in: ['approved', 'published'] } }).select('_id publicId title').sort({ title: 1, _id: 1 }).limit(200).lean(),
  ]);
  const variants = products.length ? await ProductVariant.find({ storeId: store._id, productId: { $in: products.map(row => row._id) }, currency: store.currency, active: true })
    .select('productId priceMinor minimumPriceMinor').lean() : [];
  const options = products.flatMap(product => {
    const own = variants.filter(row => String(row.productId) === String(product._id)).sort((a, b) => a.priceMinor - b.priceMinor);
    return own.length ? [{ productPublicId: product.publicId, title: product.title, priceMinor: own[0].priceMinor, minimumPriceMinor: Number(own[0].minimumPriceMinor || 0) }] : [];
  });
  return {
    groupDeals: deals.map(row => ({ publicId: row.publicId, version: row.__v || 0, title: row.title, productPublicId: row.productPublicId, groupPriceMinor: row.groupPriceMinor,
      groupSize: row.groupSize, windowHours: row.windowHours, status: row.status, groupsStarted: row.groupsStarted, groupsCompleted: row.groupsCompleted, currency: row.currency })),
    groupDealOptions: options,
  };
}

export async function createGroupDeal(request, raw) {
  const input = dealSchema.parse(raw || {});
  try {
    return await transaction(async session => {
      const store = await lockSellerGrowthStore(request, 'growth', session);
      const product = await Product.findOne({ publicId: input.productPublicId, storeId: store._id, countries: store.country, status: { $in: ['approved', 'published'] } }).select('_id publicId title').session(session).lean();
      if (!product) throw new AppError('Choose an approved product from your store.', 422, 'GROUP_DEAL_PRODUCT_INVALID');
      const variant = await cheapestVariant(product._id, store.currency, session);
      if (!variant) throw new AppError('This product needs an active option in your store currency.', 422, 'GROUP_DEAL_PRODUCT_INVALID');
      if (input.groupPriceMinor >= variant.priceMinor) throw new AppError(`The group price must be lower than the current price (${money(variant.priceMinor, store.currency)}).`, 422, 'GROUP_DEAL_PRICE_INVALID');
      if (input.groupPriceMinor < Number(variant.minimumPriceMinor || 0)) throw new AppError(`The group price cannot go below this product's minimum selling price (${money(variant.minimumPriceMinor, store.currency)}).`, 409, 'MINIMUM_PRICE_VIOLATION');
      const [deal] = await GroupDeal.create([{ publicId: publicId('gdl'), storeId: store._id, storePublicId: store.publicId, country: store.country, currency: store.currency,
        productId: product._id, productPublicId: product.publicId, title: product.title, groupPriceMinor: input.groupPriceMinor, groupSize: input.groupSize,
        windowHours: input.windowHours, createdByUserId: request.user._id }], { session });
      await writeAudit(request, 'seller.group_deal.created', { targetType: 'group_deal', targetPublicId: deal.publicId, country: store.country, session,
        metadata: { productPublicId: product.publicId, groupPriceMinor: input.groupPriceMinor, groupSize: input.groupSize } });
      return deal;
    });
  } catch (error) {
    if (error?.code === 11000) throw new AppError('This product already has a group price. End it before making a new one.', 409, 'GROUP_DEAL_EXISTS');
    throw error;
  }
}

export async function updateGroupDealStatus(request, id, raw) {
  const input = z.object({ status: z.enum(['active', 'paused', 'ended']), version: z.coerce.number().int().min(0) }).parse(raw || {});
  return transaction(async session => {
    const store = await lockSellerGrowthStore(request, 'growth', session);
    const deal = await GroupDeal.findOne({ publicId: String(id || ''), storeId: store._id }).session(session);
    if (!deal) throw new AppError('Group price not found.', 404, 'GROUP_DEAL_NOT_FOUND');
    if (deal.__v !== input.version) throw new AppError('This group price changed. Refresh the page before updating it.', 409, 'GROUP_DEAL_VERSION_CONFLICT');
    if (deal.status === 'ended' || deal.status === input.status) throw new AppError('This change is not available. Refresh the page.', 409, 'GROUP_DEAL_STATUS_CONFLICT');
    if (input.status === 'active') {
      const variant = await cheapestVariant(deal.productId, deal.currency, session);
      if (!variant || deal.groupPriceMinor >= variant.priceMinor || deal.groupPriceMinor < Number(variant.minimumPriceMinor || 0)) throw new AppError('The product price changed: end this group price and make a new one.', 409, 'GROUP_DEAL_PRICE_INVALID');
    }
    deal.status = input.status;
    await deal.save({ session });
    // Ending stops groups still filling; members of full groups keep their price.
    if (input.status === 'ended') await GroupBuy.updateMany({ dealId: deal._id, status: 'open' }, { $set: { status: 'cancelled' } }, { session });
    await writeAudit(request, 'seller.group_deal.status', { targetType: 'group_deal', targetPublicId: deal.publicId, country: store.country, session, metadata: { status: input.status } });
    return deal;
  });
}

export async function sellerGroupDealsPage(request) {
  const { store } = await sellerOperationsAccess(request, 'growth');
  return sellerGroupDeals(store);
}

// ---------- Shoppers ----------
const memberSchema = z.object({
  name: z.string().trim().min(1).max(40),
  // This browser's phone-alert address, when alerts are on.
  device: z.string().trim().url().max(1000).optional(),
}).passthrough();

// Who this shopper is for group purposes: the account, or this browser.
// Reading a page never creates a browser key; joining does.
// Who a shopper is in a group: their account, or this browser while they shop
// as a guest. Someone who joins as a guest and then signs in is still a member.
function memberKeys(request, { create = true } = {}) {
  const keys = [];
  if (request.user?._id) keys.push(hashToken(`group-member:user:${request.user._id}`));
  if (!request.session?.groupMemberKey && create && !keys.length && request.session) request.session.groupMemberKey = randomToken(24);
  if (typeof request.session?.groupMemberKey === 'string' && request.session.groupMemberKey) keys.push(hashToken(`group-member:guest:${request.session.groupMemberKey}`));
  return keys;
}
const isMember = (member, keys) => keys.includes(member.key);
const firstName = value => String(value || '').trim().split(/\s+/)[0].slice(0, 40) || 'Friend';

async function liveDeal(productPublicId, country, session = null) {
  const query = GroupDeal.findOne({ productPublicId, country, status: 'active' });
  const deal = await (session ? query.session(session) : query).lean();
  if (!deal) return null;
  const variant = await cheapestVariant(deal.productId, deal.currency, session);
  if (!variant || variant.priceMinor <= deal.groupPriceMinor) return null;
  const productQuery = Product.exists({ _id: deal.productId, status: 'published', countries: country });
  if (!await (session ? productQuery.session(session) : productQuery)) return null;
  return { deal, variant };
}

async function deviceFor(device, session) {
  if (!device) return null;
  const row = await WebPushSubscription.findOne({ endpointHash: endpointKey(device), status: 'active' }).select('_id').session(session).lean();
  return row?._id || null;
}

function groupSummary(group, now = Date.now()) {
  return { token: group.token, leader: group.members[0]?.name || 'Friend', joined: group.members.length, spotsLeft: Math.max(0, group.groupSize - group.members.length),
    expiresAt: group.expiresAt, minutesLeft: Math.max(0, Math.round((new Date(group.expiresAt).getTime() - now) / 60_000)) };
}

/** The group price box on a product: the offer, groups still filling, and the shopper's own group. */
export async function productGroupOffer(request, productPublicId) {
  const found = await liveDeal(String(productPublicId || ''), request.country.code);
  if (!found) return { offer: null, groups: [], mine: null };
  const { deal, variant } = found;
  const keys = memberKeys(request, { create: false }), now = new Date();
  const [open, mine] = await Promise.all([
    GroupBuy.find({ dealId: deal._id, status: 'open', expiresAt: { $gt: now } }).sort({ expiresAt: 1 }).limit(20).lean(),
    keys.length ? GroupBuy.findOne({ dealId: deal._id, 'members.key': { $in: keys }, $or: [{ status: 'open', expiresAt: { $gt: now } }, { status: 'complete', priceUntil: { $gt: now } }] }).lean() : null,
  ]);
  const groups = open.filter(group => !group.members.some(member => isMember(member, keys)))
    .sort((a, b) => (a.groupSize - a.members.length) - (b.groupSize - b.members.length)).slice(0, OPEN_GROUPS_SHOWN).map(group => groupSummary(group, now.getTime()));
  return {
    offer: { id: deal.publicId, groupPriceMinor: deal.groupPriceMinor, regularPriceMinor: variant.priceMinor, currency: deal.currency, groupSize: deal.groupSize,
      windowHours: deal.windowHours, savingPercent: Math.round((1 - deal.groupPriceMinor / variant.priceMinor) * 100) },
    groups, mine: mine ? { token: mine.token, status: mine.status, joined: mine.members.length, groupSize: mine.groupSize } : null,
  };
}

export async function startGroupBuy(request, raw) {
  const input = memberSchema.extend({ productId: z.string().trim().regex(/^[a-z][a-z0-9_-]{4,99}$/) }).parse(raw || {});
  const keys = memberKeys(request);
  return transaction(async session => {
    const found = await liveDeal(input.productId, request.country.code, session);
    if (!found) throw new AppError('This product has no group price right now.', 404, 'GROUP_DEAL_NOT_FOUND');
    const { deal, variant } = found;
    const now = new Date();
    const existing = await GroupBuy.findOne({ dealId: deal._id, status: 'open', expiresAt: { $gt: now }, 'members.key': { $in: keys } }).select('token').session(session).lean();
    if (existing) return { token: existing.token, existing: true };
    const [group] = await GroupBuy.create([{ publicId: publicId('gby'), token: randomToken(9), dealId: deal._id, storePublicId: deal.storePublicId, productId: deal.productId,
      productPublicId: deal.productPublicId, country: deal.country, currency: deal.currency, title: deal.title, groupPriceMinor: deal.groupPriceMinor,
      regularPriceMinor: variant.priceMinor, groupSize: deal.groupSize, expiresAt: new Date(now.getTime() + deal.windowHours * 60 * 60_000),
      members: [{ key: keys[0], userId: request.user?._id || null, name: firstName(input.name), pushSubscriptionId: await deviceFor(input.device, session) }] }], { session });
    await GroupDeal.updateOne({ _id: deal._id }, { $inc: { groupsStarted: 1 } }, { session });
    return { token: group.token };
  });
}

async function issueMemberCodes(group, deal, session) {
  const now = new Date(), priceUntil = new Date(now.getTime() + PRICE_WINDOW_MS);
  const discountMinor = group.regularPriceMinor - group.groupPriceMinor;
  for (const member of group.members) {
    let code = '';
    for (let attempt = 0; attempt < 5 && !code; attempt += 1) {
      const candidate = `GB${crypto.randomBytes(8).toString('base64url').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10)}`;
      if (candidate.length >= 10 && !await SellerPromotion.exists({ code: candidate }).session(session) && !await Coupon.exists({ code: candidate }).session(session)) code = candidate;
    }
    if (!code) throw new AppError('The group price could not be issued. Try again.', 503, 'GROUP_BUY_CODE_UNAVAILABLE');
    const [promotion] = await SellerPromotion.create([{ publicId: publicId('spr'), storeId: deal.storeId, storePublicId: deal.storePublicId, country: deal.country, currency: deal.currency,
      type: 'voucher', name: `Group price · ${group.title}`.slice(0, 140), code, productPublicIds: [group.productPublicId], fixedDiscountMinor: discountMinor,
      minQuantity: 1, minSubtotalMinor: 0, disclosureText: '', startsAt: now, endsAt: priceUntil, status: 'active', createdByUserId: deal.createdByUserId,
      maxRedemptions: 1, groupBuyPublicId: group.publicId }], { session });
    member.promotionId = promotion._id;
    member.codeEncrypted = encryptSensitive(code);
  }
  group.status = 'complete'; group.completedAt = now; group.priceUntil = priceUntil;
  await GroupDeal.updateOne({ _id: deal._id }, { $inc: { groupsCompleted: 1 } }, { session });
  // Tell everyone: an in-app notice for accounts, and an alert to phones that asked.
  const title = 'Your group is complete', body = `${group.title} is now ${money(group.groupPriceMinor, group.currency)} for you for 48 hours. Tap to buy.`, href = `/group/${group.token}`;
  for (const member of group.members) {
    if (member.userId) {
      await Notification.create([{ publicId: publicId('ntf'), userId: member.userId, country: group.country, type: 'group_buy.complete', title, body, href, importance: 'high' }], { session });
    }
    await queueWebPush({ userId: member.userId, subscriptionId: member.pushSubscriptionId, category: 'orders', title, body, url: href, tag: `group-${group.publicId}`.slice(0, 32) }, { session });
  }
}

// Two friends can tap Join at the same moment: the second simply tries again.
async function retryingVersion(work) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await work(); } catch (error) {
      if (error?.name !== 'VersionError' || attempt >= 3) throw error;
    }
  }
}

export async function joinGroupBuy(request, token, raw) {
  const input = memberSchema.parse(raw || {});
  const keys = memberKeys(request);
  return retryingVersion(() => transaction(async session => {
    const group = await GroupBuy.findOne({ token: String(token || '') }).session(session);
    if (!group) throw new AppError('This group link does not work. Ask your friend for a new one.', 404, 'GROUP_BUY_NOT_FOUND');
    if (group.members.some(member => isMember(member, keys))) return { token: group.token, status: group.status };
    if (group.status !== 'open' || group.expiresAt <= new Date()) throw new AppError(group.status === 'complete' ? 'This group is already full. Start your own group on the product.' : 'This group has closed. Start your own group on the product.', 409, 'GROUP_BUY_CLOSED');
    if (group.country !== request.country.code) throw new AppError(`This group is for the ${group.country} store. Switch your country to join.`, 409, 'GROUP_BUY_COUNTRY');
    const deal = await GroupDeal.findOne({ _id: group.dealId, status: 'active' }).session(session);
    if (!deal) throw new AppError('The seller has paused this group price.', 409, 'GROUP_BUY_CLOSED');
    if (await GroupBuy.exists({ dealId: deal._id, status: 'open', 'members.key': { $in: keys }, _id: { $ne: group._id } }).session(session)) {
      throw new AppError('You are already in another group for this product.', 409, 'GROUP_BUY_ALREADY_MEMBER');
    }
    group.members.push({ key: keys[0], userId: request.user?._id || null, name: firstName(input.name), pushSubscriptionId: await deviceFor(input.device, session) });
    if (group.members.length >= group.groupSize) await issueMemberCodes(group, deal, session);
    await group.save({ session });
    return { token: group.token, status: group.status };
  }));
}

/** The group page: who joined, time left, and the member's own price once it is full. */
export async function groupBuyView(request, token) {
  const group = await GroupBuy.findOne({ token: String(token || '') }).lean();
  if (!group) throw new AppError('This group link does not work. Ask your friend for a new one.', 404, 'GROUP_BUY_NOT_FOUND');
  const keys = memberKeys(request, { create: false }), now = new Date();
  const me = group.members.find(member => isMember(member, keys)) || null;
  const [media, promotion] = await Promise.all([
    ProductMedia.findOne({ productId: group.productId, status: 'approved' }).sort({ position: 1, createdAt: 1 }).lean(),
    me?.promotionId ? SellerPromotion.findById(me.promotionId).select('redemptionCount maxRedemptions status endsAt').lean() : null,
  ]);
  const open = group.status === 'open' && group.expiresAt > now;
  return {
    token: group.token, title: group.title, productPublicId: group.productPublicId, image: publicProductImageUrl(media, false),
    groupPriceMinor: group.groupPriceMinor, regularPriceMinor: group.regularPriceMinor, currency: group.currency, groupSize: group.groupSize,
    joined: group.members.length, names: group.members.map(member => member.name), status: open ? 'open' : group.status === 'open' ? 'expired' : group.status,
    expiresAt: group.expiresAt, priceUntil: group.priceUntil || null, country: group.country,
    member: Boolean(me),
    canBuy: Boolean(me && group.status === 'complete' && group.priceUntil > now && promotion?.status === 'active' && Number(promotion.redemptionCount || 0) < Number(promotion.maxRedemptions || 1)),
    used: Boolean(promotion && Number(promotion.redemptionCount || 0) >= Number(promotion.maxRedemptions || 1)),
  };
}

/** Puts the item in the member's cart with their one-time group price applied. */
export async function claimGroupPrice(request, token) {
  const group = await GroupBuy.findOne({ token: String(token || '') }).select('+members.codeEncrypted').lean();
  if (!group) throw new AppError('This group link does not work.', 404, 'GROUP_BUY_NOT_FOUND');
  const keys = memberKeys(request, { create: false });
  const me = group.members.find(member => isMember(member, keys)) || null;
  if (!me) throw new AppError('Only members of this group get its price.', 403, 'GROUP_BUY_NOT_MEMBER');
  if (group.status !== 'complete' || !me.promotionId) throw new AppError('The group price unlocks when the group is full.', 409, 'GROUP_BUY_NOT_COMPLETE');
  if (group.priceUntil <= new Date()) throw new AppError('The 48 hours for this group price have passed.', 409, 'GROUP_BUY_PRICE_EXPIRED');
  if (group.country !== request.country.code) throw new AppError(`This group price is for the ${group.country} store. Switch your country to buy.`, 409, 'GROUP_BUY_COUNTRY');
  const promotion = await SellerPromotion.findById(me.promotionId).select('redemptionCount maxRedemptions status').lean();
  if (!promotion || promotion.status !== 'active' || Number(promotion.redemptionCount || 0) >= Number(promotion.maxRedemptions || 1)) throw new AppError('You have already used your group price.', 409, 'GROUP_BUY_PRICE_USED');
  const variant = await cheapestVariant(group.productId, group.currency);
  if (!variant) throw new AppError('This product is no longer for sale.', 409, 'GROUP_BUY_PRODUCT_UNAVAILABLE');
  await addCartItem(request, { productId: group.productPublicId, variantId: variant.publicId, quantity: 1 });
  const cart = await applyCartPromotionCode(request, decryptSensitive(me.codeEncrypted));
  return { checkout: '/checkout', cart };
}

/** Maintenance: groups that did not fill in time simply close. */
export async function expireGroupBuys({ now = new Date() } = {}) {
  const result = await GroupBuy.updateMany({ status: 'open', expiresAt: { $lte: now } }, { $set: { status: 'expired' } });
  return { expired: result.modifiedCount || 0 };
}
