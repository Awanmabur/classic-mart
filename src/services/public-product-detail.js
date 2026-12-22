import { Product, ProductQuestion, Review, Store } from '../models/index.js';
import { pageResult } from './pagination.js';
import { activeSponsoredProducts } from './seller-growth.js';
import { hydratePublishedProduct } from './storefront.js';
import { answeredQuestionsFilter, publicQuestionView } from './buyer-answers.js';
import { publicReviewView } from './review-media.js';
import { publicTrust } from './seller-trust.js';

export function decoratePromotedProduct(product, offer) {
  if (!offer) return product;
  return {
    ...product,
    sponsored: Boolean(offer.sponsored),
    sponsoredDisclosure: offer.disclosure,
    promoterCommissionBps: Number(offer.promoterCommissionBps) || 0,
    promoterCampaignId: offer.promoterCampaignId || '',
  };
}

export async function publicProductDetail(source, country) {
  const reviews = { productId: source._id, country: country.code, status: 'published', verifiedPurchase: true };
  const questions = answeredQuestionsFilter(source._id, country.code);
  const limit = 4;
  const [product, sponsored, reviewRows, questionRows, questionTotal, ratings, store] = await Promise.all([
    hydratePublishedProduct(source, country),
    activeSponsoredProducts(country.code, [source.publicId]),
    Review.find(reviews).select('publicId rating title body verifiedPurchase publishedAt media').sort({ publishedAt: -1, _id: -1 }).limit(limit + 1).lean(),
    ProductQuestion.find(questions).select('publicId question answer buyerAnswers createdAt').sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean(),
    ProductQuestion.countDocuments(questions),
    Review.aggregate([{ $match: reviews }, { $group: { _id: '$rating', count: { $sum: 1 } } }]),
    Store.findById(source.storeId).select('trust verifiedAt').lean(),
  ]);
  const mediaReviews = await Review.countDocuments({ ...reviews, 'media.0': { $exists: true } });
  if (!product) return null;

  // Reviews, questions and sponsorship can load alongside stock and pricing.
  // Recheck publication before disclosing the assembled detail.
  if (!await Product.exists({ _id: source._id, publicId: source.publicId, status: 'published', countries: country.code })) return null;

  const reviewTotal = ratings.reduce((total, row) => total + row.count, 0);
  const reviewPage = pageResult(reviewRows, { field: 'publishedAt', limit, total: reviewTotal });
  const questionPage = pageResult(questionRows, { limit, total: questionTotal });
  const ratingDistribution = Object.fromEntries([1, 2, 3, 4, 5].map(rating => [rating, ratings.find(row => Number(row._id) === rating)?.count || 0]));
  return {
    ...decoratePromotedProduct(product, sponsored.get(product.id)),
    seller: { ...product.seller, trust: publicTrust(store?.trust, store?.verifiedAt) },
    reviewItems: reviewPage.items.map(publicReviewView), questions: questionPage.items.map(publicQuestionView),
    reviewPage: reviewPage.page, questionPage: questionPage.page, ratingDistribution, mediaReviews,
  };
}
