import mongoose from 'mongoose';
import { z } from 'zod';
import { logger } from '../config/logger.js';
import { randomToken } from '../core/crypto.js';
import { Order } from '../models/index.js';
import { chatPhrase } from './chat-shop-phrases.js';
import { chatSessionKey, link, linkButton, menu, money, moneyMinor, options, readPrivate, text, writePrivate } from './chat-replies.js';
import { addCartItem, applyCartPromotionCode, checkoutOptions, clearCart, currencyFactor, placeOrder, reviewCheckout } from './checkout.js';
import { initiatePayment } from './payments.js';
import { parseCommand } from './voice-assistant.js';

// Finishing an order inside WhatsApp. This file only asks the questions: the
// cart, prices, stock, delivery fees, discounts, tax, the order and its
// payment all come from the same services the website's checkout uses.
// Card and Mobile Money details are typed on the payment page, never here.

const HOURLY_ORDERS = 12; // the same limit guests have on the website
const PAYMENTS = ['mobile', 'card', 'cod'];
const COMMANDS = new Set(['search', 'cheaper', 'open_cart', 'orders', 'track_order', 'add_to_cart', 'buy_now', 'help', 'support', 'set_language', 'buy_again', 'sell']);
const CODE = /^(?:promo|discount|coupon|voucher)?\s*(?:code|coupon|voucher|msimbo|koodi)\s*:?\s+([A-Za-z0-9_-]{2,40})$/i;
const EMAIL = /[^\s,;<>()]+@[^\s,;<>()]+\.[^\s,;<>()]{2,}/;
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const tidy = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

/** One order in progress for this chat. `state` is kept encrypted between messages. */
export function checkoutContext({ chat, market, phone, request, profileName = '' }) {
  const state = readPrivate(chat.checkout);
  if (state?.sessionReview) request.session.checkoutReview = state.sessionReview;
  const say = (key, values) => chatPhrase(chat.language, key, values);
  return { chat, market, phone, request, profileName, state, say };
}

function keep(context) {
  const { chat, state, request } = context;
  if (state) state.sessionReview = request.session.checkoutReview || null;
  chat.checkout = writePrivate(state);
}
const finish = (context, replies) => { keep(context); return { replies }; };

/** The shopper went to do something else; their answers so far are kept. */
export function pauseCheckout(chat) {
  const state = readPrivate(chat.checkout);
  if (!state?.step) return;
  state.step = '';
  chat.checkout = writePrivate(state);
}
export const checkoutStep = chat => readPrivate(chat.checkout)?.step || '';

export async function startCheckout(context) {
  const { chat, state, say } = context;
  if (!chat.cart.length) { context.state = null; return finish(context, [menu(chat.language, say('cart_empty'))]); }
  if (!state) {
    context.state = { step: '' };
    const saved = readPrivate(chat.saved);
    if (saved?.fullName && saved.city && saved.address) {
      context.state.step = 'saved';
      return finish(context, [options(say('use_saved', { name: saved.fullName, address: saved.address, city: saved.city }), [
        { id: 'co:same', title: say('same_place') }, { id: 'co:new', title: say('new_place') }, { id: 'co:site', title: say('use_site') },
      ])]);
    }
  }
  return nextStep(context);
}

