import mongoose from 'mongoose';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { env } from '../config/env.js';
import { hashToken } from '../core/crypto.js';
import { CountrySetting, GiftOrder, Order, Product, ProductVariant, ShopChat } from '../models/index.js';
import { CHAT_SHOP_LANGUAGES, chatPhrase } from './chat-shop-phrases.js';
import { createChannelCart } from './shared-cart.js';
import { publishedProduct } from './storefront.js';
import { handleCommand } from './voice-assistant.js';

// Shopping by chat: the same conversation over WhatsApp and SMS. Each turn
// takes what the shopper typed or tapped and returns replies; the channel
// decides how to show them (WhatsApp buttons and lists, or numbered SMS).
// Checkout always happens on the site through a private pay link, so no
// payment detail ever passes through a chat.

const CHAT_DAYS = 30;
const MAX_QUANTITY = 20;
const HOURLY_MESSAGES = 60;
const LANGUAGE_WORDS = { english: 'en', kiingereza: 'en', kiswahili: 'sw', swahili: 'sw', luganda: 'lg', oluganda: 'lg', francais: 'fr', français: 'fr', french: 'fr', arabic: 'ar', 'العربية': 'ar', عربي: 'ar' };

export function canonicalChatPhone(raw) {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  const phone = parsePhoneNumberFromString(`+${digits}`);
  return phone?.isPossible() ? { phone: phone.number, country: phone.country || '' } : null;
}
// WhatsApp and SMS (with USSD) keep separate chats for the same number.
export const chatPhoneHash = (phone, channel = 'whatsapp') => hashToken(`chat-${channel}:${phone}`);

// The shopper's market comes from their phone number's country, then Uganda,
// then any market that is open.
async function marketFor(phoneCountry) {
  for (const code of [phoneCountry, 'UG'].filter(Boolean)) {
    const row = await CountrySetting.findOne({ code, active: true }).lean();
    if (row) return row;
  }
  return CountrySetting.findOne({ active: true }).sort({ code: 1 }).lean();
}

export async function loadChat({ phone, phoneCountry, channel }) {
  const phoneHash = chatPhoneHash(phone, channel);
  let chat = await ShopChat.findOne({ phoneHash });
  if (!chat) {
    const market = await marketFor(phoneCountry);
    if (!market) return null;
    chat = new ShopChat({ phoneHash, channel, country: market.code, expiresAt: new Date(Date.now() + CHAT_DAYS * 86_400_000) });
  }
  const market = await CountrySetting.findOne({ code: chat.country, active: true }).lean();
  return market ? { chat, market } : null;
}

function money(value, market) {
  try { return new Intl.NumberFormat(market.locale || 'en', { style: 'currency', currency: market.currency, maximumFractionDigits: 0 }).format(value); }
  catch { return `${market.currency} ${Math.round(value).toLocaleString('en')}`; }
}
const link = path => `${env.baseUrl}${path}`;

// The pretend request the catalogue and assistant expect: a guest in the
// shopper's market, with a session key that stands for this chat.
function chatRequest(chat, market) {
  const key = `chat:${chat.phoneHash.slice(0, 40)}`;
  return { country: market, user: null, session: { cartKey: key }, sessionID: key, ip: '', headers: {}, get: () => '' };
}

// Replies are plain data: text, or text with options (buttons or a list).
const text = body => ({ type: 'text', text: body });
const options = (body, items, { style = 'buttons', button = '', header = '' } = {}) => ({ type: 'options', text: body, options: items, style, button, header });

function menu(language, body, { withLanguage = false } = {}) {
  return options(body, [
    { id: 'menu:search', title: chatPhrase(language, 'menu_search') },
    { id: 'cart', title: chatPhrase(language, 'menu_cart') },
    { id: 'menu:orders', title: chatPhrase(language, 'menu_orders') },
    ...(withLanguage ? [{ id: 'menu:language', title: chatPhrase(language, 'menu_language') }] : []),
  ]);
}

function resultReply(chat, market, query, products, language) {
  if (!products.length) return [text(chatPhrase(language, 'found_none', { query }))];
  const rows = products.map(product => ({ id: `p:${product.id}`, title: product.name, description: `${money(product.price, market)}${product.stock > 0 && product.stock <= 5 ? ` · ${chatPhrase(language, 'few_left', { n: product.stock })}` : ''}` }));
  return [options(chatPhrase(language, 'found', { count: products.length, query }), rows, { style: 'list', button: chatPhrase(language, 'see_products'), header: query })];
}

