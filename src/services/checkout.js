import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { currentTraceFields } from '../core/trace.js';
import { grantTrackedOrder, orderAccessQuery } from './order-access.js';
import { orderDisplayStatus, syncLegacyOrderStatus } from './order-state.js';
import { promotionQuote } from './seller-growth.js';
import { countryCouponQuote, reserveCountryCoupons } from './country-coupons.js';
import { publicProductImageUrl } from './product-media-url.js';
import { allocateSellerLineSettlement } from './money.js';
import { fulfillableStockAvailability, hasPublicProductApproval } from './storefront.js';
import { currentCustomerAccess } from './customer-access.js';
import { normalizedCheckoutContact } from './checkout-contact.js';
import { assertGiftCheckout, createGiftForOrder } from './gifts.js';
import { quoteCheckoutBenefits, allocateRewardGoodsMinor } from './checkout-benefits.js';
import { reserveOrderReward, releaseOrderReward } from './customer-rewards.js';
import { sharedDeliveryQuote, sharedRunNeighbours, shownNeighbours } from './shared-delivery.js';
import {
  Brand,
  BusinessInvoice,
  Cart,
  Category,
  CountrySetting,
  CustomerAddress,
  CustomerReward,
  Coupon,
  DeliveryOffer,
  InventoryMovement,
  InventoryReservation,
  Order,
  Parcel,
  PaymentIntent,
  PickupPoint,
  Product,
  ProductMedia,
  ProductVariant,
  PurchaseOrder,
  SellerOrder,
  SellerShipment,
  SellerPromotion,
  Shipment,
  ShippingZone,
  StockItem,
  Store,
  Warehouse,
  WarehouseTask,
  WarehouseWave,
} from '../models/index.js';

const RESERVATION_MS = 15 * 60 * 1000;

// A snapshot read alone does not conflict with a later catalogue withdrawal.
// Taking an actual write on each source makes MongoDB retry the whole checkout
// against that edit, without invalidating the seller's optimistic UI version.
async function fenceCheckoutSource(Model, row, session, predicate = {}, code = 'CART_CHANGED') {
  if (!session) return;
  const result = await Model.updateOne({ _id: row._id, ...predicate },
    { $inc: { checkoutReadRevision: 1 } }, { session, timestamps: false });
  if (result.modifiedCount !== 1) throw new AppError('A checkout source changed. Review checkout again.', 409, code);
}

function currencyFactor(currency) {
  return ['UGX', 'RWF'].includes(currency) ? 1 : 100;
}

function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

async function deliveryQuote({ countryCode, currency, city, method, subtotalMinor, pickupPointId, paymentMethod, forceFreeShipping = false, shared = false, session = null }) {
  const setting = await CountrySetting.findOne({ code: countryCode, active: true }).session(session).lean();
  if (!setting) throw new AppError('Checkout is unavailable in this country.', 409, 'COUNTRY_UNAVAILABLE');
  if (setting.currency !== currency) throw new AppError('Cart currency does not match the selected country.', 409, 'CURRENCY_CONFLICT');
  if (paymentMethod !== 'wallet' && !setting.payments?.[paymentMethod]) throw new AppError('That payment method is not enabled in this country.', 409, 'PAYMENT_METHOD_UNAVAILABLE');
  const deliveryEnabled = method === 'standard' ? setting.delivery?.standardEnabled !== false : method === 'express' ? setting.delivery?.expressEnabled !== false : setting.delivery?.pickupEnabled !== false;
  if (!deliveryEnabled) throw new AppError('That delivery method is disabled in this country.', 409, 'DELIVERY_METHOD_UNAVAILABLE');

  let shippingMinor = 0;
  let zone = null;
  let pickupPoint = null;
  let slaHours = 0;
  let sharedDelivery = null;
  if (method === 'pickup') {
    if (!pickupPointId) throw new AppError('Choose a pickup point.', 422, 'PICKUP_POINT_REQUIRED');
    pickupPoint = await PickupPoint.findOne({ publicId: pickupPointId, country: countryCode, active: true }).session(session).lean();
    if (!pickupPoint) throw new AppError('The selected pickup point is unavailable.', 409, 'PICKUP_POINT_UNAVAILABLE');
    // A neighbourhood shop holds parcels, not cash.
    if (pickupPoint.kind === 'agent' && (pickupPoint.agent?.status !== 'approved' || paymentMethod === 'cod')) {
      throw new AppError(pickupPoint.agent?.status !== 'approved' ? 'The selected pickup point is unavailable.' : 'Pay with mobile money or card to collect from a neighbourhood shop.', 409, pickupPoint.agent?.status !== 'approved' ? 'PICKUP_POINT_UNAVAILABLE' : 'PICKUP_AGENT_COD_UNAVAILABLE');
    }
  } else {
    const cityName = String(city || '').trim();
    if (!cityName) throw new AppError('Enter the delivery city before reviewing checkout.', 422, 'DELIVERY_CITY_REQUIRED');
    zone = await ShippingZone.findOne(mongoose.trusted({
      country: countryCode,
      active: true,
      cities: { $elemMatch: { $regex: `^${escapeRegex(cityName)}$`, $options: 'i' } },
    })).session(session).lean();
    if (!zone) throw new AppError('Delivery is not configured for that city yet.', 409, 'DELIVERY_AREA_UNAVAILABLE');
    if (zone.currency !== currency) throw new AppError('Delivery currency does not match the cart.', 409, 'DELIVERY_CURRENCY_CONFLICT');
    shippingMinor = method === 'express' ? Number(zone.expressFeeMinor || 0) : Number(zone.standardFeeMinor || 0);
    slaHours = method === 'express' ? Number(zone.expressSlaHours || 0) : Number(zone.standardSlaHours || 0);
    if (method === 'standard' && ((setting.freeStandardShippingThresholdMinor > 0 && subtotalMinor >= setting.freeStandardShippingThresholdMinor) || forceFreeShipping)) shippingMinor = 0;
    // Shared delivery with neighbours: the lower fee and the day of the
    // shared trip. Where standard delivery already costs no more (free
    // delivery), the shopper keeps the usual delivery instead.
    if (method === 'standard' && shared) {
      sharedDelivery = sharedDeliveryQuote({ zone, timeZone: setting.timeZone, standardFeeMinor: shippingMinor });
      if (sharedDelivery) { shippingMinor = sharedDelivery.feeMinor; slaHours = sharedDelivery.slaHours; }
    }
  }
  const taxableMinor = Math.max(0, subtotalMinor + shippingMinor);
  const taxMinor = Number(BigInt(taxableMinor) * BigInt(setting.taxBps || 0) / 10000n);
  await fenceCheckoutSource(CountrySetting, setting, session, { code: countryCode, active: true, currency }, 'CHECKOUT_TOTAL_CHANGED');
  if (zone) await fenceCheckoutSource(ShippingZone, zone, session, { country: countryCode, active: true, currency }, 'CHECKOUT_TOTAL_CHANGED');
  if (pickupPoint) await fenceCheckoutSource(PickupPoint, pickupPoint, session, { country: countryCode, active: true }, 'CHECKOUT_TOTAL_CHANGED');
  return {
    shippingMinor,
    taxMinor,
    zonePublicId: zone?.publicId || '',
    pickupPointPublicId: pickupPoint?.publicId || '',
    pickupPoint: pickupPoint ? { id: pickupPoint.publicId, name: pickupPoint.name, city: pickupPoint.city, address: pickupPoint.address, openingHours: pickupPoint.openingHours, agent: pickupPoint.kind === 'agent' } : null,
    slaHours,
    sharedDelivery: sharedDelivery ? { runDate: sharedDelivery.runDate, feeMinor: sharedDelivery.feeMinor, standardFeeMinor: sharedDelivery.standardFeeMinor } : null,
    policy: { returnWindowDays: setting.returnWindowDays ?? 30, policyVersion: setting.policyVersion || '2026-07', platformFeeBps: Number(setting.platformFeeBps || 0), taxBps: Number(setting.taxBps || 0) },
  };
}

