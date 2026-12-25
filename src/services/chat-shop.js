import mongoose from 'mongoose';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { hashToken } from '../core/crypto.js';
import { logger } from '../config/logger.js';
import { CountrySetting, Product, ProductVariant, ShopChat } from '../models/index.js';
import { checkoutChoice, checkoutContext, checkoutLocation, checkoutStep, checkoutText, pauseCheckout, repeatQuestion, startCheckout, startPayment } from './chat-checkout.js';
import { cancelFromChat, orderDetails, orderState, ordersView, pastOrderItems } from './chat-orders.js';
import { chatRequest, link, menu, money, options, text } from './chat-replies.js';
import { CHAT_SHOP_LANGUAGES, chatPhrase } from './chat-shop-phrases.js';
import { clearCart } from './checkout.js';
import { createChannelCart } from './shared-cart.js';
import { publishedProduct } from './storefront.js';
import { handleCommand } from './voice-assistant.js';

// Shopping by chat: the same conversation over WhatsApp and SMS. Each turn
// takes what the shopper typed or tapped and returns replies; the channel
// decides how to show them (WhatsApp buttons and lists, or numbered SMS).
// On WhatsApp the whole order can be placed in the chat (chat-checkout.js); by
// SMS and USSD it is finished on the site through a private link. Card and
// Mobile Money details are only ever typed on the payment page.

export { orderState };

const CHAT_DAYS = 30;
const MAX_QUANTITY = 20;
const HOURLY_MESSAGES = 60;
const RESULT_PAGE = 8; // how many the assistant returns at a time
const HISTORY_LINES = 10;
const FORGET = /^(forget me|(delete|clear|erase) my (details|data|information|chat)|futa taarifa zangu|nisahau|supprime(z)? mes donn[eé]es|oublie(z)?[- ]moi|احذف بياناتي)[.!]?$/i;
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

function resultReply(chat, market, query, products, language, { say = '', append = false } = {}) {
  if (!products.length) return [text(say || chatPhrase(language, 'found_none', { query }))];
  const rows = products.map(product => ({ id: `p:${product.id}`, title: product.name, description: `${money(product.price, market)}${product.stock > 0 && product.stock <= 5 ? ` · ${chatPhrase(language, 'few_left', { n: product.stock })}` : ''}` }));
  // A full page may have more behind it.
  if (products.length === RESULT_PAGE) rows.push({ id: 'more', title: chatPhrase(language, 'more') });
  chat.results = products.map(product => ({ productId: product.id, name: String(product.name).slice(0, 180), price: product.price }));
  chat.resultsShown = products.length + (append ? chat.resultsShown : 0);
  return [options(say || chatPhrase(language, 'found', { count: products.length, query }), rows, { style: 'list', button: chatPhrase(language, 'see_products'), header: query })];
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
  ], { image: product.image || '' })] };
}

function cartTotal(chat) { return chat.cart.reduce((sum, line) => sum + line.price * line.quantity, 0); }
function cartLines(chat, market) { return chat.cart.map((line, index) => `${index + 1}. ${line.name} × ${line.quantity}: ${money(line.price * line.quantity, market)}`).join('\n'); }

// Adds one product option to the chat cart. A product with several options
// (sizes, colours) asks which one first.
async function addToCart(chat, market, productId, variantId, language, { buyNow = false, quantity = 1, phone = '', profileName = '' } = {}) {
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
  if (buyNow) return pay(chat, market, phone, profileName);
  const count = chat.cart.reduce((sum, line) => sum + line.quantity, 0);
  return { replies: [options(chatPhrase(language, 'added', { name, count, total: money(cartTotal(chat), market) }), [
    { id: 'pay', title: chatPhrase(language, 'pay') },
    { id: 'menu:search', title: chatPhrase(language, 'keep_looking') },
    { id: 'cart', title: chatPhrase(language, 'menu_cart') },
  ])] };
}

function cartView(chat, market, language, { say = '' } = {}) {
  if (!chat.cart.length) return { replies: [menu(language, say || chatPhrase(language, 'cart_empty'))] };
  const body = chatPhrase(language, 'cart', { lines: cartLines(chat, market), total: money(cartTotal(chat), market) });
  return { replies: [options(say ? `${say}\n\n${body}` : body, [
    { id: 'pay', title: chatPhrase(language, 'pay') },
    { id: 'menu:search', title: chatPhrase(language, 'keep_looking') },
    { id: 'edit', title: chatPhrase(language, 'edit_cart') },
  ])] };
}

