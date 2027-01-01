import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { Order, ShopChat, ShopChatInbound } from '../models/index.js';
import { orderState } from './chat-orders.js';
import { chatPhrase } from './chat-shop-phrases.js';
import { canonicalChatPhone, chatPhoneHash, chatTurn } from './chat-shop.js';
import { LIMITS, whatsapp, whatsappConfigured } from './whatsapp.js';
import { pictureFor, readShopperMedia } from './whatsapp-media.js';

// Shop on WhatsApp: turns Meta's webhook into chat turns and the replies into
// WhatsApp buttons and lists, and keeps opted-in buyers posted on their orders.

const INBOUND_DAYS = 7;
const STALE_MESSAGE_MS = 24 * 3_600_000;
const FREE_REPLY_WINDOW_MS = 24 * 3_600_000;
const MAX_MESSAGES_PER_CALL = 20;

/** What the shopper sent: a tap, typed text, a voice note, a photo or a location. */
export function readIncoming(message) {
  if (message?.type === 'text') return { typed: String(message.text?.body || '').slice(0, 1000) };
  if (message?.type === 'interactive') {
    const reply = message.interactive?.button_reply || message.interactive?.list_reply;
    return reply?.id ? { choice: String(reply.id).slice(0, 200) } : null;
  }
  // A quick-reply button on a template message.
  if (message?.type === 'button') return { typed: String(message.button?.text || message.button?.payload || '').slice(0, 200) };
  if (message?.type === 'audio' && message.audio?.id) return { file: { kind: 'voice', id: String(message.audio.id) } };
  if (message?.type === 'image' && message.image?.id) return { file: { kind: 'photo', id: String(message.image.id), caption: String(message.image.caption || '').slice(0, 300) } };
  if (message?.type === 'location') return { location: message.location || {} };
  if (message?.type === 'reaction') return null; // A thumbs-up needs no answer.
  return { unsupported: true };
}

/** Every message in a webhook call, oldest first, with who sent it. */
export function incomingMessages(payload) {
  const rows = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages') continue;
      const value = change.value || {};
      if (env.whatsapp.phoneNumberId && value.metadata?.phone_number_id && String(value.metadata.phone_number_id) !== env.whatsapp.phoneNumberId) continue;
      for (const message of Array.isArray(value.messages) ? value.messages : []) {
        const contact = (Array.isArray(value.contacts) ? value.contacts : []).find(row => row?.wa_id === message?.from);
        if (message?.id && message?.from) rows.push({ ...message, profileName: String(contact?.profile?.name || '').slice(0, 120) });
      }
    }
  }
  return rows.sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0)).slice(0, MAX_MESSAGES_PER_CALL);
}

// Meta reports a message it could not deliver on a later call.
function logFailedDeliveries(payload) {
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const status of Array.isArray(change?.value?.statuses) ? change.value.statuses : []) {
        if (status?.status === 'failed') logger.warn({ code: status.errors?.[0]?.code, title: String(status.errors?.[0]?.title || '').slice(0, 160) }, 'WhatsApp could not deliver a message');
      }
    }
  }
}

// One shopper's messages are answered in order, one at a time, so two quick
// taps never work on the same cart at once.
const lanes = new Map();
function inOrder(key, work) {
  const run = (lanes.get(key) || Promise.resolve()).then(work, work);
  const settled = run.catch(() => {});
  lanes.set(key, settled);
  settled.then(() => { if (lanes.get(key) === settled) lanes.delete(key); });
  return run;
}

