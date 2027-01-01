import { CHAT_LANGUAGE_CODES } from '../models/SellerContactRequest.js';

// Which language a chat message was written in. Kept apart from the
// translation service so the places that save messages stay light.
export const CHAT_LANGUAGE_NAMES = Object.freeze({ en: 'English', sw: 'Kiswahili', lg: 'Luganda', fr: 'Français', ar: 'العربية' });

export function chatLanguage(value) {
  const code = String(value || '').trim().toLowerCase();
  return CHAT_LANGUAGE_CODES.includes(code) ? code : '';
}

/** The language a message is written in: the site language the writer chose. */
export function writerLanguage(request) {
  const fromForm = chatLanguage(request.body?.lang);
  if (fromForm) return fromForm;
  const cookie = /(?:^|;\s*)cm_lang=([a-z]{2})(?:;|$)/.exec(String(request.headers?.cookie || ''));
  return chatLanguage(cookie?.[1]);
}
