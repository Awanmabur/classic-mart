import mongoose from 'mongoose';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { Notification, Order, Product, ProductQuestion, RiskSignal, StoreMember, User } from '../models/index.js';

// Ask people who bought it. A shopper's question about a product goes to a
// few people who already received that product, and anyone who bought it can
// answer. Their answers show next to the seller's, marked "Bought this".
// Nothing here says who answered: only that the person bought the product.

export const BUYERS_ASKED_PER_QUESTION = 5;
export const ANSWERS_SHOWN_PER_QUESTION = 20;
export const REPORTS_TO_HIDE = 3;
const ASK_COOLDOWN_MS = 24 * 60 * 60_000;

function same(a, b) { return Boolean(a && b && String(a) === String(b)); }

// Has this person received this product in this market?
export async function boughtProduct(userId, productId, country) {
  if (!userId || !productId) return false;
  return Boolean(await Order.exists({ userId, country, items: { $elemMatch: { productId, deliveredQuantity: { $gt: 0 } } } }));
}

async function storeStaff(product) {
  const members = await StoreMember.find({ storeId: product.storeId, status: 'active' }).select('userId').lean();
  return [product.ownerUserId, ...members.map(row => row.userId)].filter(Boolean).map(String);
}

// What a shopper may see: the seller's answer and the visible buyer answers,
// never who wrote them or who reported them.
export function publicQuestionView(row) {
  return {
    publicId: row.publicId,
    question: row.question,
    createdAt: row.createdAt,
    answer: row.answer?.body ? { body: row.answer.body, answeredAt: row.answer.answeredAt || null } : null,
    buyerAnswers: (row.buyerAnswers || []).filter(entry => !entry.hidden).slice(0, ANSWERS_SHOWN_PER_QUESTION)
      .map(entry => ({ id: entry.publicId, body: entry.body, createdAt: entry.createdAt })),
  };
}

// Questions shown on the product page: answered by the seller, or by at
// least one person who bought it.
export function answeredQuestionsFilter(productId, country) {
  return mongoose.trusted({ productId, country, $or: [{ status: 'answered' }, { status: 'open', buyerAnswers: { $elemMatch: { hidden: false } } }] });
}

// Sends the question to a few recent buyers. Each person is asked at most
// once a day, and never the person who asked or the seller's own staff.
export async function askPeopleWhoBought(question, product) {
  const staff = await storeStaff(product);
  const since = new Date(Date.now() - ASK_COOLDOWN_MS);
  const recent = await Order.find({ country: question.country, items: { $elemMatch: { productId: product._id, deliveredQuantity: { $gt: 0 } } }, userId: { $exists: true } })
    .select('userId').sort({ updatedAt: -1 }).limit(60).lean();
  const asked = [];
  for (const userId of [...new Set(recent.map(row => String(row.userId)))]) {
    if (asked.length >= BUYERS_ASKED_PER_QUESTION) break;
    if (same(userId, question.customerUserId) || staff.includes(userId)) continue;
    if (await Notification.exists({ userId, type: 'buyer_question', createdAt: { $gte: since } })) continue;
    const user = await User.findOne({ _id: userId, status: 'active' }).select('_id').lean();
    if (!user) continue;
    asked.push(userId);
  }
  if (!asked.length) return 0;
  const excerpt = question.question.length > 160 ? question.question.slice(0, 157) + '…' : question.question;
  await Notification.insertMany(asked.map(userId => ({ publicId: publicId('ntf'), userId, country: question.country, type: 'buyer_question',
    title: 'Can you help another shopper?', body: `Someone asked about ${product.title}: "${excerpt}" You bought it, so your answer helps.`,
    href: `/products/${encodeURIComponent(product.publicId)}#question-${question.publicId}`, expiresAt: new Date(Date.now() + 14 * 86_400_000) })));
  await ProductQuestion.updateOne({ _id: question._id }, { $set: { buyersAsked: asked.length } });
  return asked.length;
}

async function questionFor(request, questionId) {
  const question = await ProductQuestion.findOne({ publicId: String(questionId || '').slice(0, 100), country: request.country.code, status: { $ne: 'hidden' } });
  if (!question) throw new AppError('Question not found.', 404, 'QUESTION_NOT_FOUND');
  const product = await Product.findOne({ _id: question.productId, status: 'published', countries: question.country }).select('_id publicId storeId ownerUserId title').lean();
  if (!product) throw new AppError('Question not found.', 404, 'QUESTION_NOT_FOUND');
  return { question, product };
}