export async function checkoutOptions(request, city = '') {
  const setting = await CountrySetting.findOne({ code: request.country.code, active: true }).lean();
  if (!setting) throw new AppError('Checkout is unavailable in this country.', 409, 'COUNTRY_UNAVAILABLE');
  const pickupPoints = await PickupPoint.find({ country: request.country.code, active: true }).sort({ city: 1, name: 1 }).lean();
  const zones = await ShippingZone.find({ country: request.country.code, active: true }).sort({ name: 1 }).lean();
  const normalizedCity = String(city || '').trim().toLowerCase();
  // The shared trip for the shopper's town, when the area runs one.
  let sharedDelivery = null;
  const sharedZone = normalizedCity && setting.delivery?.standardEnabled !== false
    ? zones.find(zone => zone.currency === setting.currency && zone.cities.some(value => value.toLowerCase() === normalizedCity)) : null;
  const sharedQuote = sharedZone ? sharedDeliveryQuote({ zone: sharedZone, timeZone: setting.timeZone, standardFeeMinor: Number(sharedZone.standardFeeMinor || 0) }) : null;
  if (sharedQuote) {
    const neighbours = await sharedRunNeighbours({ country: request.country.code, zonePublicId: sharedZone.publicId, runDate: sharedQuote.runDate });
    sharedDelivery = { zone: sharedZone.name, runDate: sharedQuote.runDate, feeMinor: sharedQuote.feeMinor, standardFeeMinor: sharedQuote.standardFeeMinor, neighbours: shownNeighbours(neighbours) };
  }
  return {
    country: request.country.code,
    currency: setting.currency,
    payments: { ...setting.payments, wallet: Boolean(request.user) },
    freeStandardShippingThresholdMinor: setting.freeStandardShippingThresholdMinor,
    pickupPoints: pickupPoints.filter(point => point.kind !== 'agent' || point.agent?.status === 'approved').map(point => ({ id: point.publicId, name: point.name, city: point.city, address: point.address, openingHours: point.openingHours, agent: point.kind === 'agent' })),
    zones: zones.map(zone => ({ id: zone.publicId, name: zone.name, cities: zone.cities, standardFeeMinor: zone.standardFeeMinor, expressFeeMinor: zone.expressFeeMinor, standardSlaHours: zone.standardSlaHours, expressSlaHours: zone.expressSlaHours, matchesCity: normalizedCity ? zone.cities.some(value => value.toLowerCase() === normalizedCity) : false })),
    sharedDelivery,
  };
}

function sessionKey(request) {
  if (request.user?._id) {
    const accountKey = `account:${request.user._id}:${request.country.code}`;
    if (request.session.cartKey && request.session.cartKey !== accountKey && !request.session.cartKey.startsWith('account:')) request.session.cartMergeKey = request.session.cartKey;
    request.session.cartKey = accountKey;
  }
  if (!request.session.cartKey) request.session.cartKey = crypto.randomUUID();
  return request.session.cartKey;
}

// A session whose cart has already been reconciled (created, country-checked
// and, for an account, merged with its guest cart) needs only one indexed read.
// The transaction below runs only when there is something to create or merge.
async function reconciledCart(request, key) {
  const accountId = request.user?._id;
  if (accountId && (request.session.cartReconciledKey !== key || request.session.cartMergeKey)) return null;
  const current = await Cart.findOne({ sessionKey: key });
  if (!current || current.country !== request.country.code) return null;
  if (current.userId ? !(accountId && current.userId.equals(accountId)) : Boolean(accountId)) return null;
  return current;
}

export async function getOrCreateCart(request) {
  const key = sessionKey(request);
  const existing = await reconciledCart(request, key);
  if (existing) return existing;
  const session = await mongoose.startSession();
  try {
    let cart;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        cart = await session.withTransaction(async () => {
          let current = await Cart.findOne({ sessionKey: key }).session(session);
          if (current?.userId && (!request.user || !current.userId.equals(request.user._id))) {
            throw new AppError('This cart belongs to another account.', 403, 'CART_FORBIDDEN');
          }
          if (!current) {
            [current] = await Cart.create([{ publicId: publicId('crt'), sessionKey: key, userId: request.user?._id, country: request.country.code, items: [] }], { session });
          }
          let changed = false;
          if (current.country !== request.country.code) {
            current.country = request.country.code;
            current.items = [];
            current.promotionCodes = [];
            changed = true;
          }
          if (request.user?._id) {
            const sources = [{ userId: request.user._id }];
            if (request.session.cartMergeKey) sources.push({ sessionKey: request.session.cartMergeKey, userId: null });
            const accountCarts = await Cart.find(mongoose.trusted({ $or: sources, country: request.country.code, sessionKey: { $ne: key } })).session(session);
            for (const sourceCart of accountCarts) {
              for (const source of sourceCart.items) {
                const target = current.items.find(item => item.variantId.equals(source.variantId));
                if (target) target.quantity = Math.min(99, target.quantity + source.quantity);
                else current.items.push({ productId: source.productId, variantId: source.variantId, quantity: source.quantity });
              }
              current.promotionCodes = [...new Set([...(current.promotionCodes || []), ...(sourceCart.promotionCodes || [])])].slice(0, 10);
              changed = true;
            }
            if (!current.userId) { current.userId = request.user._id; changed = true; }
            if (changed) await current.save({ session });
            // Saving the merged cart and deleting its sources must commit together.
            if (accountCarts.length) await Cart.deleteMany({ _id: { $in: accountCarts.map(source => source._id) } }).session(session);
          } else if (changed) await current.save({ session });
          return current;
        });
        break;
      } catch (error) {
        if (error.code !== 11000 || !error.keyPattern?.sessionKey || attempt === 2) throw error;
      }
    }
    cart.$session(null);
    delete request.session.cartMergeKey;
    if (request.user?._id) request.session.cartReconciledKey = key;
    return cart;
  } finally { await session.endSession(); }
}

async function purchasableContext(product, countryCode, { session = null } = {}) {
  if (!product || product.status !== 'published' || !product.countries?.includes(countryCode)) return null;
  const queries = [
    () => Store.findOne({ _id: product.storeId, status: 'verified', country: countryCode }).session(session).lean(),
    () => Category.findOne({ _id: product.categoryId, active: true, $or: [{ countries: mongoose.trusted({ $size: 0 }) }, { countries: countryCode }] }).session(session).lean(),
    () => product.brandId ? Brand.findOne({ _id: product.brandId, status: 'approved' }).session(session).lean() : null,
    () => CountrySetting.findOne({ code: countryCode, active: true }).session(session).lean(),
  ];
  // MongoDB does not support concurrent operations within a single transaction.
  const rows = [];
  if (session) { for (const query of queries) rows.push(await query()); }
  else rows.push(...await Promise.all(queries.map((query) => query())));
  const [store, category, brand, setting] = rows;
  if (!store || !category || !setting || store.currency !== setting.currency || (product.brandId && !brand)
    || !hasPublicProductApproval(product, category, store)) return null;
  return { store, category, brand, currency: setting.currency };
}

function matchesSellableVariant(variant, product, context) {
  return variant?.active === true && String(variant.productId) === String(product._id)
    && String(variant.storeId) === String(context.store._id) && variant.currency === context.currency
    && Number.isSafeInteger(variant.priceMinor) && variant.priceMinor > 0;
}

async function resolveSellable(productPublicId, variantPublicId, countryCode) {
  const product = await Product.findOne({
    publicId: productPublicId,
    status: 'published',
    countries: countryCode,
  }).lean();
  if (!product) throw new AppError('Product is unavailable.', 404, 'PRODUCT_UNAVAILABLE');

  // A named variant does not depend on the store context, so read it and its
  // stock while the context is checked. matchesSellableVariant still requires
  // the variant's currency to match the country before it can be sold.
  const namedVariant = variantPublicId
    ? ProductVariant.findOne({ publicId: variantPublicId, productId: product._id, storeId: product.storeId, active: true }).lean().exec()
    : null;
  const namedStock = namedVariant?.then((row) => row ? fulfillableStockAvailability([row], countryCode) : []);
  namedStock?.catch(() => {});
  const context = await purchasableContext(product, countryCode);
  if (!context) throw new AppError('Product is unavailable.', 404, 'PRODUCT_UNAVAILABLE');

  const variant = namedVariant
    ? await namedVariant
    : await ProductVariant.findOne({ productId: product._id, storeId: product.storeId, currency: context.currency, active: true }).sort({ priceMinor: 1, _id: 1 }).lean();
  if (!matchesSellableVariant(variant, product, context)) throw new AppError('No sellable variant is available.', 409, 'VARIANT_UNAVAILABLE');

  const stock = namedStock ? await namedStock : await fulfillableStockAvailability([variant], countryCode);
  return { product, variant, available: stock[0]?.available || 0 };
}

