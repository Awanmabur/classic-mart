import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { logger } from '../config/logger.js';
import { Campaign, DeliveryProfile, Notification, Product, PromoterVerification, Review, RiskSignal, SellerVerification, Store, StoreMember, User } from '../models/index.js';
import { writeAudit } from './audit.js';
import { clearStorefrontCache } from './storefront.js';
import { clearSponsoredOfferCache } from './seller-growth.js';
import { assertSellerProductComplete, publishWithoutReview } from './seller-products.js';
import { startCampaignWithoutReview } from './campaign-approval.js';
import { approveRiderWithoutReview, requireProfileEvidence, verificationEvidence } from './delivery-workspace.js';

// The worker has no visitor; audit records show its work without an actor.
const worker = { id: 'instant-approval', get: () => '' };
const notRejected = { 'reviewHistory.action': mongoose.trusted({ $ne: 'reject' }) };

async function release(name, rows, work) {
  let released = 0;
  for (const row of rows) {
    const session = await mongoose.startSession();
    try {
      let done = false;
      await session.withTransaction(async () => { done = await work(row._id, session); });
      if (done) released += 1;
    } catch (error) {
      logger.warn({ err: error, kind: name, recordId: String(row._id) }, 'A waiting record could not be released');
    } finally { await session.endSession(); }
  }
  return released;
}

const tell = (userId, country, type, title, body, href, session) => Notification.create([{ publicId: publicId('ntf'), userId, country, type, title, body, href, importance: 'high' }], { session });
const audit = (action, targetType, row, country, session) => writeAudit(worker, action, { session, targetType, targetPublicId: row.publicId, country, metadata: { automatic: true } });

async function openStore(id, session) {
  const store = await Store.findOne({ _id: id, status: 'pending_verification' }).session(session);
  if (!store) return false;
  const record = await SellerVerification.findOne({ storeId: store._id }).session(session);
  // A store that staff turned down stays with staff.
  if (record && (['rejected', 'appealed'].includes(record.status) || record.reviewHistory.some(entry => entry.action === 'reject'))) return false;
  store.status = 'verified'; store.verifiedAt = new Date(); store.autoApproved = true;
  await store.save({ session });
  if (record?.status === 'submitted') {
    record.status = 'approved'; record.reviewedAt = store.verifiedAt; record.assignedUserId = null; record.assignedAt = null;
    await record.save({ session });
  }
  await audit('seller.store_opened', 'store', store, store.country, session);
  await tell(store.ownerUserId, store.country, 'seller.verification', 'Your store is open', `${store.name} can sell now. Publish your products and they go on sale at once.`, '/seller/products', session);
  return true;
}

async function publishProduct(id, session) {
  const product = await Product.findOne({ _id: id, status: 'submitted' }).session(session);
  const store = product && await Store.findById(product.storeId).session(session);
  if (store?.status !== 'verified') return false;
  try {
    const category = await assertSellerProductComplete(product, store, session);
    if (category.restricted) return false;
    await publishWithoutReview(product, store, session);
    await tell(store.ownerUserId, store.country, 'catalogue.product', 'Your product is on sale', `${product.title} is live. Buyers can order it now.`, '/seller/products/' + product.publicId, session);
  } catch (error) {
    // For example, it sold out while it waited. The seller fixes it and publishes it.
    if (!(error instanceof AppError) || error.status !== 422) throw error;
    product.status = 'changes_requested'; product.moderation.reason = error.message; product.moderation.assignedUserId = null;
    await tell(store.ownerUserId, store.country, 'catalogue.product', 'Your product needs a change', `${product.title}: ${error.message}`, '/seller/products/' + product.publicId, session);
  }
  await product.save({ session });
  await audit('catalogue.product_' + product.status, 'product', product, store.country, session);
  return true;
}

async function approvePromoter(id, session) {
  const row = await PromoterVerification.findOne({ _id: id, status: 'submitted', ...notRejected }).session(session);
  if (!row || !await User.exists({ _id: row.userId, role: 'promoter', status: 'active' }).session(session)) return false;
  row.status = 'verified'; row.reviewedAt = new Date(); row.assignedUserId = null; row.assignedAt = null;
  await row.save({ session });
  await audit('promoter.verification_approved', 'promoter_verification', row, row.country, session);
  await tell(row.userId, row.country, 'promoter_verification', 'You can promote now', 'Your promoter account is ready. Choose a campaign and share your links.', '/promoter/campaigns', session);
  return true;
}

