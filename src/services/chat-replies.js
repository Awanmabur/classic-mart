import { env } from '../config/env.js';
import { decryptSensitive, encryptSensitive } from '../core/sensitive.js';
import { chatPhrase } from './chat-shop-phrases.js';
import { currencyFactor } from './checkout.js';

// What every part of shopping by chat shares: the reply shapes, prices in the
// shopper's market, and the pretend request the site's own services expect.

export function money(value, market) {
  try { return new Intl.NumberFormat(market.locale || 'en', { style: 'currency', currency: market.currency, maximumFractionDigits: 0 }).format(value); }
  catch { return `${market.currency} ${Math.round(value).toLocaleString('en')}`; }
}
export const moneyMinor = (minor, market) => money(Number(minor || 0) / currencyFactor(market.currency), market);
export const link = path => `${env.baseUrl}${path}`;

// A guest in the shopper's market, with a session key that stands for this
// chat. The site's cart, checkout and order rules then apply unchanged.
export const chatSessionKey = chat => `chat:${chat.phoneHash.slice(0, 40)}`;
export function chatRequest(chat, market) {
  const key = chatSessionKey(chat);
  return { country: market, user: null, session: { cartKey: key }, sessionID: key, ip: '', headers: {}, get: () => '' };
}

// Replies are plain data: text, text with options (buttons or a list), or
// text with one link button. Each channel shows them its own way.
export const text = body => ({ type: 'text', text: body });
export const options = (body, items, { style = 'buttons', button = '', header = '', image = '' } = {}) => ({ type: 'options', text: body, options: items, style, button, header, ...(image ? { image } : {}) });
export const linkButton = (body, button, url) => ({ type: 'link', text: body, button, link: url });

export function menu(language, body, { withLanguage = false } = {}) {
  return options(body, [
    { id: 'menu:search', title: chatPhrase(language, 'menu_search') },
    { id: 'cart', title: chatPhrase(language, 'menu_cart') },
    { id: 'menu:orders', title: chatPhrase(language, 'menu_orders') },
    ...(withLanguage ? [{ id: 'menu:language', title: chatPhrase(language, 'menu_language') }] : []),
  ]);
}

// Names, addresses and emails are kept encrypted, and go when the chat goes.
export function readPrivate(value) {
  if (!value) return null;
  try { return JSON.parse(decryptSensitive(value)); } catch { return null; }
}
export const writePrivate = value => (value ? encryptSensitive(JSON.stringify(value)) : '');