export async function addCartItem(request, { productId, variantId, quantity }) {
  // The cart and the product are independent reads: wait for both together.
  const [cartResult, sellableResult] = await Promise.allSettled([
    getOrCreateCart(request),
    resolveSellable(productId, variantId, request.country.code),
  ]);
  if (cartResult.status === 'rejected') throw cartResult.reason;
  if (sellableResult.status === 'rejected') throw sellableResult.reason;
  let cart = cartResult.value;
  const sellable = sellableResult.value;
  const requested = Math.max(1, Math.min(99, Number(quantity) || 1));
  let available = sellable.available;
  // Quick successive adds from one shopper can race on the cart version.
  // Re-read and apply the add again instead of failing the click.
  for (let attempt = 0; ; attempt++) {
    const existing = cart.items.find(item => item.variantId.equals(sellable.variant._id));
    const nextQuantity = Number(existing?.quantity || 0) + requested;
    available = await recoverCheckoutAvailability(sellable.variant, request.country.code, nextQuantity, available);
    if (available <= 0) throw new AppError('This item is out of stock.', 409, 'OUT_OF_STOCK');
    if (nextQuantity > 99) throw new AppError('A cart option can contain at most 99 items.', 422, 'CART_QUANTITY_LIMIT');
    if (nextQuantity > available) {
      throw new AppError(`Only ${available} item(s) are available for this option.`, 409, 'INSUFFICIENT_STOCK');
    }
    if (existing) existing.quantity = nextQuantity;
    else cart.items.push({ productId: sellable.product._id, variantId: sellable.variant._id, quantity: requested });
    try {
      await cart.save();
      break;
    } catch (error) {
      if (error?.name !== 'VersionError' || attempt >= 2) throw error;
      cart = await getOrCreateCart(request);
    }
  }
  return cartView(cart);
}

export async function setCartItemQuantity(request, variantPublicId, quantity) {
  const cart = await getOrCreateCart(request);
  const variant = await ProductVariant.findOne({ publicId: variantPublicId, active: true }).lean();
  if (!variant) throw new AppError('Cart item is unavailable.', 404, 'CART_ITEM_NOT_FOUND');
  const item = cart.items.find(entry => entry.variantId.equals(variant._id));
  if (!item) throw new AppError('Cart item was not found.', 404, 'CART_ITEM_NOT_FOUND');
  if (quantity <= 0) cart.items = cart.items.filter(entry => !entry.variantId.equals(variant._id));
  else {
    const product = await Product.findById(item.productId).lean();
    const context = await purchasableContext(product, request.country.code);
    if (!context || !matchesSellableVariant(variant, product, context)) throw new AppError('Cart item is unavailable.', 409, 'CART_CHANGED');
    const stock = await fulfillableStockAvailability([variant], request.country.code);
    const available = await recoverCheckoutAvailability(variant, request.country.code, quantity, stock[0]?.available || 0);
    if (quantity > available) throw new AppError(`Only ${available} item(s) are available.`, 409, 'INSUFFICIENT_STOCK');
    item.quantity = Math.min(quantity, 99);
  }
  await cart.save();
  return cartView(cart);
}

export async function removeCartItem(request, variantPublicId) {
  const cart = await getOrCreateCart(request);
  const variant = await ProductVariant.findOne({ publicId: variantPublicId }).lean();
  if (variant) cart.items = cart.items.filter(entry => !entry.variantId.equals(variant._id));
  await cart.save();
  return cartView(cart);
}


export async function applyCartPromotionCode(request, code) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) throw new AppError('Enter a promotion code.', 422, 'PROMOTION_CODE_REQUIRED');
  const now = new Date();
  const promotion = await SellerPromotion.findOne({
    code: normalized, type: 'voucher', status: 'active', country: request.country.code,
    startsAt: { $lte: now }, $or: [{ endsAt: null }, { endsAt: { $exists: false } }, { endsAt: { $gt: now } }],
  }).lean();
  const coupon = await Coupon.findOne({ code: normalized, status: 'active', country: request.country.code, currency: request.country.currency, startsAt: { $lte: now }, $or: [{ endsAt: null }, { endsAt: { $gt: now } }] }).lean();
  if (promotion && coupon) throw new AppError('This code conflicts with another offer. Contact support.', 409, 'COUPON_CODE_AMBIGUOUS');
  if (coupon && (coupon.perUserLimit || coupon.firstOrderOnly || coupon.eligibleRoles.length) && !request.user) throw new AppError('Sign in to use this account coupon.', 401, 'COUPON_AUTH_REQUIRED');
  if (!promotion && !coupon) throw new AppError('Promotion code not found.', 404, 'SELLER_PROMOTION_NOT_FOUND');
  const cart = await getOrCreateCart(request);
  if (!cart.promotionCodes.includes(normalized)) cart.promotionCodes.push(normalized);
  await cart.save();
  return cartView(cart);
}
export async function removeCartPromotionCode(request, code) {
  const normalized = String(code || '').trim().toUpperCase();
  const cart = await getOrCreateCart(request);
  cart.promotionCodes = (cart.promotionCodes || []).filter((value) => value !== normalized);
  await cart.save();
  return cartView(cart);
}

export async function clearCart(request) {
  const cart = await getOrCreateCart(request);
  cart.items = [];
  await cart.save();
  return cartView(cart);
}

export async function cartView(cart, { recoverExpired = false } = {}) {
  const cartItems = Array.from(cart.items || []);
  const variantIds = cartItems.map((item) => item.variantId);
  const productIds = cartItems.map((item) => item.productId);
  const [variants, products, media, setting] = await Promise.all([
    variantIds.length ? ProductVariant.find({ _id: mongoose.trusted({ $in: variantIds }), active: true }).lean() : [],
    productIds.length ? Product.find({ _id: mongoose.trusted({ $in: productIds }), status: 'published', countries: cart.country }).lean() : [],
    productIds.length ? ProductMedia.find({ productId: mongoose.trusted({ $in: productIds }), status: 'approved' }).sort({ productId: 1, position: 1, createdAt: 1 }).lean() : [],
    CountrySetting.findOne({ code: cart.country, active: true }).lean(),
  ]);
  const storeIds = [...new Set(products.map((row) => String(row.storeId)))].map((id) => new mongoose.Types.ObjectId(id));
  const categoryIds = [...new Set(products.map((row) => String(row.categoryId)))].map((id) => new mongoose.Types.ObjectId(id));
  const brandIds = [...new Set(products.map((row) => row.brandId && String(row.brandId)).filter(Boolean))].map((id) => new mongoose.Types.ObjectId(id));
  const [stores, categories, brands, stock] = await Promise.all([
    storeIds.length ? Store.find({ _id: mongoose.trusted({ $in: storeIds }), status: 'verified', country: cart.country, currency: setting?.currency }).lean() : [],
    categoryIds.length ? Category.find({ _id: mongoose.trusted({ $in: categoryIds }), active: true, $or: [{ countries: mongoose.trusted({ $size: 0 }) }, { countries: cart.country }] }).lean() : [],
    brandIds.length ? Brand.find({ _id: mongoose.trusted({ $in: brandIds }), status: 'approved' }).lean() : [],
    fulfillableStockAvailability(variants, cart.country),
  ]);
  const variantById = new Map(variants.map((row) => [String(row._id), row]));
  const productById = new Map(products.map((row) => [String(row._id), row]));
  const storeById = new Map(stores.map((row) => [String(row._id), row]));
  const categoryById = new Map(categories.map((row) => [String(row._id), row]));
  const brandById = new Map(brands.map((row) => [String(row._id), row]));
  const mediaByProduct = new Map();
  for (const row of media) if (!mediaByProduct.has(String(row.productId))) mediaByProduct.set(String(row.productId), row);
  const stockByVariant = new Map(stock.map((row) => [String(row._id), Math.max(0, Number(row.available || 0))]));

  const rows = [];
  for (const item of cartItems) {
    const variant = variantById.get(String(item.variantId));
    const product = productById.get(String(item.productId));
    if (!variant || !product) continue;
    const store = storeById.get(String(product.storeId));
    const category = categoryById.get(String(product.categoryId));
    if (!setting || !store || !category || (product.brandId && !brandById.has(String(product.brandId)))
      || !hasPublicProductApproval(product, category, store)
      || !matchesSellableVariant(variant, product, { store, currency: setting.currency })) continue;
    const productMedia = mediaByProduct.get(String(product._id));
    const currentAvailability = stockByVariant.get(String(variant._id)) || 0;
    const available = recoverExpired
      ? await recoverCheckoutAvailability(variant, cart.country, item.quantity, currentAvailability)
      : currentAvailability;
    rows.push({
      productId: product.publicId,
      variantId: variant.publicId,
      storeId: store.publicId,
      name: product.title,
      variant: variant.title,
      sku: variant.sku,
      quantity: item.quantity,
      priceMinor: variant.priceMinor,
      minimumPriceMinor: Number(variant.minimumPriceMinor || 0),
      price: variant.priceMinor / currencyFactor(variant.currency),
      currency: variant.currency,
      available,
      image: publicProductImageUrl(productMedia, true),
    });
  }
  const currencies = new Set(rows.map((row) => row.currency));
  if (currencies.size > 1) throw new AppError('Cart contains mixed currencies. Remove out-of-country items and try again.', 409, 'CART_CURRENCY_CONFLICT');
  const currency = rows[0]?.currency || setting?.currency || (cart.country === 'UG' ? 'UGX' : 'USD');
  const subtotalMinor = rows.reduce((sum, item) => sum + item.priceMinor * item.quantity, 0);
  const promotions = await countryCouponQuote({ rows, country: cart.country, currency, codes: cart.promotionCodes || [], userId: cart.userId, base: await promotionQuote({ rows, country: cart.country, codes: cart.promotionCodes || [] }) });
  const discountMinor = Math.min(subtotalMinor, promotions.discountMinor);
  return {
    id: cart.publicId,
    version: Number(cart.__v || 0),
    items: rows,
    promotionCodes: [...(cart.promotionCodes || [])],
    promotions: promotions.applications,
    totals: { subtotalMinor, shippingMinor: 0, discountMinor, taxMinor: 0, totalMinor: Math.max(0, subtotalMinor - discountMinor), currency },
  };
}