async function startCampaign(id, session) {
  const row = await Campaign.findOne({ _id: id, status: 'submitted', scope: 'seller' }).session(session);
  if (!row) return false;
  const products = await Product.countDocuments({ publicId: mongoose.trusted({ $in: row.productPublicIds }), storeId: row.storeId, status: mongoose.trusted({ $in: ['approved', 'published'] }) }).session(session);
  if (!products || products !== row.productPublicIds.length || row.endsAt && row.endsAt <= new Date()
    || !await Store.exists({ _id: row.storeId, status: 'verified' }).session(session)) return false;
  startCampaignWithoutReview(row);
  await row.save({ session });
  await audit('seller.affiliate_campaign_started', 'campaign', row, row.country, session);
  return true;
}

async function approveRider(id, session) {
  const profile = await DeliveryProfile.findOne({ _id: id, verificationStatus: 'submitted' }).session(session);
  if (!profile || !await User.exists({ _id: profile.userId, role: 'delivery', status: 'active' }).session(session)) return false;
  requireProfileEvidence(profile, await verificationEvidence(profile, session));
  approveRiderWithoutReview(profile);
  await profile.save({ session });
  await audit('delivery.profile_approved', 'delivery_profile', profile, profile.country, session);
  await tell(profile.userId, profile.country, 'delivery_profile', 'You can take jobs now', 'Your rider profile is ready. Go available to receive offers.', '/delivery', session);
  return true;
}

async function publishReview(id, session) {
  const review = await Review.findOne({ _id: id, status: 'pending' }).session(session);
  if (!review || await RiskSignal.exists({ evidence: review.publicId, status: 'open' }).session(session)) return false;
  review.status = 'published'; review.publishedAt = new Date();
  await review.save({ session });
  await audit('review.published', 'review', review, review.country, session);
  return true;
}

/** For the worker: lets through whatever was still waiting for a staff decision. */
export async function releaseWaitingApprovals({ limit = 100 } = {}) {
  if (env.approvals.manual) return { off: true };
  const ids = (Model, filter) => Model.find(filter).select('_id').sort({ _id: 1 }).limit(limit).lean();
  const joined = (Model, match, stages) => Model.aggregate([{ $match: match }, ...stages, { $sort: { _id: 1 } }, { $limit: limit }, { $project: { _id: 1 } }]);
  const lookup = (Model, localField, foreignField, as) => ({ $lookup: { from: Model.collection.name, localField, foreignField, as } });
  // Records that staff must still decide are left out here, so they cannot fill the batch.
  const stores = await release('store', await joined(Store, { status: 'pending_verification' }, [lookup(SellerVerification, '_id', 'storeId', 'record'),
    { $match: { 'record.status': { $nin: ['rejected', 'appealed'] }, 'record.reviewHistory.action': { $ne: 'reject' } } }]), openStore);
  const products = await release('product', await joined(Product, { status: 'submitted', 'moderation.riskLevel': { $ne: 'high' }, 'moderation.reviewHistory.action': { $ne: 'reject' } },
    [lookup(Store, 'storeId', '_id', 'store'), { $match: { 'store.status': 'verified' } }]), publishProduct);
  const promoters = await release('promoter', await ids(PromoterVerification, { status: 'submitted', ...notRejected }), approvePromoter);
  const campaigns = await release('campaign', await ids(Campaign, { status: 'submitted', scope: 'seller' }), startCampaign);
  const riders = await release('rider', await ids(DeliveryProfile, { verificationStatus: 'submitted' }), approveRider);
  const reviews = await release('review', await joined(Review, { status: 'pending' }, [lookup(RiskSignal, 'publicId', 'evidence', 'signals'),
    { $match: { signals: { $not: { $elemMatch: { status: 'open' } } } } }]), publishReview);
  if (stores || products) await clearStorefrontCache();
  if (campaigns) clearSponsoredOfferCache();
  return { stores, products, promoters, campaigns, riders, reviews };
}