function cartEdit(chat, market, language) {
  if (!chat.cart.length) return cartView(chat, market, language);
  return { replies: [options(chatPhrase(language, 'edit_pick'), [
    ...chat.cart.slice(0, 9).map(line => ({ id: `l:${line.variantId}`, title: line.name, description: `${line.quantity} × ${money(line.price, market)}` })),
    { id: 'clear', title: chatPhrase(language, 'clear') },
  ], { style: 'list', button: chatPhrase(language, 'edit_cart') })] };
}

function lineEdit(chat, market, variantId, language) {
  const line = chat.cart.find(row => row.variantId === variantId);
  if (!line) return cartView(chat, market, language);
  return { replies: [options(chatPhrase(language, 'edit_line', { name: line.name, n: line.quantity }), [
    ...[1, 2, 3, 4, 5, 6, 10].map(count => ({ id: `q:${variantId}:${count}`, title: String(count) })),
    { id: `q:${variantId}:0`, title: chatPhrase(language, 'remove') },
  ], { style: 'list', button: chatPhrase(language, 'how_many') })] };
}

// Sets one cart line to a new count (0 removes it), within what is in stock.
// Returns a note for the shopper when they get fewer than they asked for.
async function setQuantity(chat, market, line, quantity, language) {
  if (quantity <= 0) { chat.cart = chat.cart.filter(row => row.variantId !== line.variantId); return ''; }
  const product = await publishedProduct(line.productId, market).catch(() => null);
  const stock = product?.variants?.find(row => row.id === line.variantId)?.stock || 0;
  if (stock <= 0) { chat.cart = chat.cart.filter(row => row.variantId !== line.variantId); return chatPhrase(language, 'gone'); }
  line.quantity = Math.max(1, Math.min(quantity, stock, MAX_QUANTITY));
  return stock < quantity ? chatPhrase(language, 'only_left', { n: line.quantity }) : '';
}

async function pay(chat, market, phone, profileName) {
  if (chat.channel !== 'whatsapp') return payLink(chat, market, chat.language, phone);
  return startCheckout(checkoutContext({ chat, market, phone, profileName, request: chatRequest(chat, market) }));
}

// Puts a past order's items back in the cart, at today's prices.
async function orderAgain(chat, market, orderId, language) {
  let added = 0;
  for (const item of await pastOrderItems(chat, orderId)) {
    const lines = chat.cart.length, units = chat.cart.reduce((sum, line) => sum + line.quantity, 0);
    await addToCart(chat, market, item.productId, item.variantId, language, { quantity: item.quantity });
    if (chat.cart.length > lines || chat.cart.reduce((sum, line) => sum + line.quantity, 0) > units) added += 1;
  }
  return added ? cartView(chat, market, language) : { replies: [text(chatPhrase(language, 'again_none'))] };
}