async function expireReservation(reservationId, cutoff, session) {
  const current = await InventoryReservation.findOne({
    _id: reservationId, status: 'active', expiresAt: mongoose.trusted({ $lte: cutoff }),
  }).session(session);
  if (!current) return 0;
  const stock = await StockItem.updateOne(
    mongoose.trusted({ _id: current.stockItemId, reserved: mongoose.trusted({ $gte: current.quantity }) }),
    { $inc: { reserved: -current.quantity, __v: 1 } },
    { session },
  );
  current.status = 'expired';
  current.releasedAt = new Date();
  await current.save({ session });
  const order = await Order.findOne({ status: 'pending_payment', reservationExpiresAt: mongoose.trusted({ $lte: cutoff }), 'items.reservationPublicId': current.publicId }).session(session);
  if (order) {
    order.status = 'expired';
    order.paymentState = 'failed';
    order.timeline.push({ type: 'reservation.expired', message: 'Payment was not verified before the stock reservation expired.' });
    await order.save({ session });
    await releaseOrderReward(order, session);
    await SellerOrder.updateMany({ orderId: order._id, status: 'pending_payment' }, { $set: { status: 'expired' }, $push: { timeline: { type: 'reservation.expired', message: 'Marketplace order expired before payment verification.' } } }, { session });
    if (order.businessInvoiceId) {
      await BusinessInvoice.updateOne(
        { _id: order.businessInvoiceId, status: 'awaiting_payment' },
        { $set: { status: 'void' }, $push: { timeline: { type: 'payment.expired', message: 'Invoice voided because the reserved stock expired before verified payment.' } } },
        { session },
      );
      const po = order.purchaseOrderId ? await PurchaseOrder.findOneAndUpdate(
        { _id: order.purchaseOrderId, status: 'payment_pending' },
        { $set: { status: 'expired' }, $push: { timeline: { type: 'payment.expired', message: 'Purchase order expired before verified Pesapal payment.' } } },
        { session, returnDocument: 'after' },
      ) : null;
      if (po) {
        const { releaseClosedExpiredBusinessCommitment, syncProcurementStatus } = await import('./business-fulfillment.js');
        await releaseClosedExpiredBusinessCommitment(po._id, session);
        if (po.procurementRequestId) await syncProcurementStatus(po.procurementRequestId, session);
      }
    }
  }
  return stock.modifiedCount ? current.quantity : 0;
}

export async function releaseExpiredReservations() {
  const cutoff = new Date();
  const expired = await InventoryReservation.find({
    status: 'active', expiresAt: mongoose.trusted({ $lte: cutoff }),
  }).select('_id').lean().limit(200);
  for (const reservation of expired) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => expireReservation(reservation._id, cutoff, session));
    } finally {
      await session.endSession();
    }
  }
}

// Release holds only when one eligible warehouse can meet this cart line.
// Inspect at most the missing units' worth of reservations at each warehouse.
async function reclaimCheckoutStock({ variantId, storeId, warehouseIds, quantity }, session) {
  if (!warehouseIds.length) return false;
  const stockRows = await StockItem.find({
    variantId, storeId, warehouseId: mongoose.trusted({ $in: warehouseIds }),
  }).select('onHand reserved damaged quarantined').session(session).lean();
  const cutoff = new Date();
  for (const stock of stockRows) {
    if (![stock.onHand, stock.reserved, stock.damaged, stock.quarantined].every(Number.isSafeInteger)) continue;
    const available = stock.onHand - stock.reserved - stock.damaged - stock.quarantined;
    if (available < 0) continue;
    const missing = quantity - available;
    if (missing <= 0) return true;
    if (!Number.isSafeInteger(missing) || missing > stock.reserved) continue;

    const expired = await InventoryReservation.find({
      stockItemId: stock._id, variantId, storeId, status: 'active', expiresAt: mongoose.trusted({ $lte: cutoff }),
    }).select('_id quantity').sort({ expiresAt: 1 }).session(session).lean().limit(missing);
    if (expired.reduce((total, row) => total + row.quantity, 0) < missing) continue;
    let released = 0;
    for (const reservation of expired) {
      released += await expireReservation(reservation._id, cutoff, session);
      if (released >= missing) return true;
    }
  }
  return false;
}

async function recoverCheckoutAvailability(variant, countryCode, quantity, available) {
  if (quantity <= available || quantity > 99) return available;
  const warehouses = await Warehouse.find({ storeId: variant.storeId, country: countryCode, active: true }).select('_id').lean();
  if (!warehouses.length) return available;

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(() => reclaimCheckoutStock({
      variantId: variant._id, storeId: variant.storeId, warehouseIds: warehouses.map(warehouse => warehouse._id), quantity,
    }, session));
  } finally {
    await session.endSession();
  }
  const stock = await fulfillableStockAvailability([variant], countryCode);
  return stock[0]?.available || 0;
}

async function reclaimCheckoutReward(request, rewardPublicId, currency, session) {
  if (!rewardPublicId) return;
  const cutoff = new Date();
  const reward = await CustomerReward.findOne({
    publicId: rewardPublicId, userId: request.user._id, country: request.country.code, currency,
    status: 'reserved', expiresAt: mongoose.trusted({ $gt: cutoff }),
  }).select('orderPublicId').session(session).lean();
  if (!reward?.orderPublicId) return;

  // The selected reward can be held by an expired order for a different SKU.
  // Only that order's hold can make the reward available to this checkout.
  const expire = async transaction => {
    const order = await Order.findOne({
      publicId: reward.orderPublicId, userId: request.user._id, country: request.country.code,
      'totals.currency': currency, 'fundingSnapshot.rewardPublicId': rewardPublicId,
      status: 'pending_payment', reservationExpiresAt: mongoose.trusted({ $lte: cutoff }),
    }).select('items.reservationPublicId').session(transaction).lean();
    if (!order) return;
    const reservation = await InventoryReservation.findOne({
      publicId: mongoose.trusted({ $in: order.items.map(item => item.reservationPublicId) }),
      status: 'active', expiresAt: mongoose.trusted({ $lte: cutoff }),
    }).select('_id').session(transaction).lean();
    if (reservation) await expireReservation(reservation._id, cutoff, transaction);
  };
  if (session) return expire(session);
  const transaction = await mongoose.startSession();
  try { await transaction.withTransaction(() => expire(transaction)); }
  finally { await transaction.endSession(); }
}

const reviewDigest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function validateCheckoutAddress(request, input, session = null) {
  if (!input.addressPublicId) return;
  if (!request.user?._id) throw new AppError('Saved addresses need an account. Enter the delivery address instead.', 401, 'ADDRESS_AUTH_REQUIRED');
  const address = await CustomerAddress.findOne({ publicId: input.addressPublicId, userId: request.user._id,
    country: request.country.code, archivedAt: null }).session(session).lean();
  if (!address || !Number.isSafeInteger(input.addressVersion) || input.addressVersion !== Number(address.__v || 0)) {
    throw new AppError('The saved address changed. Choose it again before reviewing.', 409, 'CHECKOUT_ADDRESS_CHANGED');
  }
  const contact = normalizedCheckoutContact({ ...address, email: input.contact.email }, request.country);
  if (reviewDigest(contact) !== reviewDigest(input.contact)) throw new AppError('The saved address and delivery details differ. Choose the address again or enter a new address.', 409, 'CHECKOUT_ADDRESS_CHANGED');
  if (session) {
    const result = await CustomerAddress.updateOne({ _id: address._id, userId: request.user._id, archivedAt: null,
      __v: Number(address.__v || 0) }, { $inc: { __v: 1 } }, { session });
    if (result.modifiedCount !== 1) throw new AppError('The saved address changed. Review again.', 409, 'CHECKOUT_ADDRESS_CHANGED');
  }
}

