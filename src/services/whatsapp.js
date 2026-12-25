import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../core/errors.js';

// WhatsApp Business Cloud API: verifying Meta's webhook calls and sending
// messages. Shop on WhatsApp is off until every setting below is present.

// Meta's limits for interactive messages.
export const LIMITS = Object.freeze({ body: 1024, text: 4096, button: 20, buttons: 3, rowTitle: 24, rowDescription: 72, rows: 10, header: 60, listButton: 20, footer: 60 });

export function whatsappConfigured(configuration = env.whatsapp) {
  return Boolean(configuration.accessToken && configuration.phoneNumberId && configuration.appSecret && configuration.verifyToken);
}

function sameText(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8'), right = Buffer.from(String(b || ''), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** The GET Meta sends once when the webhook is set up. */
export function verifySubscription(query, configuration = env.whatsapp) {
  if (!whatsappConfigured(configuration)) return null;
  if (query['hub.mode'] !== 'subscribe' || !sameText(query['hub.verify_token'], configuration.verifyToken)) return null;
  const challenge = String(query['hub.challenge'] || '');
  return /^[A-Za-z0-9_-]{1,200}$/.test(challenge) ? challenge : null;
}

/** Every POST is signed with the app secret over the exact bytes sent. */
export function validSignature(rawBody, header, configuration = env.whatsapp) {
  if (!configuration.appSecret || typeof rawBody !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(String(header || ''))) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', configuration.appSecret).update(rawBody, 'utf8').digest('hex');
  return sameText(expected, header);
}

export const clip = (text, max) => {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length <= max ? value : value.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
};
const clipBody = (text, max) => {
  const value = String(text ?? '').trim();
  return value.length <= max ? value : value.slice(0, max - 1).trimEnd() + '…';
};

// A long product name is cut in the row title, so the description repeats it.
function rowDescription(row) {
  const long = String(row.title || '').trim().length > LIMITS.rowTitle;
  const text = long ? [row.title, row.description].filter(Boolean).join(' · ') : row.description;
  return text ? { description: clip(text, LIMITS.rowDescription) } : {};
}

const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

export function trustedMediaUrl(value, configuration = env.whatsapp) {
  try {
    const url = new URL(value);
    if (url.origin === new URL(configuration.graphBaseUrl).origin) return true;
    return url.protocol === 'https:' && /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/.test(url.hostname);
  } catch { return false; }
}

async function readLimited(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_MEDIA_BYTES) throw new AppError('That file is too large.', 413, 'WHATSAPP_MEDIA_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createWhatsAppService({ configuration = env.whatsapp, fetchImpl = (...args) => fetch(...args), log = logger } = {}) {
  // One call to Meta's Graph API, with the time limit and error shape every
  // caller below relies on.
  async function call(url, init, kind) {
    if (!whatsappConfigured(configuration)) throw new AppError('WhatsApp is not set up.', 503, 'WHATSAPP_UNAVAILABLE');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), configuration.timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(url, { ...init, headers: { authorization: `Bearer ${configuration.accessToken}`, ...init?.headers }, signal: controller.signal });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        log.warn({ status: response.status, code: data?.error?.code, type: kind }, 'WhatsApp message was not accepted');
        throw new AppError('WhatsApp did not accept the message.', 502, 'WHATSAPP_SEND_FAILED', { providerStatus: response.status, providerCode: data?.error?.code || null });
      }
      return kind === 'download' ? await readLimited(response) : await response.json().catch(() => ({}));
    } catch (error) {
      if (error?.name === 'AbortError') throw new AppError('WhatsApp did not answer in time.', 504, 'WHATSAPP_TIMEOUT');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  const graph = path => `${configuration.graphBaseUrl}/${configuration.graphVersion}/${path}`;
  const phoneUrl = path => graph(`${encodeURIComponent(configuration.phoneNumberId)}/${path}`);
  const postJson = (body, kind) => call(phoneUrl('messages'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', ...body }) }, kind);

  async function send(to, message) {
    const recipient = String(to || '').replace(/[^\d]/g, '');
    if (recipient.length < 8 || recipient.length > 15) throw new AppError('That WhatsApp number is not valid.', 422, 'WHATSAPP_RECIPIENT_INVALID');
    const data = await postJson({ recipient_type: 'individual', to: recipient, ...message }, message.type);
    return { id: data?.messages?.[0]?.id || '' };
  }

  /** A voice note or photo a shopper sent. Meta's link works for five minutes. */
  async function downloadMedia(mediaId) {
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(String(mediaId || ''))) throw new AppError('That file cannot be read.', 422, 'WHATSAPP_MEDIA_INVALID');
    const file = await call(graph(encodeURIComponent(mediaId)), { method: 'GET' }, 'media');
    // The access token goes only to Meta's own hosts.
    if (!trustedMediaUrl(file?.url, configuration)) throw new AppError('That file cannot be read.', 502, 'WHATSAPP_MEDIA_INVALID');
    if (Number(file.file_size) > MAX_MEDIA_BYTES) throw new AppError('That file is too large.', 413, 'WHATSAPP_MEDIA_TOO_LARGE');
    return { buffer: await call(file.url, { method: 'GET', redirect: 'error' }, 'download'), contentType: String(file.mime_type || '') };
  }

  /** Gives WhatsApp a picture to use in messages; the ID works for 30 days. */
  async function uploadImage(buffer) {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', 'image/jpeg');
    form.append('file', new Blob([buffer], { type: 'image/jpeg' }), 'product.jpg');
    return String((await call(phoneUrl('media'), { method: 'POST', body: form }, 'upload'))?.id || '');
  }

  return {
    configured: () => whatsappConfigured(configuration),
    sendText: (to, text) => send(to, { type: 'text', text: { preview_url: true, body: clipBody(text, LIMITS.text) } }),
    downloadMedia,
    uploadImage,
    // Blue ticks, and "typing…" until the answer arrives (25 seconds at most).
    showTyping: messageId => postJson({ status: 'read', message_id: messageId, typing_indicator: { type: 'text' } }, 'typing'),
    sendLink: (to, text, button, url) => send(to, {
      type: 'interactive',
      interactive: { type: 'cta_url', body: { text: clipBody(text, LIMITS.body) }, action: { name: 'cta_url', parameters: { display_text: clip(button, LIMITS.button), url } } },
    }),
    sendButtons: (to, text, buttons, { footer = '', imageId = '' } = {}) => send(to, {
      type: 'interactive',
      interactive: {
        type: 'button',
        ...(imageId ? { header: { type: 'image', image: { id: imageId } } } : {}),
        body: { text: clipBody(text, LIMITS.body) },
        ...(footer ? { footer: { text: clip(footer, LIMITS.footer) } } : {}),
        action: { buttons: buttons.slice(0, LIMITS.buttons).map(button => ({ type: 'reply', reply: { id: String(button.id).slice(0, 200), title: clip(button.title, LIMITS.button) } })) },
      },
    }),
    sendList: (to, text, buttonLabel, rows, { header = '', footer = '' } = {}) => send(to, {
      type: 'interactive',
      interactive: {
        type: 'list',
        ...(header ? { header: { type: 'text', text: clip(header, LIMITS.header) } } : {}),
        body: { text: clipBody(text, LIMITS.body) },
        ...(footer ? { footer: { text: clip(footer, LIMITS.footer) } } : {}),
        action: {
          button: clip(buttonLabel, LIMITS.listButton),
          sections: [{ title: clip(header || buttonLabel, LIMITS.rowTitle), rows: rows.slice(0, LIMITS.rows).map(row => ({
            id: String(row.id).slice(0, 200), title: clip(row.title, LIMITS.rowTitle), ...rowDescription(row),
          })) }],
        },
      },
    }),
    sendImage: (to, link, caption = '') => send(to, { type: 'image', image: { link, ...(caption ? { caption: clipBody(caption, LIMITS.body) } : {}) } }),
    sendTemplate: (to, name, languageCode, parameters) => send(to, {
      type: 'template',
      template: { name, language: { code: languageCode }, components: [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text: clip(text, 300) })) }] },
    }),
  };
}

export const whatsapp = createWhatsAppService();
