import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { CHAT_LANGUAGE_CODES, SellerContactRequest, Store } from '../models/index.js';
import { translateChatText } from './ai.js';
import { optionalProcessingUser } from './optional-processing.js';
import { sellerOperationsAccess } from './seller-operations-access.js';
import { CHAT_LANGUAGE_NAMES } from './chat-language.js';

// Shoppers and sellers each write in their own language and read the other
// side's messages in theirs. A translation is made once per message and
// language, kept beside the message, and the original is always one tap away.

const translateInput = z.object({
  index: z.coerce.number().int().min(0).max(500),
  to: z.enum(CHAT_LANGUAGE_CODES),
});
const threadInput = z.string().trim().min(3).max(120).regex(/^[A-Za-z0-9_-]+$/);

async function readableThread(request, publicId) {
  const thread = await SellerContactRequest.findOne({ publicId }).lean();
  if (!thread) throw new AppError('Conversation not found.', 404, 'CONTACT_NOT_FOUND');
  if (String(thread.customerUserId) === String(request.user._id)) return { thread, reader: 'customer' };
  // Anyone else must be on this store's team with the support role.
  const shop = await Store.findById(thread.storeId).select('publicId').lean();
  try {
    if (shop) {
      const { store } = await sellerOperationsAccess(request, 'support', { storePublicId: shop.publicId });
      if (store.country === thread.country) return { thread, reader: 'seller' };
    }
  } catch (error) {
    if (![401, 403, 404, 409].includes(error.status)) throw error;
  }
  throw new AppError('Conversation not found.', 404, 'CONTACT_NOT_FOUND');
}

function messageAt(thread, index) {
  if (index === 0) {
    return { sender: 'customer', senderUserId: thread.customerUserId, body: thread.message, lang: thread.lang || '', translations: thread.translations || [],
      bodyPath: 'message', translationsPath: 'translations' };
  }
  const reply = thread.replies?.[index - 1];
  if (!reply) return null;
  return { ...reply, lang: reply.lang || '', translations: reply.translations || [],
    bodyPath: `replies.${index - 1}.body`, translationsPath: `replies.${index - 1}.translations` };
}

function answer(message, to, text, translated) {
  return { text, translated, from: message.lang, fromName: CHAT_LANGUAGE_NAMES[message.lang] || '', to, toName: CHAT_LANGUAGE_NAMES[to] };
}

export async function translateConversationMessage(request, threadPublicId) {
  const { index, to } = translateInput.parse(request.body || {});
  const { thread } = await readableThread(request, threadInput.parse(threadPublicId));
  const message = messageAt(thread, index);
  if (!message) throw new AppError('Message not found.', 404, 'MESSAGE_NOT_FOUND');
  if (message.lang === to) return answer(message, to, message.body, false);
  // A writer who has restricted optional processing keeps their words out of
  // AI, and translations made earlier are not shown either.
  if (!await optionalProcessingUser(message.senderUserId)) {
    throw new AppError('This message can only be shown as it was written.', 409, 'TRANSLATION_NOT_ALLOWED');
  }
  const kept = message.translations.find(row => row.lang === to);
  if (kept) return answer(message, to, kept.body, kept.body !== message.body);
  const result = await translateChatText(request, { text: message.body, from: message.lang, to });
  const text = result.alreadyInTarget ? message.body : result.text;
  // Keep it only while the message is unchanged and has no translation in this language yet.
  await SellerContactRequest.updateOne(
    { _id: thread._id, [message.bodyPath]: message.body, [`${message.translationsPath}.lang`]: mongoose.trusted({ $ne: to }) },
    { $push: { [message.translationsPath]: { lang: to, body: text, at: new Date() } } },
  );
  return answer(message, to, text, !result.alreadyInTarget && text !== message.body);
}