// The site's own list of delivery areas, fees, pickup points and payments.
async function choicesFor(context) {
  const { chat, market, request, state, say } = context;
  const site = await checkoutOptions(request, state.city || '');
  const zone = site.zones.find(row => row.matchesCity);
  const factor = currencyFactor(market.currency);
  const goodsMinor = chat.cart.reduce((sum, line) => sum + line.price * line.quantity, 0) * factor;
  const free = site.freeStandardShippingThresholdMinor > 0 && goodsMinor >= site.freeStandardShippingThresholdMinor;
  const fee = minor => (minor > 0 ? moneyMinor(minor, market) : say('free'));
  const allowed = market.delivery || {};
  const delivery = [];
  if (zone && allowed.standardEnabled !== false) {
    delivery.push({ id: 'standard', title: say('standard'), description: fee(free ? 0 : zone.standardFeeMinor) });
    if (site.sharedDelivery && !free) delivery.push({ id: 'shared', title: say('shared'), description: `${fee(site.sharedDelivery.feeMinor)} · ${say('shared_day', { day: site.sharedDelivery.runDate })}` });
  }
  if (zone && allowed.expressEnabled !== false) delivery.push({ id: 'express', title: say('express'), description: fee(zone.expressFeeMinor) });
  if (site.pickupPoints.length && allowed.pickupEnabled !== false) delivery.push({ id: 'pickup', title: say('pickup'), description: say('free') });
  const points = [...site.pickupPoints].sort((a, b) => Number(same(b.city, state.city)) - Number(same(a.city, state.city)));
  const point = points.find(row => row.id === state.pickupPointId);
  const payments = PAYMENTS.filter(method => site.payments?.[method] && !(method === 'cod' && point?.agent));
  return { cities: [...new Set(site.zones.flatMap(row => row.cities))], zone, delivery, points, point, payments };
}