function reviewedCart(rows, country, promotionCodes) {
  return { country, promotionCodes: [...(promotionCodes || [])].sort(), items: rows.map(row => ({
    productId: row.productPublicId || row.productId, variantId: row.variantPublicId || row.variantId,
    storeId: row.storePublicId || row.storeId, quantity: row.quantity,
    priceMinor: row.unitPriceMinor ?? row.priceMinor, currency: row.currency,
  })).sort((a, b) => `${a.storeId}:${a.variantId}`.localeCompare(`${b.storeId}:${b.variantId}`)) };
}

function promotionLineDiscounts(items, storePublicId, promo) {
  const total = Math.min(items.reduce((sum, row) => sum + row.lineTotalMinor, 0), Number(promo.storeDiscounts?.[storePublicId] || 0));
  if (!promo.couponReservations?.length) return allocateSellerLineSettlement(items, { discountMinor: total }).map(row => row.discountMinor);
  const countryPart = items.reduce((sum, row) => sum + Number(promo.countryLineDiscounts?.[`${storePublicId}:${row.variantPublicId}`] || 0), 0);
  return allocateSellerLineSettlement(items, { discountMinor: total - countryPart })
    .map(row => row.discountMinor + Number(promo.countryLineDiscounts?.[`${storePublicId}:${row.variantPublicId}`] || 0));
}

async function checkoutPricing(request, input, rows, promotionCodes, session = null) {
  const subtotalMinor = rows.reduce((sum, row) => sum + row.priceMinor * row.quantity, 0), currency = rows[0].currency;
  const promo = await countryCouponQuote({ rows, country: request.country.code, currency, codes: promotionCodes || [], userId: request.user?._id, session,
    base: await promotionQuote({ rows, country: request.country.code, codes: promotionCodes || [], session }) });
  const quote = await deliveryQuote({ countryCode: request.country.code, currency, city: input.contact.city,
    method: input.deliveryMethod, subtotalMinor: subtotalMinor - promo.discountMinor, pickupPointId: input.pickupPointId,
    paymentMethod: input.paymentMethod, forceFreeShipping: promo.freeShipping, shared: input.sharedDelivery === true, session });
  const lineDiscounts = new Map();
  for (const storeId of new Set(rows.map(row => row.storeId))) {
    const items = rows.filter(row => row.storeId === storeId).map(row => ({ ...row, storePublicId: row.storeId,
      variantPublicId: row.variantId, lineTotalMinor: row.priceMinor * row.quantity }));
    promotionLineDiscounts(items, storeId, promo).forEach((amount, index) => lineDiscounts.set(items[index].variantPublicId, amount));
  }
  const lines = rows.map(row => ({ ...row, lineTotalMinor: row.priceMinor * row.quantity,
    customerPaidMinor: row.priceMinor * row.quantity - lineDiscounts.get(row.variantId) }));
  const maximumGoodsDiscountMinor = lines.reduce((sum, row) => sum + Math.max(0, row.customerPaidMinor - row.quantity), 0);
  await reclaimCheckoutReward(request, input.rewardPublicId, currency, session);
  const benefits = await quoteCheckoutBenefits({ user: request.user, country: request.country.code, currency,
    subtotalMinor: subtotalMinor - promo.discountMinor, shippingMinor: quote.shippingMinor, deliveryMethod: input.deliveryMethod,
    rewardPublicId: input.rewardPublicId || '', goodsCashFloorMinor: rows.reduce((sum, row) => sum + row.quantity, 0),
    maximumGoodsDiscountMinor, session });
  const funding = allocateRewardGoodsMinor(benefits.fundingSnapshot.rewardGoodsMinor, lines);
  const lineFunding = new Map(rows.map((row, index) => [row.variantId, funding[index]]));
  const shippingMinor = quote.shippingMinor - benefits.fundingSnapshot.rewardShippingMinor - benefits.fundingSnapshot.clubShippingMinor;
  const discountMinor = promo.discountMinor + benefits.fundingSnapshot.rewardGoodsMinor;
  // Platform rewards pay part of the consideration. They do not reduce the
  // seller-promotion-adjusted goods or gross delivery amount subject to tax.
  const taxMinor = quote.taxMinor;
  const totals = { subtotalMinor, shippingMinor, discountMinor, taxMinor, totalMinor: subtotalMinor - discountMinor + shippingMinor + taxMinor, currency };
  if (!Object.values(totals).filter(value => typeof value === 'number').every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new AppError('Checkout totals require reconciliation.', 409, 'CHECKOUT_TOTAL_INVALID');
  }
  return { promo, quote: { ...quote, shippingMinor, taxMinor }, benefits, totals, lineDiscounts, lineFunding };
}

// Guests can buy without an account. A signed-in customer is still checked in
// full; a guest is bound to this browser's server session and cart instead.
const checkoutActor = (request, options) => request.user?._id ? currentCustomerAccess(request, options) : Promise.resolve(null);
const checkoutOwner = request => String(request.user?._id || '');