async function productView(chat, market, productId, language) {
  const product = await publishedProduct(productId, market).catch(() => null);
  if (!product || product.currency !== market.currency) return { replies: [text(chatPhrase(language, 'gone'))] };
  chat.lastProductId = product.id;
  const stock = product.stock > 0 && product.stock <= 5 ? chatPhrase(language, 'few_left', { n: product.stock }) : product.stock > 0 ? chatPhrase(language, 'in_stock') : chatPhrase(language, 'gone');
  const old = product.oldPrice > product.price ? chatPhrase(language, 'was', { price: money(product.oldPrice, market) }) : '';
  const body = chatPhrase(language, 'product', { name: product.name, price: money(product.price, market), old, stock, seller: product.seller?.name || 'Classic Mart', link: link(`/products/${encodeURIComponent(product.id)}?country=${market.code}`) });
  if (product.stock <= 0) return { replies: [text(body)] };
  return { replies: [options(body, [
    { id: `a:${product.id}`, title: chatPhrase(language, 'add') },
    { id: `b:${product.id}`, title: chatPhrase(language, 'buy') },
    { id: 'menu:search', title: chatPhrase(language, 'keep_looking') },
  ])] };
}

function cartTotal(chat) { return chat.cart.reduce((sum, line) => sum + line.price * line.quantity, 0); }
function cartLines(chat, market) { return chat.cart.map((line, index) => `${index + 1}. ${line.name} × ${line.quantity}: ${money(line.price * line.quantity, market)}`).join('\n'); }

// Adds one product option to the chat cart. A product with several options
// (sizes, colours) asks which one first.
async function addToCart(chat, market, productId, variantId, language, { buyNow = false, quantity = 1, phone = '' } = {}) {
  const product = await publishedProduct(productId, market).catch(() => null);
  if (!product || product.currency !== market.currency) return { replies: [text(chatPhrase(language, 'gone'))] };
  const variants = (product.variants || []).filter(variant => variant.stock > 0 && variant.currency === market.currency);
  if (!variants.length) return { replies: [text(chatPhrase(language, 'gone'))] };
  let variant = variants.find(row => row.id === variantId);
  if (!variant && variants.length > 1) {
    const prefix = buyNow ? 'b' : 'a';
    return { replies: [options(`${product.name}\n${chatPhrase(language, 'choose_option')}`, variants.slice(0, 10).map(row => ({
      id: `${prefix}:${product.id}:${row.id}`, title: row.title || product.name, description: `${money(row.price, market)}${row.stock <= 5 ? ` · ${chatPhrase(language, 'few_left', { n: row.stock })}` : ''}`,
    })), { style: 'list', button: chatPhrase(language, 'options'), header: product.name })] };
  }
  variant ||= variants[0];
  const name = variants.length > 1 && variant.title && variant.title !== 'Default' ? `${product.name} (${variant.title})` : product.name;
  const wanted = Math.max(1, Math.min(Number(quantity) || 1, MAX_QUANTITY));
  const existing = chat.cart.find(line => line.variantId === variant.id);
  if (existing) existing.quantity = Math.max(1, Math.min(existing.quantity + wanted, MAX_QUANTITY, variant.stock));
  else if (chat.cart.length < 20) chat.cart.push({ productId: product.id, variantId: variant.id, name: name.slice(0, 180), price: variant.price, quantity: Math.min(wanted, variant.stock) });
  chat.lastProductId = product.id;
  if (buyNow) return payLink(chat, market, language, phone);
  const count = chat.cart.reduce((sum, line) => sum + line.quantity, 0);
  return { replies: [options(chatPhrase(language, 'added', { name, count, total: money(cartTotal(chat), market) }), [
    { id: 'pay', title: chatPhrase(language, 'pay') },
    { id: 'menu:search', title: chatPhrase(language, 'keep_looking') },
    { id: 'cart', title: chatPhrase(language, 'menu_cart') },
  ])] };
}

function cartView(chat, market, language) {
  if (!chat.cart.length) return { replies: [menu(language, chatPhrase(language, 'cart_empty'))] };
  return { replies: [options(chatPhrase(language, 'cart', { lines: cartLines(chat, market), total: money(cartTotal(chat), market) }), [
    { id: 'pay', title: chatPhrase(language, 'pay') },
    { id: 'menu:search', title: chatPhrase(language, 'keep_looking') },
    { id: 'clear', title: chatPhrase(language, 'clear') },
  ])] };
}