export async function answerAsBuyer(request, questionId, body) {
  const text = String(body || '').trim();
  if (text.length < 2 || text.length > 1000) throw new AppError('Write an answer between 2 and 1,000 characters.', 422, 'ANSWER_LENGTH');
  const { question, product } = await questionFor(request, questionId);
  const userId = request.user._id;
  if (same(question.customerUserId, userId)) throw new AppError('You asked this question. Wait for people who bought it to answer.', 403, 'ANSWER_OWN_QUESTION');
  if ((await storeStaff(product)).includes(String(userId))) throw new AppError('The seller answers from the seller workspace.', 403, 'ANSWER_SELLER_STAFF');
  if (!await boughtProduct(userId, product._id, question.country)) throw new AppError('Only people who received this product can answer here.', 403, 'ANSWER_NOT_BUYER');
  const entry = { publicId: publicId('ans'), userId, body: text, createdAt: new Date(), reportedBy: [], hidden: false };
  const saved = await ProductQuestion.updateOne(
    { _id: question._id, status: { $ne: 'hidden' }, 'buyerAnswers.userId': { $ne: userId }, [`buyerAnswers.${ANSWERS_SHOWN_PER_QUESTION * 2 - 1}`]: { $exists: false } },
    { $push: { buyerAnswers: entry } },
  );
  if (saved.modifiedCount !== 1) {
    const fresh = await ProductQuestion.findById(question._id).select('buyerAnswers.userId').lean();
    if (fresh?.buyerAnswers?.some(row => same(row.userId, userId))) throw new AppError('You already answered this question.', 409, 'ANSWER_EXISTS');
    throw new AppError('This question has enough answers.', 409, 'ANSWERS_FULL');
  }
  return { id: entry.publicId, body: entry.body, createdAt: entry.createdAt };
}

export async function reportBuyerAnswer(request, questionId, answerId) {
  const { question } = await questionFor(request, questionId);
  const answer = question.buyerAnswers.find(row => row.publicId === String(answerId || ''));
  if (!answer || answer.hidden) throw new AppError('Answer not found.', 404, 'ANSWER_NOT_FOUND');
  if (same(answer.userId, request.user._id)) throw new AppError('You cannot report your own answer.', 403, 'ANSWER_REPORT_OWN');
  const updated = await ProductQuestion.findOneAndUpdate({ _id: question._id, buyerAnswers: { $elemMatch: { publicId: answer.publicId, hidden: false } } },
    { $addToSet: { 'buyerAnswers.$.reportedBy': request.user._id } }, { returnDocument: 'after' }).lean();
  const current = updated?.buyerAnswers?.find(row => row.publicId === answer.publicId);
  if (current && !current.hidden && current.reportedBy.length >= REPORTS_TO_HIDE) {
    const hidden = await ProductQuestion.updateOne({ _id: question._id, buyerAnswers: { $elemMatch: { publicId: answer.publicId, hidden: false } } }, { $set: { 'buyerAnswers.$.hidden': true } });
    if (hidden.modifiedCount === 1) {
      const author = await User.findById(answer.userId).select('publicId').lean();
      await RiskSignal.create({ publicId: publicId('rsk'), country: question.country, subjectType: 'user', subjectPublicId: author?.publicId || String(answer.userId),
        type: 'buyer_answer_reported', severity: 'low', score: 30, evidence: [question.publicId, answer.publicId], createdBy: 'system' });
      return { hidden: true };
    }
  }
  return { hidden: false };
}

// For the product page: can this shopper answer, and which questions still
// wait for someone who bought it.
export async function buyerQuestionsFor(request, productPublicId) {
  const product = await Product.findOne({ publicId: String(productPublicId || '').slice(0, 100), status: 'published', countries: request.country.code }).select('_id storeId ownerUserId').lean();
  if (!product) throw new AppError('Product not found.', 404, 'PRODUCT_NOT_FOUND');
  if (!request.user?._id) return { canAnswer: false, waiting: [] };
  const userId = request.user._id;
  if ((await storeStaff(product)).includes(String(userId)) || !await boughtProduct(userId, product._id, request.country.code)) return { canAnswer: false, waiting: [] };
  const rows = await ProductQuestion.find({ productId: product._id, country: request.country.code, status: 'open', customerUserId: { $ne: userId }, 'buyerAnswers.userId': { $ne: userId } })
    .select('publicId question createdAt').sort({ createdAt: -1, _id: -1 }).limit(10).lean();
  return { canAnswer: true, waiting: rows.map(row => ({ publicId: row.publicId, question: row.question, createdAt: row.createdAt })) };
}