export async function reviewCheckout(request, input) {
  const actor = await checkoutActor(request);
  input = { ...input, contact: normalizedCheckoutContact(input.contact, request.country) };
  assertGiftCheckout(input);
  // A gift's receiver picks the delivery time, so it never rides a shared trip.
  input.sharedDelivery = input.sharedDelivery === true && !input.gift;
  await validateCheckoutAddress(request, input);
  if (input.city && input.city.trim().toLowerCase() !== input.contact.city.toLowerCase()) throw new AppError('Delivery details changed. Review checkout again.', 409, 'CHECKOUT_CONTACT_CHANGED');
  if (input.paymentMethod === 'wallet' && !request.user) throw new AppError('Sign in to use Classic Wallet.', 401, 'WALLET_AUTH_REQUIRED');
  const cart = await getOrCreateCart(request);
  const view = await cartView(cart, { recoverExpired: true });
  if (!view.items.length) throw new AppError('Your cart is empty.', 409, 'CART_EMPTY');
  if (view.items.length !== cart.items.length) throw new AppError('A cart item is no longer available. Update the cart before checking out.', 409, 'CART_CHANGED');
  const currencies = new Set(view.items.map(item => item.currency));
  if (currencies.size !== 1) throw new AppError('Cart items must use one checkout currency.', 409, 'CURRENCY_CONFLICT');
  for (const item of view.items) if (item.quantity > item.available) throw new AppError(`${item.name} no longer has enough stock.`, 409, 'INSUFFICIENT_STOCK');

  const { promo, quote, benefits, totals } = await checkoutPricing(request, input, view.items, cart.promotionCodes);
  const checkoutId = publicId('chk');
  view.promotions = promo.applications;
  const review = { checkoutId, cart: view, deliveryMethod: input.deliveryMethod, paymentMethod: input.paymentMethod, delivery: quote, totals };
  request.session.checkoutReview = {
    checkoutId,
    cartPublicId: cart.publicId,
    userId: actor ? String(actor._id) : '',
    tokenVersion: actor ? actor.security.tokenVersion : null,
    cartDigest: reviewDigest(reviewedCart(view.items, request.country.code, cart.promotionCodes)),
    contactDigest: reviewDigest(input.contact),
    pricingDigest: reviewDigest({ totals, policy: quote.policy, funding: benefits.fundingSnapshot, loyalty: benefits.loyaltySnapshot, promotions: promo.applications }),
    rewardPublicId: input.rewardPublicId || '',
    addressPublicId: input.addressPublicId || '',
    addressVersion: input.addressVersion ?? null,
    deliveryMethod: input.deliveryMethod,
    paymentMethod: input.paymentMethod,
    sharedDelivery: input.sharedDelivery,
    sharedRunDate: quote.sharedDelivery?.runDate || '',
    city: input.contact.city,
    pickupPointId: input.pickupPointId || '',
    zonePublicId: quote.zonePublicId,
    totals,
    promotionCodes: [...(cart.promotionCodes || [])],
    promotionIds: promo.applications.map((row) => row.id),
    policy: quote.policy,
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  return review;
}

export async function placeOrder(request, input) {
  await checkoutActor(request);
  input = { ...input, contact: normalizedCheckoutContact(input.contact, request.country) };
  if (input.paymentMethod === 'wallet' && !request.user) throw new AppError('Sign in to use Classic Wallet.', 401, 'WALLET_AUTH_REQUIRED');
  const gift = assertGiftCheckout(input);
  input.sharedDelivery = input.sharedDelivery === true && !gift;
  const key = sessionKey(request);
  const existing = await Order.findOne({ idempotencyKey: input.idempotencyKey, sessionKey: key }).lean();
  const replay = order => {
    if (String(order.userId || '') !== checkoutOwner(request) || order.country !== request.country.code
      || order.checkoutId !== input.checkoutId || order.deliveryMethod !== input.deliveryMethod || order.paymentMethod !== input.paymentMethod
      || (order.pickupPointPublicId || '') !== (input.pickupPointId || '')
      || reviewDigest(normalizedCheckoutContact(order.contact, request.country)) !== reviewDigest(input.contact)
      || (order.fundingSnapshot?.rewardPublicId || '') !== (input.rewardPublicId || '')) {
      throw new AppError('This order request reference has already been used for different checkout details.', 409, 'CHECKOUT_IDEMPOTENCY_CONFLICT');
    }
    return order;
  };
  if (existing) return orderView(replay(existing));

  const cart = await getOrCreateCart(request);
  const savedReview = request.session.checkoutReview;
  if (!savedReview || savedReview.checkoutId !== input.checkoutId || savedReview.cartPublicId !== cart.publicId
    || savedReview.userId !== checkoutOwner(request) || (request.user && savedReview.tokenVersion !== request.user.security.tokenVersion)
    || savedReview.deliveryMethod !== input.deliveryMethod || savedReview.paymentMethod !== input.paymentMethod
    || Boolean(savedReview.sharedDelivery) !== input.sharedDelivery
    || savedReview.contactDigest !== reviewDigest(input.contact) || (savedReview.rewardPublicId || '') !== (input.rewardPublicId || '')
    || (savedReview.addressPublicId || '') !== (input.addressPublicId || '') || savedReview.addressVersion !== (input.addressVersion ?? null)
    || (savedReview.pickupPointId || '') !== (input.pickupPointId || '') || savedReview.expiresAt <= Date.now()) {
    throw new AppError('Checkout review expired or changed. Review the order again.', 409, 'CHECKOUT_REVIEW_REQUIRED');
  }
  const expiresAt = new Date(Date.now() + RESERVATION_MS);
  const session = await mongoose.startSession();
  try {
    let created;
    await session.withTransaction(async () => {
      await checkoutActor(request, { session, write: true });
      const committed = await Order.findOne({ idempotencyKey: input.idempotencyKey, sessionKey: key }).session(session).lean();
      if (committed) { created = replay(committed); return; }
      await validateCheckoutAddress(request, input, session);
      const freshCart = await Cart.findById(cart._id).session(session);
      if (!freshCart?.items.length) throw new AppError('Your cart is empty.', 409, 'CART_EMPTY');
      if (freshCart.country !== request.country.code) throw new AppError('The selected country changed. Review checkout again.', 409, 'CART_CHANGED');
      if (String(freshCart.userId || '') !== checkoutOwner(request) || freshCart.sessionKey !== key) throw new AppError('This cart belongs to another account.', 403, 'CART_FORBIDDEN');
      const orderItems = [];
      const warehouseIdsByVariant = new Map();
      for (const item of freshCart.items) {
        if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) throw new AppError('A cart quantity is invalid.', 409, 'CART_CHANGED');
        const variant = await ProductVariant.findById(item.variantId).session(session).lean();
        const product = await Product.findById(item.productId).session(session).lean();
        const context = await purchasableContext(product, request.country.code, { session });
        if (!context || !matchesSellableVariant(variant, product, context)) throw new AppError('A cart item is no longer available.', 409, 'CART_CHANGED');
        const store = context.store;
        await fenceCheckoutSource(ProductVariant, variant, session, { active: true, productId: product._id, storeId: store._id, currency: context.currency, priceMinor: variant.priceMinor });
        await fenceCheckoutSource(Product, product, session, { status: 'published', storeId: store._id, categoryId: context.category._id, countries: request.country.code });
        await fenceCheckoutSource(Store, store, session, { status: 'verified', country: request.country.code, currency: context.currency });
        await fenceCheckoutSource(Category, context.category, session, { active: true });
        if (context.brand) await fenceCheckoutSource(Brand, context.brand, session, { status: 'approved' });
        const warehouses = await Warehouse.find({ storeId: store._id, active: true, country: request.country.code }).select('_id').session(session).lean();
        for (const warehouse of warehouses) await fenceCheckoutSource(Warehouse, warehouse, session, { storeId: store._id, active: true, country: request.country.code });
        warehouseIdsByVariant.set(String(variant._id), warehouses.map(warehouse => warehouse._id));
        const reservationPublicId = publicId('rsv');
        orderItems.push({ linePublicId: publicId('oli'), productId: product._id, variantId: variant._id, storeId: store._id, reservationPublicId, productPublicId: product.publicId, variantPublicId: variant.publicId, storePublicId: store.publicId, title: product.title, variantTitle: variant.title, sku: variant.sku, quantity: item.quantity, unitPriceMinor: variant.priceMinor, unitCostMinor: Number(variant.costMinor || 0), costSnapshotStatus: 'captured', minimumPriceMinor: Number(variant.minimumPriceMinor || 0), lineTotalMinor: variant.priceMinor * item.quantity, currency: variant.currency, doorTrial: product.doorTrial === true });
      }
      if (savedReview.cartDigest !== reviewDigest(reviewedCart(orderItems, request.country.code, freshCart.promotionCodes))) {
        throw new AppError('The cart changed after review. Review the order again.', 409, 'CHECKOUT_CART_CHANGED');
      }
      const promoRows = orderItems.map(item => ({ productId: item.productPublicId, variantId: item.variantPublicId, storeId: item.storePublicId,
        priceMinor: item.unitPriceMinor, minimumPriceMinor: Number(item.minimumPriceMinor || 0), quantity: item.quantity, currency: item.currency }));
      const { promo, quote, benefits, totals, lineDiscounts, lineFunding } = await checkoutPricing(request, input, promoRows, freshCart.promotionCodes, session);
      if (savedReview.pricingDigest !== reviewDigest({ totals, policy: quote.policy, funding: benefits.fundingSnapshot, loyalty: benefits.loyaltySnapshot, promotions: promo.applications }) || quote.zonePublicId !== savedReview.zonePublicId
        || (quote.sharedDelivery?.runDate || '') !== (savedReview.sharedRunDate || '')) {
        throw new AppError('Delivery, discount, rewards or tax changed. Review checkout again.', 409, 'CHECKOUT_TOTAL_CHANGED');
      }
      // All catalogue and delivery policy fences precede inventory/coupon/reward
      // holds. A retry rebuilds and checks the original reviewed digests first.
      for (const item of orderItems) {
        const warehouseIds = warehouseIdsByVariant.get(String(item.variantId));
        const reserve = () => StockItem.findOneAndUpdate(
          mongoose.trusted({ variantId: item.variantId, storeId: item.storeId, warehouseId: { $in: warehouseIds }, $expr: { $gte: [{ $subtract: ['$onHand', { $add: ['$reserved', '$damaged', '$quarantined'] }] }, item.quantity] } }),
          { $inc: { reserved: item.quantity, __v: 1 } },
          { returnDocument: 'after', session },
        );
        let stock = await reserve();
        if (!stock && await reclaimCheckoutStock({ variantId: item.variantId, storeId: item.storeId, warehouseIds, quantity: item.quantity }, session)) {
          stock = await reserve();
        }
        if (!stock) throw new AppError(`${item.title} no longer has enough stock.`, 409, 'INSUFFICIENT_STOCK');
        await InventoryReservation.create([{ publicId: item.reservationPublicId, idempotencyKey: `${input.idempotencyKey}:${item.variantPublicId}`, storeId: item.storeId, stockItemId: stock._id, variantId: item.variantId, quantity: item.quantity, status: 'active', expiresAt, actorUserId: request.user?._id, actorType: request.user?._id ? 'user' : 'guest' }], { session });
      }
      const couponPublicIds = await reserveCountryCoupons(promo, { userId: request.user?._id, country: request.country.code, currency: totals.currency, session });
      const couponApplications = promo.applications.filter(application => application.type === 'country_coupon').map(application => ({ publicId: application.id, discountMinor: application.discountMinor, allocations: Object.entries(application.allocations).map(([storePublicId,discountMinor]) => ({ storePublicId,discountMinor })), lineAllocations: application.lineAllocations.map(allocation => {
        const source = orderItems.find(item => item.storePublicId === allocation.storePublicId && item.productPublicId === allocation.productPublicId && item.variantPublicId === allocation.variantPublicId);
        if (!source) throw new AppError('A coupon order line changed. Review checkout again.', 409, 'COUPON_LINE_CHANGED');
        return { ...allocation, orderLineId: source.linePublicId };
      }) }));
      const [order] = await Order.create([{ publicId: publicId('ord'), ...currentTraceFields(), ...(input.whatsappUpdates && !gift ? { whatsappUpdates: { optIn: true, open: true } } : {}), idempotencyKey: input.idempotencyKey, checkoutId: input.checkoutId, cartPublicId: freshCart.publicId, sessionKey: freshCart.sessionKey, userId: request.user?._id, country: request.country.code, status: 'pending_payment', paymentState: 'pending', fulfillmentState: 'unfulfilled', cancellationState: 'none', returnState: 'none', refundState: 'none', deliveryMethod: input.deliveryMethod, shippingZonePublicId: quote.zonePublicId, ...(quote.sharedDelivery ? { sharedDelivery: quote.sharedDelivery } : {}), pickupPointPublicId: quote.pickupPointPublicId, paymentMethod: input.paymentMethod, contact: input.contact, totals, items: orderItems, policySnapshot: quote.policy, fundingSnapshot: benefits.fundingSnapshot, loyaltySnapshot: benefits.loyaltySnapshot, couponPublicIds, couponApplications, timeline: [{ type: 'order.created', message: 'Order created and stock reserved.' }, { type: 'payment.pending', message: 'Payment has not yet been verified.' }], reservationExpiresAt: expiresAt }], { session });
      await reserveOrderReward(order, session);
      if (gift) await createGiftForOrder(order, gift, session);

      const storeGroups = new Map();
      for (const item of orderItems) {
        const list = storeGroups.get(item.storePublicId) || [];
        list.push(item); storeGroups.set(item.storePublicId, list);
      }
      const sellerOrderPublicIds = [];
      let allocatedShipping = 0; let allocatedTax = 0; const groups = [...storeGroups.entries()];
      for (let index = 0; index < groups.length; index++) {
        const [storePublicId, items] = groups[index];
        const storeSubtotal = items.reduce((sum, item) => sum + item.lineTotalMinor, 0);
        const shippingPart = index === groups.length - 1 ? totals.shippingMinor - allocatedShipping : Math.floor(totals.shippingMinor * storeSubtotal / Math.max(1, totals.subtotalMinor));
        const taxPart = index === groups.length - 1 ? totals.taxMinor - allocatedTax : Math.floor(totals.taxMinor * storeSubtotal / Math.max(1, totals.subtotalMinor));
        allocatedShipping += shippingPart; allocatedTax += taxPart;
        const contributions = items.map(item => lineFunding.get(item.variantPublicId) || 0);
        const discounts = items.map((item, i) => Number(lineDiscounts.get(item.variantPublicId) || 0) + contributions[i]);
        const storeDiscount = discounts.reduce((sum, amount) => sum + amount, 0);
        const storeNet = storeSubtotal - storeDiscount + contributions.reduce((sum, amount) => sum + amount, 0);
        const platformFeeMinor = Number(BigInt(storeNet) * BigInt(quote.policy.platformFeeBps || 0) / 10000n);
        const sellerPublicId = publicId('sord'); sellerOrderPublicIds.push(sellerPublicId);
        // Preserve the established SellerPromotion line shares, then add each
        // Country coupon only to its eligible original order lines. Refunds use
        // these immutable customer-paid snapshots rather than spreading a
        // category coupon onto another category in the same seller order.
        const settlementItems = allocateSellerLineSettlement(items, { discountMinor: storeDiscount, platformFeeMinor,
          lineDiscounts: discounts, linePlatformContributions: contributions });
        await SellerOrder.create([{ publicId: sellerPublicId, orderId: order._id, orderPublicId: order.publicId, storeId: items[0].storeId, storePublicId, country: order.country, status: 'pending_payment', subtotalMinor: storeSubtotal, platformFeeMinor, shippingMinor: shippingPart, taxMinor: taxPart, discountMinor: storeDiscount, currency: totals.currency, items: settlementItems.map(item => ({ orderLineId: item.linePublicId, productPublicId: item.productPublicId, variantPublicId: item.variantPublicId, title: item.title, variantTitle: item.variantTitle, sku: item.sku, quantity: item.quantity, unitPriceMinor: item.unitPriceMinor, unitCostMinor: item.unitCostMinor, costSnapshotStatus: item.costSnapshotStatus, lineTotalMinor: item.lineTotalMinor, currency: item.currency, grossMinor: item.grossMinor, discountMinor: item.discountMinor, customerPaidMinor: item.customerPaidMinor, platformContributionMinor: item.platformContributionMinor, platformFeeMinor: item.platformFeeMinor, sellerReceivableMinor: item.sellerReceivableMinor })), timeline: [{ type: 'seller_order.created', message: 'Seller order created from marketplace checkout with immutable line settlement snapshots.' }] }], { session });
      }
      order.sellerOrderPublicIds = sellerOrderPublicIds;
      await order.save({ session });
      const { attributeOrder } = await import('./promoters.js');
      await attributeOrder(request, order.publicId, session);
      freshCart.items = [];
      freshCart.promotionCodes = [];
      await freshCart.save({ session });
      created = order.toObject();
    });
    delete request.session.checkoutReview;
    // A guest has no account to find the order through later in this visit.
    if (!created.userId) grantTrackedOrder(request, created.publicId, 2 * 60 * 60_000, 'mutate');
    return orderView(created);
  } finally { await session.endSession(); }
}