async function forget(chat, market) {
  const language = chat.language;
  await clearCart(chatRequest(chat, market));
  Object.assign(chat, { cart: [], results: [], choices: [], history: [], checkout: '', saved: '', lastQuery: '', lastProductId: '', lastMaxPrice: null, resultsShown: 0 });
  return { replies: [text(chatPhrase(language, 'forgotten'))], private: true };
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

function languageMenu(language) {
  return options(chatPhrase(language, 'language_pick'), Object.entries(CHAT_SHOP_LANGUAGES).map(([code, name]) => ({ id: `lang:${code}`, title: name })), { style: 'list', button: chatPhrase(language, 'menu_language') });
}

async function choose(chat, market, id, phone, { profileName = '', dependencies = {} } = {}) {
  const language = chat.language;
  if (id.startsWith('co:')) {
    // "Use the website" still hands over a private link to the same cart.
    if (id === 'co:site') { chat.checkout = ''; return payLink(chat, market, language, phone); }
    return checkoutChoice(checkoutContext({ chat, market, phone, profileName, request: chatRequest(chat, market) }), id);
  }
  // Any other button leaves an unfinished order waiting, with its answers.
  pauseCheckout(chat);
  const [kind, first = '', second = ''] = String(id).split(':');
  // USSD opens on the menu, with the language choice since typing is slow there.
  if (id === 'menu:start') return { replies: [menu(language, chatPhrase(language, 'ussd_title'), { withLanguage: true })] };
  if (id === 'menu:search') return { replies: [{ ...text(chatPhrase(language, 'ask_search')), input: true }] };
  if (id === 'menu:orders') return ordersView(chat, phone, { details: chat.channel === 'whatsapp' });
  if (id === 'menu:language') return { replies: [languageMenu(language)] };
  if (id === 'cart') return cartView(chat, market, language);
  if (id === 'pay') return pay(chat, market, phone, profileName);
  if (id === 'edit') return cartEdit(chat, market, language);
  if (id === 'more') return understand(chat, market, 'more', phone, dependencies);
  if (id === 'clear') { chat.cart = []; return { replies: [menu(language, chatPhrase(language, 'cleared'))] }; }
  if (kind === 'lang' && CHAT_SHOP_LANGUAGES[first]) {
    chat.language = first; chat.languageChosen = true;
    return { replies: [menu(first, chatPhrase(first, 'language_set'))] };
  }
  if (kind === 'l' && first) return lineEdit(chat, market, first, language);
  if (kind === 'q' && first) {
    const line = chat.cart.find(row => row.variantId === first);
    return cartView(chat, market, language, { say: line ? await setQuantity(chat, market, line, Number(second) || 0, language) : '' });
  }
  if (kind === 'o' && first) {
    const request = chatRequest(chat, market);
    if (second === 'pay') return startPayment(checkoutContext({ chat, market, phone, request }), first);
    if (second === 'again') return orderAgain(chat, market, first, language);
    if (second === 'cancel' || second === 'cancelyes') return cancelFromChat(chat, request, first, { sure: second === 'cancelyes' });
    return orderDetails(chat, market, first);
  }
  if (kind === 'p' && first) return productView(chat, market, first, language);
  if ((kind === 'a' || kind === 'b') && first) return addToCart(chat, market, first, second, language, { buyNow: kind === 'b', phone, profileName });
  return { replies: [menu(language, chatPhrase(language, 'help'))] };
}

const cartActionTypes = new Set(['add_to_cart', 'remove_from_cart', 'set_quantity', 'clear_cart']);

function cartLine(chat, action) {
  const named = String(action.name || '').toLowerCase();
  return chat.cart.find(line => action.variantId && line.variantId === action.variantId)
    || chat.cart.find(line => action.productId && line.productId === action.productId)
    || (Number.isInteger(action.index) ? chat.cart.at(action.index > 0 ? action.index - 1 : action.index) : null)
    || (named ? chat.cart.find(line => line.name.toLowerCase().includes(named)) : null)
    || (chat.cart.length === 1 ? chat.cart[0] : null);
}

// Asks the shared assistant. When the shopper or the day has used up the AI
// allowance, plain commands and searches still work without it.
async function askAssistant(command, request, input, assistant) {
  try { return await command(request, input, assistant); }
  catch (error) {
    if (!['AI_QUOTA_EXCEEDED', 'AI_BUDGET_EXCEEDED'].includes(error.code)) throw error;
    return command(request, input, { ...assistant, understand: async () => null, agent: async () => null });
  }
}

async function understand(chat, market, typed, phone, { command = handleCommand, assistant = {}, profileName = '' } = {}) {
  const words = typed.trim().toLowerCase();
  if (LANGUAGE_WORDS[words]) return choose(chat, market, `lang:${LANGUAGE_WORDS[words]}`, phone);
  if (FORGET.test(words)) return forget(chat, market);
  const request = chatRequest(chat, market);
  let result;
  try {
    result = await askAssistant(command, request, { text: typed.slice(0, 500), language: chat.languageChosen ? chat.language : '', context: {
      path: '/', productId: chat.lastProductId || '', lastQuery: chat.lastQuery || '', lastMaxPrice: chat.lastMaxPrice ?? null, resultCount: chat.resultsShown || chat.results.length, signedIn: false, seller: false,
      history: chat.history.map(row => ({ role: row.role, text: row.text })),
      results: chat.results.map(row => ({ id: row.productId, name: row.name, price: row.price })),
      cart: chat.cart.map(line => ({ name: line.name, quantity: line.quantity, productId: line.productId, variantId: line.variantId })),
    } }, assistant);
  } catch (error) {
    if (error.code === 'AI_INPUT_BLOCKED') return { replies: [text(chatPhrase(chat.language, 'blocked'))] };
    throw error;
  }
  if (!chat.languageChosen && CHAT_SHOP_LANGUAGES[result.language]) chat.language = result.language;
  const language = chat.language;
  const written = result.aiGenerated ? String(result.say || '').trim().slice(0, 1000) : '';
  // The assistant names a product, or counts results from 1, like people do.
  const pick = index => (index ? chat.results.at(index > 0 ? index - 1 : index) : null) || (index == null && chat.results.length === 1 ? chat.results[0] : null);
  const rowFor = action => (action.productId ? { productId: action.productId } : null) || pick(action.index) || (action.index == null && chat.lastProductId ? { productId: chat.lastProductId } : null);
  const actions = (result.actions || []).slice(0, 8);
  const action = actions[0] || {};
  const changes = actions.filter(row => cartActionTypes.has(row.type));
  // "Remove the rice and make the sandals three", or adding several at once.
  if (changes.length > 1 || (changes.length && changes[0].type !== 'add_to_cart')) {
    const notes = [];
    for (const change of changes) {
      if (change.type === 'clear_cart') { chat.cart = []; continue; }
      if (change.type === 'add_to_cart') {
        const row = rowFor(change);
        const outcome = row ? await addToCart(chat, market, row.productId, change.variantId || '', language, { quantity: change.quantity }) : null;
        // A size or colour to choose comes before the rest of the cart.
        if (outcome?.replies[0].style === 'list') return { replies: [...notes.map(text), ...outcome.replies] };
        if (outcome?.replies[0].type === 'text') notes.push(outcome.replies[0].text);
        continue;
      }
      const line = cartLine(chat, change);
      if (!line) return { replies: [text(chatPhrase(language, 'which')), ...cartEdit(chat, market, language).replies] };
      const note = await setQuantity(chat, market, line, change.type === 'remove_from_cart' ? 0 : Number(change.quantity) || 1, language);
      if (note) notes.push(note);
    }
    return cartView(chat, market, language, { say: notes.join('\n') });
  }
  switch (result.intent) {
    case 'search': case 'more': case 'cheaper': {
      const products = (result.products || []).slice(0, RESULT_PAGE);
      chat.lastQuery = String(result.query || chat.lastQuery || '').slice(0, 120);
      chat.lastMaxPrice = result.maxPrice ?? null;
      const shown = result.intent === 'search' ? typed.trim().slice(0, 60) : chat.lastQuery;
      return { replies: resultReply(chat, market, shown, products, language, { say: written, append: result.intent === 'more' }) };
    }
    case 'answer': {
      const products = (result.products || []).slice(0, RESULT_PAGE);
      // Said by the AI, or by the assistant asking the shopper to try again.
      const said = String(result.say || '').trim().slice(0, 1000);
      if (!said) return { replies: [menu(language, chatPhrase(language, 'help'))] };
      if (products.length) return { replies: resultReply(chat, market, chatPhrase(language, 'see_products'), products, language, { say: said }) };
      // Short replies the shopper may want next; a tap counts as typing it.
      const next = (result.suggestions || []).map(row => String(row || '').trim()).filter(row => row && row.length <= 20).slice(0, 3);
      return { replies: [next.length && chat.channel === 'whatsapp' ? options(said, [...new Set(next)].map(row => ({ id: `t:${row}`, title: row }))) : text(said)] };
    }
    case 'open_result': {
      const row = action.productId ? { productId: action.productId } : pick(action.index);
      return row ? productView(chat, market, row.productId, language) : { replies: [text(chatPhrase(language, 'which'))] };
    }
    case 'add_to_cart': case 'buy_now': {
      const row = rowFor(action);
      if (!row) return { replies: [text(chatPhrase(language, 'which'))] };
      return addToCart(chat, market, row.productId, action.variantId || '', language, { buyNow: result.intent === 'buy_now', quantity: action.quantity, phone, profileName });
    }
    case 'open_cart': return cartView(chat, market, language);
    case 'checkout': return pay(chat, market, phone, profileName);
    case 'share_cart': return payLink(chat, market, language, phone);
    case 'track_order': case 'orders': return ordersView(chat, phone, { details: chat.channel === 'whatsapp' });
    case 'buy_again': return orderAgain(chat, market, '', language);
    case 'support': return { replies: [text(written || chatPhrase(language, 'support', { link: link('/help') }))] };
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

// Typed words answer the question asked while an order is being finished.
// Anything else goes to the assistant, and the question is asked again.
async function reply(chat, market, typed, phone, { profileName, dependencies }) {
  const step = checkoutStep(chat);
  if (!step) return understand(chat, market, typed, phone, { ...dependencies, profileName });
  const context = checkoutContext({ chat, market, phone, profileName, request: chatRequest(chat, market) });
  const answered = await checkoutText(context, typed);
  if (answered) return { ...answered, private: true };
  const outcome = await understand(chat, market, typed, phone, { ...dependencies, profileName });
  // A question ("how long does it take?") goes straight back to the order.
  if (outcome.replies.every(row => row.type === 'text' || row.options?.[0]?.id.startsWith('t:')) && checkoutStep(chat) === step) {
    outcome.replies.push(...await repeatQuestion(checkoutContext({ chat, market, phone, profileName, request: chatRequest(chat, market) })));
  } else if (checkoutStep(chat) === step) pauseCheckout(chat);
  return outcome;
}

// Remembers the last few lines, except while an address or email is given.
function remember(chat, typed, replies) {
  const said = replies.map(row => row.text).filter(Boolean).join('\n');
  const lines = [{ role: 'shopper', text: typed }, { role: 'assistant', text: said }].map(row => ({ role: row.role, text: String(row.text || '').trim().slice(0, 500) })).filter(row => row.text);
  chat.history = [...chat.history.map(row => ({ role: row.role, text: row.text })), ...lines].slice(-HISTORY_LINES);
}

/**
 * One turn of the conversation. `choice` is a tapped button or list row;
 * `typed` is what was typed. A typed number picks from the last options shown.
 * `media` reads a voice note or photo; it runs only within the hourly limit.
 */
export async function chatTurn({ channel, phone, phoneCountry = '', profileName = '', typed = '', choice = '', location = null, media = null }, dependencies = {}) {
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
  let heard = '', seen = null;
  if (media) {
    try { seen = await media({ market, request: chatRequest(chat, market) }); }
    catch (error) {
      logger.warn({ err: error, code: error?.code }, 'Voice note or photo could not be read');
      seen = { failed: error.failedPhrase || 'typed_only' };
    }
    if (seen.failed) { await chat.save(); return { replies: [text(chatPhrase(chat.language, seen.failed))], language: chat.language }; }
    typed = heard = seen.heard || '';
  }
  if (choice.startsWith('t:')) { typed = choice.slice(2); choice = ''; }
  const number = /^\s*(\d{1,2})\s*$/.exec(typed);
  if (!choice && number && chat.choices?.[Number(number[1]) - 1]) choice = chat.choices[Number(number[1]) - 1];
  let outcome;
  if (seen?.products) {
    pauseCheckout(chat);
    chat.lastQuery = String(seen.query || '').slice(0, 120);
    outcome = { replies: resultReply(chat, market, seen.query || chatPhrase(chat.language, 'see_products'), seen.products.slice(0, RESULT_PAGE), chat.language, { say: seen.products.length ? chatPhrase(chat.language, 'photo_found') : chatPhrase(chat.language, 'photo_failed') }) };
  } else if (location) {
    outcome = await checkoutLocation(checkoutContext({ chat, market, phone, profileName, request: chatRequest(chat, market) }), location)
      || { replies: [text(chatPhrase(chat.language, 'location_later'))] };
    outcome.private = true;
  } else if (choice) outcome = await choose(chat, market, choice, phone, { profileName, dependencies });
  else if (firstTime && /^(hi|hello|hey|habari|jambo|mambo|gyebale|oli otya|bonjour|salut|salam|مرحبا|السلام عليكم)\b/i.test(typed.trim())) outcome = { replies: [menu(chat.language, chatPhrase(chat.language, 'welcome'))] };
  else outcome = await reply(chat, market, typed, phone, { profileName, dependencies });
  if (typed && !choice && !outcome.private && !checkoutStep(chat)) remember(chat, typed, outcome.replies);
  // Say what was heard, so a wrong word is easy to spot.
  if (heard) outcome.replies = [text(chatPhrase(chat.language, 'heard', { text: heard.slice(0, 300) })), ...outcome.replies];
  // Typed numbers pick from the options shown last, unless a question such as
  // the address is waiting for its answer.
  const offered = [...outcome.replies].reverse().find(reply => reply.type === 'options');
  chat.choices = offered ? offered.options.map(option => option.id).slice(0, 10) : checkoutStep(chat) ? [] : chat.choices;
  await chat.save();
  return { replies: outcome.replies, language: chat.language };
}