// The cart becomes a private link to the site, where the shopper adds the
// delivery address and pays. The chat cart starts fresh afterwards.
async function payLink(chat, market, language, phone) {
  if (!chat.cart.length) return { replies: [menu(language, chatPhrase(language, 'cart_empty'))] };
  const [products, variants] = await Promise.all([
    Product.find({ publicId: mongoose.trusted({ $in: chat.cart.map(line => line.productId) }), status: 'published' }).select('_id publicId').lean(),
    ProductVariant.find({ publicId: mongoose.trusted({ $in: chat.cart.map(line => line.variantId) }), active: true }).select('_id publicId productId').lean(),
  ]);
  const productIds = new Map(products.map(row => [row.publicId, row._id]));
  const variantRows = new Map(variants.map(row => [row.publicId, row]));
  const items = chat.cart.map(line => {
    const productId = productIds.get(line.productId), variant = variantRows.get(line.variantId);
    return productId && variant && String(variant.productId) === String(productId) ? { productId, variantId: variant._id, quantity: line.quantity } : null;
  }).filter(Boolean);
  if (!items.length) { chat.cart = []; return { replies: [text(chatPhrase(language, 'gone'))] }; }
  const cart = await createChannelCart({ country: market.code, items, phone, source: chat.channel });
  chat.cart = [];
  return { replies: [{ ...text(chatPhrase(language, 'pay_link', { link: link(cart.path) })), link: link(cart.path) }] };
}

export function orderState(order) {
  if (['cancelled', 'expired', 'cancellation_pending'].includes(order.status) || order.fulfillmentState === 'cancelled') return 'cancelled';
  if (order.status === 'refunded') return 'refunded';
  if (order.fulfillmentState === 'delivered') return 'delivered';
  if (['shipped', 'partially_shipped', 'partially_delivered'].includes(order.fulfillmentState)) return 'shipped';
  if (['processing', 'ready', 'partially_ready'].includes(order.fulfillmentState)) return 'processing';
  if (['paid', 'partially_refunded'].includes(order.status)) return 'paid';
  if (order.status === 'confirmed') return 'confirmed';
  return 'pending_payment';
}

// Orders placed with this phone number, newest first. Gifts stay a surprise,
// so a gift's receiver never sees it here.
async function ordersView(phone, language) {
  const since = new Date(Date.now() - 180 * 86_400_000);
  const rows = await Order.find({ 'contact.phone': phone, createdAt: mongoose.trusted({ $gte: since }) }).sort({ createdAt: -1 }).limit(8).select('_id publicId status fulfillmentState createdAt').lean();
  const gifts = new Set((await GiftOrder.find({ orderId: mongoose.trusted({ $in: rows.map(row => row._id) }) }).select('orderId').lean()).map(row => String(row.orderId)));
  const orders = rows.filter(row => !gifts.has(String(row._id))).slice(0, 5);
  if (!orders.length) return { replies: [text(chatPhrase(language, 'orders_none'))] };
  const lines = orders.map(order => `${order.publicId}: ${chatPhrase(language, `status_${orderState(order)}`)}`).join('\n');
  return { replies: [text(chatPhrase(language, 'orders', { lines, link: link('/track-order') }))] };
}

function languageMenu(language) {
  return options(chatPhrase(language, 'language_pick'), Object.entries(CHAT_SHOP_LANGUAGES).map(([code, name]) => ({ id: `lang:${code}`, title: name })), { style: 'list', button: chatPhrase(language, 'menu_language') });
}

async function choose(chat, market, id, phone) {
  const language = chat.language;
  const [kind, first = '', second = ''] = String(id).split(':');
  // USSD opens on the menu, with the language choice since typing is slow there.
  if (id === 'menu:start') return { replies: [menu(language, chatPhrase(language, 'ussd_title'), { withLanguage: true })] };
  if (id === 'menu:search') return { replies: [{ ...text(chatPhrase(language, 'ask_search')), input: true }] };
  if (id === 'menu:orders') return ordersView(phone, language);
  if (id === 'menu:language') return { replies: [languageMenu(language)] };
  if (id === 'cart') return cartView(chat, market, language);
  if (id === 'pay') return payLink(chat, market, language, phone);
  if (id === 'clear') { chat.cart = []; return { replies: [menu(language, chatPhrase(language, 'cleared'))] }; }
  if (kind === 'lang' && CHAT_SHOP_LANGUAGES[first]) {
    chat.language = first; chat.languageChosen = true;
    return { replies: [menu(first, chatPhrase(first, 'language_set'))] };
  }
  if (kind === 'p' && first) return productView(chat, market, first, language);
  if ((kind === 'a' || kind === 'b') && first) return addToCart(chat, market, first, second, language, { buyNow: kind === 'b', phone });
  return { replies: [menu(language, chatPhrase(language, 'help'))] };
}