export function orderView(order) {
  return {
    id: order.publicId,
    status: order.status,
    displayStatus: orderDisplayStatus(order),
    paymentState: order.paymentState || 'unpaid',
    fulfillmentState: order.fulfillmentState || 'unfulfilled',
    cancellationState: order.cancellationState || 'none',
    returnState: order.returnState || 'none',
    refundState: order.refundState || 'none',
    createdAt: order.createdAt,
    isGuest: !order.userId,
    deliveryMethod: order.deliveryMethod,
    paymentMethod: order.paymentMethod,
    shippingZonePublicId: order.shippingZonePublicId || '',
    pickupPointPublicId: order.pickupPointPublicId || '',
    sharedDelivery: order.sharedDelivery?.runDate ? { runDate: order.sharedDelivery.runDate, feeMinor: order.sharedDelivery.feeMinor, standardFeeMinor: order.sharedDelivery.standardFeeMinor } : null,
    sellerOrderIds: order.sellerOrderPublicIds || [],
    policy: order.policySnapshot || {},
    totals: order.totals,
    items: order.items.map(item => ({ lineId: item.linePublicId, title: item.title, variant: item.variantTitle, sku: item.sku, quantity: item.quantity, deliveredQuantity: Number(item.deliveredQuantity || 0), returnReservedQuantity: Number(item.returnReservedQuantity || 0), returnedQuantity: Number(item.returnedQuantity || 0), refundedQuantity: Number(item.refundedQuantity || 0), doorTrial: item.doorTrial === true, doorReturnedQuantity: Number(item.doorReturnedQuantity || 0), lineTotalMinor: item.lineTotalMinor, currency: item.currency })),
    reservationExpiresAt: order.reservationExpiresAt,
    timeline: order.timeline,
  };
}

export async function getOrderForRequest(request, orderId) {
  const order = await Order.findOne(mongoose.trusted(orderAccessQuery(request, orderId))).lean();
  if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
  return orderView(order);
}

export async function getOrderForTracking(request, orderId) {
  const order = await Order.findOne(mongoose.trusted(orderAccessQuery(request, orderId, { requiredLevel: 'read' }))).lean();
  if (!order) throw new AppError('Order access verification is required.', 401, 'ORDER_TRACKING_VERIFICATION_REQUIRED');
  const mutable = await Order.exists(mongoose.trusted(orderAccessQuery(request, orderId, { requiredLevel: 'mutate' })));
  return { ...orderView(order), canMutate: Boolean(mutable) };
}


