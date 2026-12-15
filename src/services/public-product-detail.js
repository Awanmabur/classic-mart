import { Product, ProductQuestion, Review } from '../models/index.js';
import { pageResult } from './pagination.js';
import { activeSponsoredProducts } from './seller-growth.js';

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

export async function publicProductDetail(product, country) {
  const [source, sponsored] = await Promise.all([
    Product.findOne({ publicId: product.id, status: 'published', countries: country.code }).select('_id').lean(),
    activeSponsoredProducts(country.code, [product.id]),
  ]);
  if (!source) return null;

  const reviews = { productId: source._id, country: country.code, status: 'published', verifiedPurchase: true };
  const questions = { productId: source._id, country: country.code, status: 'answered' };
  const limit = 4;
  const [reviewRows, questionRows, questionTotal, ratings] = await Promise.all([
    Review.find(reviews).select('publicId rating title body verifiedPurchase publishedAt').sort({ publishedAt: -1, _id: -1 }).limit(limit + 1).lean(),
    ProductQuestion.find(questions).select('publicId question answer createdAt').sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean(),
    ProductQuestion.countDocuments(questions),
    Review.aggregate([{ $match: reviews }, { $group: { _id: '$rating', count: { $sum: 1 } } }]),
  ]);
  const reviewTotal = ratings.reduce((total, row) => total + row.count, 0);
  const reviewPage = pageResult(reviewRows, { field: 'publishedAt', limit, total: reviewTotal });
  const questionPage = pageResult(questionRows, { limit, total: questionTotal });
  const ratingDistribution = Object.fromEntries([1, 2, 3, 4, 5].map(rating => [rating, ratings.find(row => Number(row._id) === rating)?.count || 0]));
  return {
    ...decoratePromotedProduct(product, sponsored.get(product.id)),
    reviewItems: reviewPage.items, questions: questionPage.items,
    reviewPage: reviewPage.page, questionPage: questionPage.page, ratingDistribution,
  };
}