async function understand(chat, market, typed, phone, { command = handleCommand, assistant = {} } = {}) {
  const words = typed.trim().toLowerCase();
  if (LANGUAGE_WORDS[words]) return choose(chat, market, `lang:${LANGUAGE_WORDS[words]}`, phone);
  const request = chatRequest(chat, market);
  let result;
  try {
    result = await command(request, { text: typed.slice(0, 500), language: chat.languageChosen ? chat.language : '', context: {
      path: '/', productId: chat.lastProductId || '', lastQuery: chat.lastQuery || '', lastMaxPrice: chat.lastMaxPrice ?? null, resultCount: chat.results.length, signedIn: false, seller: false,
    } }, assistant);
  } catch (error) {
    if (error.code === 'AI_INPUT_BLOCKED') return { replies: [text(chatPhrase(chat.language, 'blocked'))] };
    throw error;
  }
  if (!chat.languageChosen && CHAT_SHOP_LANGUAGES[result.language]) chat.language = result.language;
  const language = chat.language;
  // The assistant counts results from 1, like people do.
  const pick = index => (index ? chat.results[index - 1] : null) || (index == null && chat.results.length === 1 ? chat.results[0] : null);
  const action = result.actions?.[0] || {};
  switch (result.intent) {
    case 'search': case 'more': case 'cheaper': {
      const products = (result.products || []).slice(0, 10);
      chat.lastQuery = String(result.query || '').slice(0, 120);
      chat.lastMaxPrice = result.maxPrice ?? null;
      chat.results = products.map(product => ({ productId: product.id, name: String(product.name).slice(0, 180), price: product.price }));
      return { replies: resultReply(chat, market, typed.trim().slice(0, 60), products, language) };
    }
    case 'open_result': {
      const row = pick(action.index);
      return row ? productView(chat, market, row.productId, language) : { replies: [text(chatPhrase(language, 'which'))] };
    }
    case 'add_to_cart': case 'buy_now': {
      const row = pick(action.index) || (action.index == null && chat.lastProductId ? { productId: chat.lastProductId } : null);
      if (!row) return { replies: [text(chatPhrase(language, 'which'))] };
      return addToCart(chat, market, row.productId, '', language, { buyNow: result.intent === 'buy_now', quantity: action.quantity, phone });
    }
    case 'open_cart': return cartView(chat, market, language);
    case 'checkout': case 'share_cart': return payLink(chat, market, language, phone);
    case 'track_order': case 'orders': return ordersView(phone, language);
    case 'set_language': {
      const next = CHAT_SHOP_LANGUAGES[result.language] ? result.language : language;
      chat.language = next; chat.languageChosen = true;
      return { replies: [menu(next, chatPhrase(next, 'language_set'))] };
    }
    case 'sell': case 'list_product': return { replies: [text(chatPhrase(language, 'sell', { link: link('/signup?role=seller') }))] };
    case 'greet': return { replies: [menu(language, chatPhrase(language, 'welcome'))] };
    default: return { replies: [menu(language, chatPhrase(language, 'help'))] };
  }
}

/**
 * One turn of the conversation. `choice` is a tapped button or list row;
 * `text` is what was typed. A typed number picks from the last options shown.
 */
export async function chatTurn({ channel, phone, phoneCountry = '', typed = '', choice = '' }, dependencies = {}) {
  const loaded = await loadChat({ phone, phoneCountry, channel });
  if (!loaded) return { replies: [text(chatPhrase('en', 'busy'))], language: 'en' };
  const { chat, market } = loaded;
  const firstTime = chat.isNew;
  chat.lastInboundAt = new Date();
  chat.expiresAt = new Date(Date.now() + CHAT_DAYS * 86_400_000);
  chat.messageCount += 1;
  // A cap on messages an hour keeps one number from running up AI costs.
  if (!chat.windowStartedAt || Date.now() - new Date(chat.windowStartedAt) > 3_600_000) { chat.windowStartedAt = new Date(); chat.windowCount = 0; }
  chat.windowCount += 1;
  if (chat.windowCount > HOURLY_MESSAGES) {
    await chat.save();
    return { replies: chat.windowCount === HOURLY_MESSAGES + 1 ? [text(chatPhrase(chat.language, 'slow_down'))] : [], language: chat.language };
  }
  const number = /^\s*(\d{1,2})\s*$/.exec(typed);
  if (!choice && number && chat.choices?.[Number(number[1]) - 1]) choice = chat.choices[Number(number[1]) - 1];
  let outcome;
  if (choice) outcome = await choose(chat, market, choice, phone);
  else if (firstTime && /^(hi|hello|hey|habari|jambo|mambo|gyebale|oli otya|bonjour|salut|salam|مرحبا|السلام عليكم)\b/i.test(typed.trim())) outcome = { replies: [menu(chat.language, chatPhrase(chat.language, 'welcome'))] };
  else outcome = await understand(chat, market, typed, phone, dependencies);
  // Typed numbers pick from the options shown last.
  const offered = [...outcome.replies].reverse().find(reply => reply.type === 'options');
  chat.choices = offered ? offered.options.map(option => option.id).slice(0, 10) : chat.choices;
  await chat.save();
  return { replies: outcome.replies, language: chat.language };
}