async function firstDelivery(messageId) {
  try {
    await ShopChatInbound.create({ messageId: String(messageId).slice(0, 200), expiresAt: new Date(Date.now() + INBOUND_DAYS * 86_400_000) });
    return true;
  } catch (error) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

/** Sends the engine's replies with WhatsApp's own buttons and lists. */
export async function deliverReplies(service, to, replies) {
  for (const reply of replies) {
    let body = reply.text;
    // Buttons and lists hold less text than a plain message, so a long cart or
    // order goes first in full and the buttons follow its last lines.
    if (['options', 'link'].includes(reply.type) && body.length > LIMITS.body) {
      await service.sendText(to, body);
      body = body.split('\n').slice(-2).join('\n').slice(-LIMITS.body);
    }
    if (reply.type === 'link') {
      await service.sendLink(to, body, reply.button, reply.link);
    } else if (reply.type === 'options' && reply.options.length) {
      const items = reply.options.slice(0, LIMITS.rows);
      if (reply.style === 'buttons' && items.length <= LIMITS.buttons) await service.sendButtons(to, body, items, { imageId: reply.image ? await pictureFor(service, reply.image) : '' });
      else await service.sendList(to, body, reply.button || chatPhrase('en', 'options'), items, { header: reply.header || '' });
    } else if (reply.text) {
      await service.sendText(to, reply.text);
    }
  }
}

async function answer(message, { service, turn }) {
  const sender = canonicalChatPhone(message.from);
  const incoming = readIncoming(message);
  if (!incoming) return false;
  try {
    // Shown while the answer is prepared; the answer never waits for it.
    service.showTyping(message.id).catch(() => {});
    if (incoming.unsupported) {
      const chat = await ShopChat.findOne({ phoneHash: chatPhoneHash(sender.phone) }).select('language').lean();
      await service.sendText(sender.phone, chatPhrase(chat?.language || 'en', 'typed_only'));
      return true;
    }
    const { file, ...said } = incoming;
    const { replies } = await turn({ channel: 'whatsapp', phone: sender.phone, phoneCountry: sender.country, profileName: message.profileName, ...said,
      ...(file ? { media: context => readShopperMedia(service, file, context) } : {}) });
    await deliverReplies(service, sender.phone, replies);
    return true;
  } catch (error) {
    logger.warn({ err: error, code: error?.code }, 'WhatsApp message could not be answered');
    const chat = await ShopChat.findOne({ phoneHash: chatPhoneHash(sender.phone) }).select('language').lean().catch(() => null);
    await service.sendText(sender.phone, chatPhrase(chat?.language || 'en', 'busy')).catch(() => {});
    return false;
  }
}

/** Handles one webhook call. Each message is answered once, in order. */
export async function handleWhatsAppWebhook(payload, { service = whatsapp, turn = chatTurn, now = Date.now() } = {}) {
  logFailedDeliveries(payload);
  const work = [];
  for (const message of incomingMessages(payload)) {
    const sender = canonicalChatPhone(message.from);
    if (!sender) continue;
    if (Number(message.timestamp) && now - Number(message.timestamp) * 1000 > STALE_MESSAGE_MS) continue;
    // Joining the queue comes before any waiting, so the order Meta sent holds.
    work.push(inOrder(sender.phone, async () => (await firstDelivery(message.id)) && answer(message, { service, turn })));
  }
  const results = await Promise.allSettled(work);
  const failed = results.find(row => row.status === 'rejected');
  if (failed) throw failed.reason;
  return { answered: results.filter(row => row.value).length };
}

// Order updates ------------------------------------------------------------

const FINAL = new Set(['delivered', 'cancelled', 'refunded']);
const MAX_FAILURES = 3;

function templateLanguage() {
  const code = String(env.whatsapp.templateLanguage || 'en');
  return { code, phrases: code.slice(0, 2).toLowerCase() };
}

/**
 * Tells opted-in buyers when their order moves on. Inside WhatsApp's 24-hour
 * reply window a plain message is sent; after it, the approved template.
 * Waiting for payment is not worth a message: the buyer is paying right then.
 */
export async function sendWhatsAppOrderUpdates({ service = whatsapp, now = new Date(), limit = 100 } = {}) {
  if (!whatsappConfigured()) return { checked: 0, sent: 0, failed: 0, skipped: true };
  const orders = await Order.find({ 'whatsappUpdates.open': true }).sort({ updatedAt: 1 }).limit(limit)
    .select('_id publicId status fulfillmentState contact.phone whatsappUpdates').lean();
  let sent = 0, failed = 0;
  for (const order of orders) {
    const state = orderState(order);
    const previous = order.whatsappUpdates?.lastState || '';
    const phone = order.contact?.phone || '';
    if (state === previous || state === 'pending_payment') continue;
    if (!canonicalChatPhone(phone)) {
      await Order.updateOne({ _id: order._id }, { $set: { 'whatsappUpdates.open': false } });
      continue;
    }
    // Claim the change first so two workers never send the same update.
    const claimed = await Order.updateOne({ _id: order._id, 'whatsappUpdates.open': true, 'whatsappUpdates.lastState': previous },
      { $set: { 'whatsappUpdates.lastState': state, 'whatsappUpdates.lastSentAt': now, 'whatsappUpdates.open': !FINAL.has(state) } });
    if (!claimed.modifiedCount) continue;
    const chat = await ShopChat.findOne({ phoneHash: chatPhoneHash(phone) }).select('language lastInboundAt').lean();
    try {
      if (chat?.lastInboundAt && now - new Date(chat.lastInboundAt) < FREE_REPLY_WINDOW_MS) {
        const language = chat.language || 'en';
        const status = chatPhrase(language, `status_${state}`);
        await service.sendText(phone, `${chatPhrase(language, 'update', { id: order.publicId, status })}\n${chatPhrase(language, 'update_track', { link: `${env.baseUrl}/track-order` })}`);
      } else {
        const language = templateLanguage();
        await service.sendTemplate(phone, env.whatsapp.orderTemplate, language.code, [order.publicId, chatPhrase(language.phrases, `status_${state}`)]);
      }
      sent += 1;
    } catch (error) {
      failed += 1;
      const failures = Number(order.whatsappUpdates?.failures || 0) + 1;
      logger.warn({ err: error, code: error?.code, order: order.publicId }, 'WhatsApp order update was not sent');
      // Put the change back so the next run tries again, up to three times.
      await Order.updateOne({ _id: order._id, 'whatsappUpdates.lastState': state }, { $set: {
        'whatsappUpdates.lastState': previous, 'whatsappUpdates.failures': failures, 'whatsappUpdates.open': failures < MAX_FAILURES,
      } });
    }
  }
  return { checked: orders.length, sent, failed };
}