// Asks for the first thing still missing, or shows the order to confirm.
async function nextStep(context, { lead = [], tries = 0 } = {}) {
  const { chat, state, say } = context;
  const ask = (step, reply) => { state.step = step; return finish(context, [...lead, reply]); };
  if (tries > 2) return handOver(context);
  const site = { id: 'co:site', title: say('use_site') };
  const choices = await choicesFor(context);
  if (!choices.cities.length && !choices.points.length) return handOver(context);

  if (!state.fullName) {
    const profile = tidy(context.profileName, 14);
    const usable = profile.length >= 3 && profile === tidy(context.profileName, 120) && /^[\p{L}\p{M}'. -]+$/u.test(profile);
    return ask('name', options(say('ask_name'), [...(usable ? [{ id: 'co:name', title: say('use_name', { name: profile }) }] : []), site]));
  }
  if (!state.city) {
    if (!choices.cities.length) return ask('city', text(say('ask_city')));
    return ask('city', options(say('ask_city'), choices.cities.slice(0, 10).map(city => ({ id: `co:city:${city}`, title: city })), { style: choices.cities.length > 3 ? 'list' : 'buttons', button: say('towns') }));
  }
  if (state.delivery && !choices.delivery.some(row => row.id === state.delivery)) state.delivery = '';
  if (!state.delivery) {
    if (!choices.delivery.length) { state.city = ''; return nextStep(context, { lead, tries: tries + 1 }); }
    if (choices.delivery.length > 1) return ask('delivery', options(say('ask_delivery'), choices.delivery.map(row => ({ ...row, id: `co:del:${row.id}` })), { style: 'list', button: say('delivery') }));
    state.delivery = choices.delivery[0].id;
  }
  if (state.delivery === 'pickup') {
    if (!choices.point) {
      return ask('pickup', options(say('ask_pickup'), choices.points.slice(0, 10).map(point => ({ id: `co:pt:${point.id}`, title: point.name, description: [point.address, point.city].filter(Boolean).join(', ') })), { style: 'list', button: say('pickup_points') }));
    }
  } else if (!state.address) return ask('address', text(say('ask_address', { city: state.city })));
  if (state.payment && !choices.payments.includes(state.payment)) state.payment = '';
  if (!state.payment) {
    if (!choices.payments.length) return handOver(context);
    if (choices.payments.length > 1) return ask('payment', options(say('ask_payment'), choices.payments.map(method => ({ id: `co:pay:${method}`, title: say(method) }))));
    state.payment = choices.payments[0];
  }
  if (!state.email) return ask('email', text(say('ask_email')));
  return showReview(context, choices, { lead, tries });
}

function handOver(context) {
  context.state = null;
  return finish(context, [options(context.say('not_here'), [{ id: 'co:site', title: context.say('use_site') }, { id: 'cart', title: context.say('menu_cart') }])]);
}

// The chat's cart becomes the site's cart, line by line, with the site's own
// stock and price checks. Anything that changed is told to the shopper.
async function syncCart({ chat, request, market }) {
  await clearCart(request);
  const changed = [];
  let view = null;
  for (const line of [...chat.cart]) {
    const drop = () => { chat.cart = chat.cart.filter(row => row.variantId !== line.variantId); changed.push(line.name); };
    try {
      view = await addCartItem(request, { productId: line.productId, variantId: line.variantId, quantity: line.quantity });
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      const left = Number(/Only (\d+) item/.exec(error.message)?.[1] || 0);
      if (error.code !== 'INSUFFICIENT_STOCK' || !left) { drop(); continue; }
      view = await addCartItem(request, { productId: line.productId, variantId: line.variantId, quantity: Math.min(left, line.quantity) });
      line.quantity = Math.min(left, line.quantity);
      changed.push(line.name);
    }
  }
  for (const item of view?.items || []) {
    const line = chat.cart.find(row => row.variantId === item.variantId);
    if (line && line.price !== item.price) { line.price = item.price; if (!changed.includes(line.name)) changed.push(line.name); }
  }
  return { changed, lines: chat.cart.map((line, index) => `${index + 1}. ${line.name} × ${line.quantity}: ${money(line.price * line.quantity, market)}`).join('\n') };
}

function checkoutInput({ state, phone, market }, point) {
  return {
    deliveryMethod: state.delivery === 'shared' ? 'standard' : state.delivery,
    sharedDelivery: state.delivery === 'shared',
    paymentMethod: state.payment,
    city: state.city,
    pickupPointId: state.delivery === 'pickup' ? state.pickupPointId : '',
    contact: { fullName: state.fullName, email: state.email, phone, city: state.city, country: market.code, note: '',
      address: state.delivery === 'pickup' ? tidy(`Collect at ${point?.name || 'pickup point'}`, 240) : state.address },
    rewardPublicId: '', addressPublicId: '',
  };
}

async function showReview(context, choices, { lead = [], tries = 0 } = {}) {
  const { chat, market, request, state, say } = context;
  const { changed, lines } = await syncCart(context);
  if (!chat.cart.length) {
    context.state = null;
    return finish(context, [menu(chat.language, say('gone'))]);
  }
  if (changed.length) lead = [...lead, text(say('stock_changed', { names: changed.join(', ') }))];
  const input = checkoutInput(context, choices.point);
  let review;
  try { review = await reviewCheckout(request, input); }
  catch (error) {
    if (!error.status || error.status >= 500) throw error;
    // Ask again for the one answer the site no longer accepts.
    if (/^DELIVERY_/.test(error.code)) { state.delivery = ''; state.city = ''; }
    else if (/^PICKUP_/.test(error.code)) { state.delivery = ''; state.pickupPointId = ''; }
    else if (/^PAYMENT_/.test(error.code)) state.payment = '';
    else { logger.warn({ code: error.code }, 'Chat checkout could not be reviewed'); return handOver(context); }
    return nextStep(context, { lead, tries: tries + 1 });
  }
  const { totals } = review;
  state.step = 'review';
  state.checkoutId = review.checkoutId;
  state.input = input;
  const body = say('review', {
    lines, subtotal: moneyMinor(totals.subtotalMinor, market),
    discount: totals.discountMinor > 0 ? `\n${say('discount', { amount: moneyMinor(totals.discountMinor, market) })}` : '',
    shipping: totals.shippingMinor > 0 ? moneyMinor(totals.shippingMinor, market) : say('free'),
    tax: totals.taxMinor > 0 ? `\n${say('tax', { amount: moneyMinor(totals.taxMinor, market) })}` : '',
    total: moneyMinor(totals.totalMinor, market), name: state.fullName, address: input.contact.address, city: state.city,
    delivery: say(state.delivery), payment: say(state.payment), email: state.email, terms: link('/terms'),
  });
  return finish(context, [...lead, options(body, [
    { id: `co:place:${review.checkoutId}`, title: say('place') }, { id: 'co:edit', title: say('change') }, { id: 'co:cancel', title: say('cancel') },
  ])]);
}

async function place(context, checkoutId) {
  const { chat, request, state, say } = context;
  // A second tap on the same button finds the order the first one placed.
  const placed = checkoutId && await Order.findOne({ idempotencyKey: `chat-order-${checkoutId}`, sessionKey: chatSessionKey(chat) }).select('publicId').lean();
  if (placed && state?.checkoutId !== checkoutId) return startPayment(context, placed.publicId);
  if (!state?.input || state.checkoutId !== checkoutId) return state ? nextStep(context, { lead: [text(say('old_button'))] }) : { replies: [menu(chat.language, say('old_button'))] };
  const recent = await Order.countDocuments({ sessionKey: chatSessionKey(chat), createdAt: mongoose.trusted({ $gte: new Date(Date.now() - 3_600_000) }) });
  if (recent >= HOURLY_ORDERS) return { replies: [text(say('many_orders'))] };
  let order;
  try {
    order = await placeOrder(request, { ...state.input, checkoutId, idempotencyKey: `chat-order-${checkoutId}`, whatsappUpdates: chat.channel === 'whatsapp' });
  } catch (error) {
    if (!error.status || error.status >= 500) throw error;
    // Price, stock or delivery moved since the shopper saw the total: never
    // place it at a different total, show the new one instead.
    delete request.session.checkoutReview;
    return nextStep(context, { lead: [text(say('review_again'))] });
  }
  chat.saved = writePrivate({ fullName: state.fullName, email: state.email, city: state.city,
    address: state.address || readPrivate(chat.saved)?.address || '' });
  chat.cart = [];
  context.state = null;
  keep(context);
  return startPayment(context, order.id);
}

/** Confirms cash on delivery, or opens the site's payment page for this order. */
export async function startPayment({ chat, market, request, say }, orderId) {
  const order = await Order.findOne({ publicId: orderId, sessionKey: chatSessionKey(chat) }).lean();
  if (!order) return { replies: [text(say('orders_none'))] };
  const total = moneyMinor(order.totals.totalMinor, market);
  const see = { id: `o:${orderId}`, title: say('menu_orders') };
  if (order.status !== 'pending_payment') return { replies: [options(say(order.status === 'expired' ? 'pay_expired' : 'already_paid', { id: orderId }), order.status === 'expired' ? [{ id: `o:${orderId}:again`, title: say('order_again') }] : [see])] };
  let payment;
  try { payment = await initiatePayment(request, { orderId, idempotencyKey: `chat-pay-${randomToken(12)}` }); }
  catch (error) {
    if (error.code === 'RESERVATION_EXPIRED') return { replies: [options(say('pay_expired', { id: orderId }), [{ id: `o:${orderId}:again`, title: say('order_again') }])] };
    logger.warn({ err: error, code: error?.code, order: orderId }, 'Chat payment could not start');
    return { replies: [options(say('pay_failed', { id: orderId }), [{ id: `o:${orderId}:pay`, title: say('try_again') }, see])] };
  }
  if (payment.checkoutUrl) {
    const label = say('pay_button', { total });
    return { replies: [linkButton(say('placed_pay', { id: orderId, total }), label.length <= 20 ? label : say('pay_short'), payment.checkoutUrl)] };
  }
  // The shopper is told here, so the update worker need not say it again.
  await Order.updateOne({ _id: order._id, 'whatsappUpdates.open': true }, { $set: { 'whatsappUpdates.lastState': 'confirmed' } });
  return { replies: [options(say('placed_cod', { id: orderId, total }), [see, { id: 'menu:search', title: say('keep_looking') }])] };
}

const FIELDS = ['name', 'city', 'delivery', 'payment', 'email', 'code', 'cart'];
/** A tapped button or row whose id starts with "co:". */
export async function checkoutChoice(context, id) {
  const { chat, state, say } = context;
  const [, kind, ...rest] = id.split(':');
  const value = rest.join(':');
  if (kind === 'cancel') { context.state = null; delete context.request.session.checkoutReview; return finish(context, [menu(chat.language, say('stopped'))]); }
  if (kind === 'place') return place(context, value);
  if (!state) return startCheckout(context);
  switch (kind) {
    case 'same': { const { fullName, email, city, address } = readPrivate(chat.saved) || {}; Object.assign(state, { fullName, email, city, address }); break; }
    case 'new': break;
    case 'name': state.fullName = tidy(context.profileName, 120); break;
    case 'city': if (!same(value, state.city)) Object.assign(state, { city: tidy(value, 120), address: '', delivery: '' }); break;
    case 'collect': Object.assign(state, { city: state.typedCity || state.city, delivery: 'pickup' }); break;
    case 'del': state.delivery = value; state.pickupPointId = ''; break;
    case 'pt': state.pickupPointId = value; break;
    case 'pay': state.payment = PAYMENTS.includes(value) ? value : ''; break;
    case 'edit':
      state.step = 'edit';
      return finish(context, [options(say('change_what'), FIELDS.map(field => ({ id: `co:f:${field}`, title: say(`field_${field}`) })), { style: 'list', button: say('change') })]);
    case 'f':
      if (value === 'code') { state.step = 'code'; return finish(context, [text(say('ask_code'))]); }
      if (value === 'name') state.fullName = '';
      if (value === 'city') Object.assign(state, { city: '', address: '', delivery: '' });
      if (value === 'delivery') Object.assign(state, { delivery: '', pickupPointId: '' });
      if (value === 'payment') state.payment = '';
      if (value === 'email') state.email = '';
      break;
    default: break;
  }
  return nextStep(context);
}

const emailIn = value => { const found = EMAIL.exec(value)?.[0]?.replace(/[.,;]+$/, ''); return found && z.email().max(254).safeParse(found).success ? found.toLowerCase() : ''; };
const goodName = value => value.length >= 2 && value.length <= 120 && /\p{L}{2}/u.test(value) && !/[\d@?]/.test(value);

// "Sarah Nakato, Ntinda near Shell, Kampala, sarah@example.com" answers
// several questions at once.
function readDetails(typed, cities) {
  const email = emailIn(typed);
  const parts = typed.replace(EMAIL, ' ').split(/[,\n;]+/).map(part => tidy(part, 240)).filter(Boolean);
  if (parts.length < 2 || !goodName(parts[0])) return null;
  const at = parts.findIndex((part, index) => index > 0 && cities.some(city => same(city, part)));
  const city = at > 0 ? cities.find(row => same(row, parts[at])) : '';
  // Without a town or email it may just be a name written with a comma.
  if (!city && !email) return null;
  const address = parts.filter((_, index) => index > 0 && index !== at).join(', ').slice(0, 240);
  return { fullName: parts[0], ...(email ? { email } : {}), ...(city ? { city } : {}), ...(address.length >= 4 ? { address } : {}) };
}

/**
 * What was typed while an order is being finished. Returns null when it is
 * not an answer to the question asked, so the assistant can deal with it.
 */
export async function checkoutText(context, typed) {
  const { state, say, request } = context;
  const answer = tidy(typed, 240);
  const command = parseCommand(typed);
  if (command.intent === 'stop') return checkoutChoice(context, 'co:cancel');
  if (/[?؟]\s*$/.test(typed)) return null;
  const code = state.step === 'code' ? answer : CODE.exec(answer)?.[1];
  if (code) {
    state.step = '';
    try { await syncCart(context); await applyCartPromotionCode(request, code); }
    catch (error) { if (!error.status || error.status >= 500) throw error; return nextStep(context, { lead: [text(say('code_bad'))] }); }
    return nextStep(context);
  }
  if (state.step !== 'address' && command.confidence >= 0.85 && COMMANDS.has(command.intent)) return null;
  switch (state.step) {
    case 'saved':
      if (command.intent === 'yes') return checkoutChoice(context, 'co:same');
      if (command.intent === 'no') return checkoutChoice(context, 'co:new');
      return null;
    case 'name': {
      const { cities } = await choicesFor(context);
      const details = readDetails(typed, cities);
      if (details) Object.assign(state, details);
      else if (goodName(answer)) state.fullName = answer;
      else return finish(context, [text(say('ask_name_again'))]);
      return nextStep(context);
    }
    case 'city': {
      const { cities, points } = await choicesFor(context);
      const parts = answer.split(',').map(part => part.trim()).filter(Boolean);
      const city = cities.find(row => parts.some(part => same(row, part)));
      if (city) {
        const address = parts.filter(part => !same(part, city)).join(', ');
        Object.assign(state, { city, address: address.length >= 4 ? address : '', delivery: '' });
        return nextStep(context);
      }
      state.typedCity = tidy(answer, 120);
      const shown = cities.slice(0, 40).join(', ');
      const collect = points.length && context.market.delivery?.pickupEnabled !== false && answer.length >= 2 ? [{ id: 'co:collect', title: say('pickup') }] : [];
      if (!cities.length && collect.length) return checkoutChoice(context, 'co:collect');
      const body = say('city_unknown', { city: state.typedCity, cities: shown });
      return finish(context, [options(body, [...collect, ...cities.slice(0, collect.length ? 9 : 10).map(row => ({ id: `co:city:${row}`, title: row }))], { style: 'list', button: say('towns') })]);
    }
    case 'address':
      if (answer.length < 4) return finish(context, [text(say('ask_address', { city: state.city }))]);
      state.address = answer;
      return nextStep(context);
    case 'email': {
      const email = emailIn(answer);
      if (!email) return finish(context, [text(say('ask_email_again'))]);
      state.email = email;
      return nextStep(context);
    }
    case 'payment': {
      const method = [['cod', /\b(cash|cod|delivery|pesa taslimu|ukipokea|esp[eè]ces|livraison)\b|نقد|الاستلام/i], ['mobile', /\b(mobile|momo|mtn|airtel|m-?pesa|money)\b|محفظة/i], ['card', /\b(card|visa|mastercard|kadi|kaadi|carte)\b|بطاقة/i]].find(([, words]) => words.test(answer))?.[0];
      if (!method) return null;
      state.payment = method;
      return nextStep(context);
    }
    case 'review':
      if (command.intent === 'yes') return place(context, state.checkoutId);
      if (command.intent === 'no') return checkoutChoice(context, 'co:edit');
      if (command.intent === 'checkout') return nextStep(context);
      return null;
    default: return null;
  }
}

/** Asks the current question again, after the shopper asked something else. */
export async function repeatQuestion(context) {
  if (!context.state) return [];
  return (await nextStep(context)).replies;
}

/** A location pin sent from the phone, used as the delivery address. */
export async function checkoutLocation(context, location) {
  const { state, say } = context;
  if (state?.step !== 'address') return null;
  const latitude = Number(location?.latitude), longitude = Number(location?.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return { replies: [text(say('ask_address', { city: state.city }))] };
  const pin = `https://maps.google.com/?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
  const place = tidy([location.name, location.address].filter(Boolean).join(', '), 240 - pin.length - 1);
  state.address = `${place} ${pin}`.trim();
  return nextStep(context);
}
