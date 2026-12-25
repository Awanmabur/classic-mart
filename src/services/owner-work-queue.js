import mongoose from 'mongoose';
import {
  ApprovalRequest, Campaign, Chargeback, DeliveryException, DeliveryProfile, Dispute, Notification, Order, Payout, PayoutAccount,
  PlatformGrant, PrivacyRequest, Product, PromoterVerification, Refund, ReturnRequest, Review, SellerVerification,
  Store, SubscriptionChangeRequest, SupportTicket, TrustCase, User,
} from '../models/index.js';

const any = values => mongoose.trusted({ $in: values });
const storeSource = (storeStatus, country) => [
  { $lookup: { from: Store.collection.name, localField: 'storeId', foreignField: '_id', as: 'store', pipeline: [{ $project: { country: 1, status: 1 } }] } },
  { $unwind: '$store' }, { $match: { 'store.status': storeStatus, ...(country ? { 'store.country': country } : {}) } },
];
async function countStoreWork(Model, status, storeStatus, country) {
  const [row] = await Model.aggregate([{ $match: { status: { $in: status } } }, ...storeSource(storeStatus, country), { $count: 'count' }]);
  return row?.count || 0;
}

// Refunds and payouts take their market from the order or payout account.
async function countJoinedWork(Model, status, Source, localField, country) {
  if (!country) return Model.countDocuments({ status: any(status) });
  const [row] = await Model.aggregate([{ $match: { status: { $in: status } } },
    { $lookup: { from: Source.collection.name, localField, foreignField: '_id', as: 'source', pipeline: [{ $project: { country: 1 } }] } },
    { $match: { 'source.country': country } }, { $count: 'count' }]);
  return row?.count || 0;
}

/**
 * Everything on the platform that is waiting for a decision, with the page
 * where that decision is made. Counts use the same source states as those pages.
 */
export async function loadOwnerWorkQueue(country = '') {
  const market = country ? { country } : {};
  const count = (Model, filter) => Model.countDocuments({ ...market, ...filter });
  const jobs = [
    ['stores', 'Store verifications', 'Check the seller’s documents, then approve or reject the store.', '/admin/seller-approvals', () => countStoreWork(SellerVerification, ['submitted', 'appealed'], 'pending_verification', country)],
    ['products', 'Products to review', 'Approve new listings so they can go on sale.', '/admin/products', () => countStoreWork(Product, ['submitted'], 'verified', country)],
    ['promoters', 'Promoter applications', 'Review channels and audience, then approve or reject.', '/admin/promoter-approvals', () => count(PromoterVerification, { status: any(['submitted', 'appealed']) })],
    ['riders', 'Delivery riders', 'Check rider documents before they can take jobs.', '/warehouse/carriers', () => count(DeliveryProfile, { verificationStatus: 'submitted' })],
    ['tickets', 'Support tickets', 'Reply to customers and close solved tickets.', '/support/queue', () => count(SupportTicket, { status: any(['open', 'in_progress', 'escalated']) })],
    ['returns', 'Return requests', 'Approve or reject the return, then receive and inspect the item.', '/admin/returns', () => count(ReturnRequest, { status: any(['requested', 'awaiting_return', 'received', 'inspected']) })],
    ['disputes', 'Order disputes', 'Hear both sides and record the outcome.', '/support/escalations', () => count(Dispute, { status: any(['open', 'investigating', 'awaiting_seller', 'appealed']) })],
    ['refunds', 'Refunds in progress', 'Confirm the money went back to the customer.', '/finance/refunds', () => countJoinedWork(Refund, ['pending', 'processing'], Order, 'orderId', country)],
    ['payouts', 'Payout requests', 'Approve and pay sellers, promoters and riders.', '/finance/payouts', () => countJoinedWork(Payout, ['requested', 'approved', 'submitting', 'submitted', 'unknown'], PayoutAccount, 'payoutAccountId', country)],
    ['destinations', 'Payout accounts', 'Verify the mobile money or bank account before paying.', '/finance/payouts?tab=destinations&status=pending', () => count(PayoutAccount, { status: 'pending' })],
    ['reviews', 'Customer reviews', 'Publish or reject reviews waiting for a check.', '/moderation/reviews', () => count(Review, { status: any(['pending', 'disputed']) })],
    ['reports', 'Reported products and stores', 'Investigate reports and act on them.', '/moderation/risk-cases', () => count(TrustCase, { status: any(['open', 'investigating', 'appealed']) })],
    ['campaigns', 'Seller affiliate campaigns', 'Approve campaigns before promoters can join.', '/admin/campaigns?tab=affiliate&status=submitted', () => count(Campaign, { status: 'submitted' })],
    ['chargebacks', 'Bank and mobile money disputes', 'Answer chargebacks before the deadline.', '/finance/disputes', () => count(Chargeback, { status: any(['open', 'reviewing']) })],
    ['deliveries', 'Delivery problems', 'Sort out failed deliveries and cash differences.', '/warehouse/deliveries', () => count(DeliveryException, { status: any(['open', 'investigating']) })],
    ['plans', 'Seller plan requests', 'Approve or reject a seller’s plan change.', '/super/subscriptions?tab=requests&status=requested', () => count(SubscriptionChangeRequest, { audience: 'seller', status: 'requested' })],
    ['privacy', 'Privacy requests', 'Handle data export, correction and deletion requests.', '/super/settings?tab=privacy&status=requested', () => count(PrivacyRequest, { status: 'requested' })],
    ['approvals', 'Admin changes to approve', 'Decide staff, market, content and feature changes.', '/super/settings?tab=approvals&status=requested', () => count(ApprovalRequest, { status: 'requested' })],
  ];
  const rows = await Promise.all(jobs.map(async ([key, label, text, href, read]) => ({ key, label, text,
    href: country ? href + (href.includes('?') ? '&' : '?') + 'country=' + country : href, count: await read() })));
  return { rows, total: rows.reduce((sum, row) => sum + row.count, 0) };
}
