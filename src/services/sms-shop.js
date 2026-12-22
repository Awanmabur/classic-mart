import { logger } from '../config/logger.js';
import { ShopChatInbound } from '../models/index.js';
import { africasTalking } from './africastalking.js';
import { chatPhrase } from './chat-shop-phrases.js';
import { canonicalChatPhone, chatTurn } from './chat-shop.js';

// Order by SMS or USSD: the same shopping chat as WhatsApp, for any phone.
// SMS shows choices as numbered lines; USSD shows short menus and sends the
// pay link by SMS, because a USSD screen cannot open links.

const SMS_MAX = 612; // four SMS parts
const USSD_MAX = 180;
const USSD_OPTIONS = 5;
const INBOUND_DAYS = 7;

const URL_LINE = /^\s*https?:\/\/\S+\s*$/;
const clip = (value, max) => (value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`);
const optionLine = (option, index) => `${index + 1}. ${option.title}${option.description ? ` (${option.description})` : ''}`;

/** All replies as one SMS, with choices as numbered lines. */
export function smsText(replies, language) {
  const parts = replies.map(reply => {
    if (reply.type !== 'options' || !reply.options.length) return reply.text;
    return `${reply.text}\n${chatPhrase(language, 'reply_number')}\n${reply.options.slice(0, 10).map(optionLine).join('\n')}`;
  }).filter(Boolean);
  return clip(parts.join('\n\n'), SMS_MAX);
}

/** One USSD screen: "CON" waits for an answer, "END" closes the session. */
export function ussdScreen(replies, language, { atMenu = false } = {}) {
  const lastReply = replies.at(-1);
  const body = replies.map(reply => String(reply.text || '').split('\n').filter(line => !URL_LINE.test(line)).join('\n')).join('\n').trim();
  if (lastReply?.type === 'options' && lastReply.options.length) {
    const lines = lastReply.options.slice(0, USSD_OPTIONS).map((option, index) => clip(optionLine({ title: option.title, description: lastReply.style === 'list' ? option.description : '' }, index), 40));
    if (!atMenu) lines.push(`0. ${chatPhrase(language, 'menu')}`);
    const menuText = lines.join('\n');
    // The menu always fits; the words above it are cut to what is left.
    const room = USSD_MAX - menuText.length - 1;
    const intro = room > 8 ? clip(body.split('\n').slice(0, 3).join('\n'), room) : '';
    return `CON ${intro ? `${intro}\n` : ''}${menuText}`;
  }
  const words = clip(body || chatPhrase(language, 'busy'), USSD_MAX);
  return lastReply?.input ? `CON ${words}` : `END ${words}`;
}

async function firstDelivery(messageId) {
  try {
    await ShopChatInbound.create({ messageId: `sms:${String(messageId).slice(0, 190)}`, expiresAt: new Date(Date.now() + INBOUND_DAYS * 86_400_000) });
    return true;
  } catch (error) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

/** An SMS to the shop's number. Each message is answered once. */
export async function handleIncomingSms(fields, { service = africasTalking, turn = chatTurn } = {}) {
  const sender = canonicalChatPhone(fields.from);
  const typed = String(fields.text || '').trim().slice(0, 500);
  if (!sender || !typed || !fields.id) return { answered: false };
  if (!(await firstDelivery(fields.id))) return { answered: false };
  try {
    const { replies, language } = await turn({ channel: 'sms', phone: sender.phone, phoneCountry: sender.country, typed });
    if (replies.length) await service.sendSms(sender.phone, smsText(replies, language));
    return { answered: replies.length > 0 };
  } catch (error) {
    logger.warn({ err: error, code: error?.code }, 'SMS order message could not be answered');
    await service.sendSms(sender.phone, chatPhrase('en', 'busy')).catch(() => {});
    return { answered: false };
  }
}

/**
 * One step of a USSD session. Africa's Talking sends everything typed in the
 * session joined by "*"; only the newest answer is new. 0 goes to the menu.
 */
export async function handleUssd(fields, { service = africasTalking, turn = chatTurn } = {}) {
  const sender = canonicalChatPhone(fields.phoneNumber);
  if (!sender) return `END ${chatPhrase('en', 'busy')}`;
  const answers = String(fields.text || '').split('*');
  const newest = answers.at(-1).trim().slice(0, 160);
  const start = !newest || newest === '0';
  try {
    const { replies, language } = await turn({ channel: 'sms', phone: sender.phone, phoneCountry: sender.country, ...(start ? { choice: 'menu:start' } : { typed: newest }) });
    if (!replies.length) return `END ${chatPhrase(language, 'slow_down')}`;
    const payLink = replies.find(reply => reply.link);
    if (payLink) {
      await service.sendSms(sender.phone, payLink.text);
      return `END ${clip(chatPhrase(language, 'ussd_sms_sent'), USSD_MAX)}`;
    }
    return ussdScreen(replies, language, { atMenu: start });
  } catch (error) {
    logger.warn({ err: error, code: error?.code }, 'USSD step could not be answered');
    return `END ${chatPhrase('en', 'busy')}`;
  }
}