async function restoreOrderInventoryForCancellation(order, request, session) {
  if (order.cancellation?.inventoryRestoredAt) return;
  for (const item of order.items) {
    const reservation = await InventoryReservation.findOne({ publicId: item.reservationPublicId }).session(session);
    if (!reservation) throw new AppError('Order inventory record is missing.', 409, 'ORDER_INVENTORY_MISSING');
    const actorUserId = request.user?._id || reservation.actorUserId;
    const actorType = actorUserId ? 'user' : 'guest';
    if (reservation.status === 'active') {
      const stock = await StockItem.findOneAndUpdate(
        mongoose.trusted({ _id: reservation.stockItemId, reserved: { $gte: reservation.quantity } }),
        { $inc: { reserved: -reservation.quantity, __v: 1 } },
        { returnDocument: 'after', session },
      );
      if (!stock) throw new AppError('Reserved stock is inconsistent.', 409, 'STOCK_CONFLICT');
      reservation.status = 'released'; reservation.releasedAt = new Date(); await reservation.save({ session });
      await InventoryMovement.create([{ publicId: publicId('mov'), storeId: reservation.storeId, stockItemId: stock._id, variantId: reservation.variantId, warehouseId: stock.warehouseId, type: 'release', quantity: -reservation.quantity, onHandBefore: stock.onHand, onHandAfter: stock.onHand, reservedBefore: stock.reserved + reservation.quantity, reservedAfter: stock.reserved, damagedBefore: stock.damaged, damagedAfter: stock.damaged, quarantinedBefore: stock.quarantined, quarantinedAfter: stock.quarantined, reason: 'Order cancelled before stock commitment', reference: order.publicId, actorUserId, actorType }], { session });
    } else if (reservation.status === 'committed') {
      const stock = await StockItem.findOneAndUpdate({ _id: reservation.stockItemId }, { $inc: { onHand: reservation.quantity, __v: 1 } }, { returnDocument: 'after', session });
      if (!stock) throw new AppError('Committed stock record is missing.', 409, 'STOCK_CONFLICT');
      await InventoryMovement.create([{ publicId: publicId('mov'), storeId: reservation.storeId, stockItemId: stock._id, variantId: reservation.variantId, warehouseId: stock.warehouseId, type: 'return', quantity: reservation.quantity, onHandBefore: stock.onHand - reservation.quantity, onHandAfter: stock.onHand, reservedBefore: stock.reserved, reservedAfter: stock.reserved, damagedBefore: stock.damaged, damagedAfter: stock.damaged, quarantinedBefore: stock.quarantined, quarantinedAfter: stock.quarantined, reason: 'Pre-fulfilment order cancellation restock', reference: order.publicId, actorUserId, actorType }], { session });
    }
  }
  order.cancellation = order.cancellation || {};
  order.cancellation.inventoryRestoredAt = new Date();
}

async function cancelUnfulfilledLogistics(order, actorUserId, session) {
  const shipment = await Shipment.findOne({ orderId: order._id, kind: 'outbound' }).session(session);
  if (!shipment) return;
  if (['picked_up','in_transit','delivered','return_to_sender','returned'].includes(shipment.status)) throw new AppError('This order has already entered carrier custody and can no longer be cancelled directly.', 409, 'ORDER_ALREADY_IN_TRANSIT');
  shipment.status = 'cancelled';
  shipment.timeline.push({ type: 'cancelled', message: 'Shipment cancelled before carrier pickup.', actorUserId });
  await shipment.save({ session });
  await Parcel.updateMany({ shipmentId: shipment._id, status: { $nin: ['delivered','returned'] } }, { $set: { status: 'cancelled' }, $push: { timeline: { type: 'cancelled', message: 'Parcel cancelled before carrier pickup.', actorUserId } } }, { session });
  await SellerShipment.updateMany({ rootShipmentId: shipment._id, status: { $nin: ['delivered','returned','cancelled'] } }, { $set: { status: 'cancelled' }, $push: { timeline: { type: 'order.cancelled', message: 'Seller shipment cancelled before carrier pickup.', actorUserId } } }, { session });
  await DeliveryOffer.updateMany({ shipmentId: shipment._id, status: 'offered' }, { $set: { status: 'cancelled', respondedAt: new Date() } }, { session });
  const parcels = await Parcel.find({ shipmentId: shipment._id }).select('_id').session(session).lean();
  const unfinished = await WarehouseTask.find({ $or: [{ orderId: order._id }, { shipmentId: shipment._id }, { parcelId: { $in: parcels.map(parcel => parcel._id) } }], type: { $in: ['pick', 'pack', 'dispatch'] }, status: { $in: ['open', 'in_progress'] } }).select('_id wavePublicId').session(session).lean();
  await WarehouseTask.updateMany({ _id: { $in: unfinished.map(task => task._id) }, status: { $in: ['open', 'in_progress'] } }, { $set: { status: 'cancelled', assignedUserId: null, claimedAt: null }, $inc: { __v: 1 } }, { session });
  for (const wavePublicId of [...new Set(unfinished.map(task => task.wavePublicId).filter(Boolean))]) {
    const wave = await WarehouseWave.findOne({ publicId: wavePublicId, status: 'in_progress' }).session(session);
    if (!wave) continue;
    const remaining = await WarehouseTask.countDocuments({ _id: { $in: wave.taskIds }, status: { $nin: ['completed', 'cancelled'] } }).session(session);
    if (!remaining) {
      wave.status = 'completed'; wave.completedAt = new Date();
      wave.history.push({ action: 'completed', actorUserId, at: wave.completedAt });
      await wave.save({ session });
    }
  }
}

export async function cancelOrder(request, orderId, reason = 'Customer requested cancellation') {
  let order = await Order.findOne(mongoose.trusted(orderAccessQuery(request, orderId, { requiredLevel: 'mutate' })));
  if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
  if (order.cancellationState === 'cancelled' || order.status === 'expired' || order.refundState === 'complete') return orderView(order.toObject());
  if (order.cancellationState === 'processing' || ['pending','processing'].includes(order.refundState)) throw new AppError('This order already has an active refund or cancellation process.', 409, 'ORDER_CANCELLATION_STATE');
  const cleanReason = String(reason || '').trim().slice(0, 300) || 'Customer requested cancellation';
  let paidOnline = false;

  // Freeze fulfilment and restore stock first. External refund submission happens only
  // after this transaction commits, so a provider success can never leave the order fulfilable.
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      paidOnline = false;
      if (request.user) await currentCustomerAccess(request, { session, write: true });
      order = await Order.findOne(mongoose.trusted(orderAccessQuery(request, orderId, { requiredLevel: 'mutate' }))).session(session);
      if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
      if (order.cancellationState === 'cancelled' || order.status === 'expired' || order.refundState === 'complete') return;
      if (order.cancellationState === 'processing') return;
      if (['pending','processing'].includes(order.refundState)) throw new AppError('This order already has an active refund or cancellation process.', 409, 'ORDER_CANCELLATION_STATE');
      // Payment may complete after the initial access check or during a retry.
      // Classify the fresh transaction snapshot before freezing fulfilment.
      paidOnline = ['paid','partially_refunded'].includes(order.paymentState)
        && !['cod','exchange'].includes(order.paymentMethod) && Number(order.totals.totalMinor)>0;
      await cancelUnfulfilledLogistics(order, request.user?._id || order.userId || null, session);
      await restoreOrderInventoryForCancellation(order, request, session);
      order.cancellation = order.cancellation || {};
      order.cancellation.requestedAt = order.cancellation.requestedAt || new Date();
      order.cancellation.reason = cleanReason;
      order.fulfillmentState = 'cancelled';
      order.cancellationState = paidOnline ? 'processing' : 'cancelled';
      if (paidOnline) order.refundState = 'pending';
      syncLegacyOrderStatus(order);
      order.timeline.push({
        type: paidOnline ? 'cancellation.refund_required' : 'order.cancelled',
        message: paidOnline ? 'Fulfilment frozen and inventory restored; verified provider refund is required.' : 'Order cancelled before carrier pickup.',
      });
      await order.save({ session });
      if (!paidOnline && ['pending', 'unpaid', 'failed'].includes(order.paymentState)) await releaseOrderReward(order, session);
      await SellerOrder.updateMany(
        { orderId: order._id, status: { $nin: ['fulfilled','refunded'] } },
        { $set: { status: paidOnline ? 'cancellation_pending' : 'cancelled' }, $push: { timeline: { type: paidOnline ? 'cancellation.refund_required' : 'order.cancelled', message: paidOnline ? 'Fulfilment frozen; provider refund pending.' : 'Marketplace order cancelled before carrier pickup.' } } },
        { session },
      );
      if (!paidOnline) await PaymentIntent.updateMany({ orderId: order._id, status: { $in: ['created','requires_action','pending','failed','pending_collection'] } }, { $set: { status: 'cancelled' }, $unset: { activeKey: 1 } }, { session });
    });
  } finally { await session.endSession(); }

  if (paidOnline) {
    try {
      const { createRefund } = await import('./payments.js');
      const refund = await createRefund(request, { orderId: order.publicId, reason: `Pre-fulfilment cancellation: ${cleanReason}`, idempotencyKey: `cancel:${order.publicId}` });
      await Order.updateOne(
        { _id: order._id, cancellationState: 'processing' },
        { $set: { 'cancellation.refundPublicId': refund.publicId }, $push: { timeline: { type: 'cancellation.refund_started', message: `Refund ${refund.publicId} was submitted/reconciled after fulfilment was frozen.` } } },
      );
    } catch (error) {
      await Order.updateOne(
        { _id: order._id, cancellationState: 'processing' },
        { $push: { timeline: { type: 'cancellation.refund_attention', message: `Refund requires finance reconciliation: ${String(error?.code || 'REFUND_SUBMISSION_FAILED').slice(0, 80)}.` } } },
      );
      request.log?.error?.({ error: error?.message, code: error?.code, orderId: order.publicId }, 'Cancellation refund requires finance reconciliation');
    }
  }
  return orderView((await Order.findById(order._id).lean()));
}
