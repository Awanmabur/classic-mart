import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { csvCell } from '../core/csv.js';
import { publicId } from '../core/ids.js';
import { majorAmount } from '../core/plain-amounts.js';
import { Category, CountrySetting, Order, Product, PromoterVerification, Refund, SellerVerification, Store, User } from '../models/index.js';
import { writeAudit } from './audit.js';
import { categoryAttributes } from './country-admin-catalogue-actions.js';
import { enforceSubject, noConflict, notifyUser } from './moderation-trust-pages.js';
import { moderationAccess } from './moderation-workspace-access.js';
import { clearStorefrontCache } from './storefront.js';
import { assertSuperAdminReadAccess, superAdminAccess } from './super-admin-access.js';
import { superAdminTransaction } from './super-admin-operations.js';

const at = (path, values) => path + '?' + new URLSearchParams(values);
const link = (label, href) => ({ label, href });

// Where each Super Admin list is worked, when that happens on another page.
const PAGE_WORK = {
  'super-sellers': [link('Check stores waiting for verification', '/admin/seller-approvals')],
  'super-promoters': [link('Review promoter applications', '/admin/promoter-approvals')],
  'super-products': [link('Review products waiting', '/admin/products?status=submitted')],
  'super-categories': [link('Manage brands', '/admin/categories?type=brands')],
  'super-orders': [link('Manage orders', '/admin/orders'), link('Deliveries', '/warehouse/deliveries')],
  'super-commissions': [link('Review commission appeals', '/finance/payouts?tab=appeals')],
  'super-notifications': [link('Write a message to customers', '/admin/campaigns')],
  'super-support': [link('Open the ticket queue', '/support/queue')],
  'super-analytics': [link('Open full market reports', '/admin/reports')],
  'super-reports': [link('Market reports', '/admin/reports'), link('Finance reports', '/finance/reports')],
  'super-finance:payments': [link('Check payments', '/finance/payments')],
  'super-finance:refunds': [link('Handle refunds', '/finance/refunds')],
  'super-finance:payouts': [link('Approve and pay payouts', '/finance/payouts'), link('Check payout accounts', '/finance/payouts?tab=destinations')],
  'super-finance:reconciliation': [link('Match payments with Pesapal', '/finance/reconciliation')],
  'super-disputes:disputes': [link('Handle disputes', '/support/escalations')],
  'super-disputes:trust': [link('Handle reports', '/moderation/risk-cases')],
};
export const superPageWork = (pageId, tab = '') => PAGE_WORK[pageId + ':' + tab] || PAGE_WORK[pageId] || [];

const VERIFICATION_STATE = {
  draft: 'The seller has started but not sent their documents yet. There is nothing to approve until they press submit.',
  submitted: 'The seller sent their documents. They are waiting for your decision.',
  appealed: 'You or a reviewer rejected this store and the seller asked for another look.',
  approved: 'This store’s documents were approved.',
  rejected: 'The documents were rejected. The seller can correct them and send them again.',
};

/** What the Super Admin can do about one record, and the page where it is done. */
export async function superRecordWork(pageId, tab, record) {
  if (!record) return null;
  const id = record.publicId ? encodeURIComponent(record.publicId) : '';
  switch (pageId + (tab ? ':' + tab : '')) {
    case 'super-sellers': {
      const [verification, owner, products] = await Promise.all([
        SellerVerification.findOne({ storeId: record._id }).select('publicId status legalName sellerType submittedAt reviewReason').lean(),
        User.findById(record.ownerUserId).select('publicId name email').lean(),
        Product.countDocuments({ storeId: record._id }),
      ]);
      const waiting = record.status === 'pending_verification' && ['submitted', 'appealed'].includes(verification?.status);
      return {
        note: verification ? VERIFICATION_STATE[verification.status] : record.status === 'pending_verification' ? 'The seller has not opened store verification yet.' : '',
        facts: [{ label: 'Owner', value: owner?.name || '—' }, { label: 'Owner email', value: owner?.email || '—' }, { label: 'Products', value: String(products) },
          ...(verification?.legalName ? [{ label: 'Legal name', value: verification.legalName }] : []),
          ...(verification?.submittedAt ? [{ label: 'Documents sent', at: verification.submittedAt }] : []),
          ...(verification?.reviewReason ? [{ label: 'Last decision', value: verification.reviewReason }] : []),
          ...(record.suspensionReason ? [{ label: 'Suspended because', value: record.suspensionReason }] : [])],
        actions: [...(waiting ? [link('Check documents and decide', '/admin/seller-approvals/' + encodeURIComponent(verification.publicId))] : []),
          link('See this store’s products', at('/super/products', { search: record.name }))],
        enforce: record.status === 'suspended' ? 'restore' : ['pending_verification', 'verified'].includes(record.status) ? 'suspend' : '',
      };
    }
    case 'super-products': {
      const store = await Store.findById(record.storeId).select('publicId name').lean();
      return {
        note: record.status === 'submitted' ? 'This product is waiting for a decision before it can be sold.' : '',
        facts: [{ label: 'Store', value: store?.name || '—' }, ...(record.suspension?.reason ? [{ label: 'Suspended because', value: record.suspension.reason }] : [])],
        actions: [link(record.status === 'submitted' ? 'Review this product' : 'Open the full listing', '/admin/products/' + id),
          ...(store ? [link('Open the store', at('/super/sellers', { id: store.publicId }))] : [])],
        enforce: record.status === 'suspended' ? 'restore' : 'suspend',
      };
    }
    case 'super-promoters': {
      const waiting = ['submitted', 'appealed'].includes(record.status);
      return { facts: [], note: waiting ? 'This application is waiting for a decision.' : '', actions: [link(waiting ? 'Review this application' : 'Open the application', '/admin/promoter-approvals/' + id)] };
    }
    case 'super-users':
    case 'super-customers': {
      const [store, promoter] = await Promise.all([
        Store.findOne({ ownerUserId: record._id }).select('publicId name').lean(),
        PromoterVerification.findOne({ userId: record._id }).select('publicId').lean(),
      ]);
      return { facts: [], note: '', actions: [
        ...(store ? [link('Open their store', at('/super/sellers', { id: store.publicId }))] : []),
        ...(promoter ? [link('Open their promoter application', '/admin/promoter-approvals/' + encodeURIComponent(promoter.publicId))] : []),
        ...(record.role === 'customer' && !record.platformAccessManagedAt ? [link('Open the customer record', '/admin/customers/' + id)] : []),
      ] };
    }
    case 'super-categories': return { facts: [], note: '', actions: [link('Edit this category', '/admin/categories/' + id + '?type=categories')] };
    case 'super-orders':
    case 'super-analytics': return { facts: [], note: '', actions: [link('Manage this order', at('/admin/orders', { record: record.publicId }))] };
    case 'super-support': return { facts: [], note: '', actions: [link('Open and reply', at('/support/queue', { record: record.publicId }))] };
    case 'super-disputes:disputes': return { facts: [], note: '', actions: [link('Handle this dispute', at('/support/escalations', { record: record.publicId }))] };
    case 'super-disputes:trust': return { facts: [], note: '', actions: [link('Handle this report', at('/moderation/risk-cases', { kind: 'cases', record: record.publicId }))] };
    case 'super-finance:payments': return { facts: [], note: '', actions: [link('Open in Finance', at('/finance/payments', { record: record.publicId }))] };
    case 'super-finance:refunds': return { facts: [], note: '', actions: [link('Handle this refund', at('/finance/refunds', { record: record.publicId }))] };
    case 'super-finance:payouts': return { facts: [], note: '', actions: [link('Handle this payout', at('/finance/payouts', { tab: 'payouts', record: record.publicId }))] };
    case 'super-finance:reconciliation': return { facts: [], note: '', actions: [link('Open this check', at('/finance/reconciliation', { selected: record.publicId }))] };
    case 'super-notifications': return { facts: [], note: '', actions: [link('Open this message', at('/admin/campaigns', { id: record.publicId }))] };
    default: return null;
  }
}

const slugOf = value => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
const yes = value => [true, 'true', 'yes', 'on', '1'].includes(value);

/** Add a category for every market, or for the markets listed. */
export async function createSuperCategory(request, raw) {
  const input = z.object({ name: z.string().trim().min(2).max(100), slug: z.string().trim().max(100).default(''),
    description: z.string().trim().max(500).default(''), countries: z.string().trim().max(100).default(''),
    attributes: z.string().max(4000).default(''), reason: z.string().trim().min(3).max(1000) }).parse(raw);
  const slug = input.slug || slugOf(input.name), countries = [...new Set(input.countries.toUpperCase().split(/[\s,]+/).filter(Boolean))];
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug)) throw new AppError('Give the category a web address made of letters and numbers.', 422, 'CATEGORY_SLUG_INVALID');
  try {
    const category = await superAdminTransaction(request, async (context, session) => {
      if (countries.length && await CountrySetting.countDocuments({ code: { $in: countries }, active: true }).session(session) !== countries.length) {
        throw new AppError('Choose active markets, for example UG, KE.', 422, 'COUNTRY_INVALID');
      }
      if (await Category.exists({ slug }).session(session)) throw new AppError('A category with this name already exists.', 409, 'CATEGORY_EXISTS');
      const [row] = await Category.create([{ publicId: publicId('cat'), name: input.name, slug, description: input.description, countries,
        active: true, restricted: yes(raw.restricted), attributes: categoryAttributes(input.attributes), createdByUserId: context.actor._id }], { session });
      await writeAudit(request, 'super_admin.category_created', { actor: context.actor, session, targetType: 'category', targetPublicId: row.publicId,
        country: countries.length === 1 ? countries[0] : '', metadata: { reason: input.reason, countries } });
      return row;
    }, { country: '' });
    await clearStorefrontCache();
    return category;
  } catch (error) {
    if (error.code === 11000) throw new AppError('A category with this name already exists.', 409, 'CATEGORY_EXISTS');
    throw error;
  }
}

/** Suspend or restore a store or product directly, without waiting for a customer report. */
export async function enforceSuperSubject(request, kind, id, raw) {
  const input = z.object({ action: z.enum(['suspend', 'restore']), version: z.coerce.number().int().min(0), reason: z.string().trim().min(10).max(1000) }).parse(raw);
  const Model = { store: Store, product: Product }[kind];
  if (!Model) throw new AppError('Choose a store or a product.', 404, 'ENFORCEMENT_SUBJECT_NOT_FOUND');
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      await superAdminAccess(request, { session, country: '' });
      const context = await moderationAccess(request, { session, workspace: false, country: '' });
      const subject = await Model.findOne({ publicId: id }).session(session);
      if (!subject) throw new AppError('This record is no longer available.', 404, 'ENFORCEMENT_SUBJECT_NOT_FOUND');
      if (Number(subject.__v || 0) !== input.version) throw new AppError('This record changed. Reload before continuing.', 409, 'SUPER_ADMIN_SOURCE_CHANGED');
      const store = kind === 'store' ? subject : await Store.findById(subject.storeId).session(session);
      if (!store) throw new AppError('The store behind this product is unavailable.', 409, 'ENFORCEMENT_STORE_UNAVAILABLE');
      const product = kind === 'product' ? subject : null;
      await noConflict(context.actor, { product, store }, session);
      await enforceSubject(request, context, { publicId: '', country: store.country }, { product, store }, input.action + '_' + kind, input.reason, session);
      const subjectName = kind === 'store' ? store.name : product.title;
      await notifyUser(store.ownerUserId, store.country, `${subjectName} was ${input.action === 'suspend' ? 'suspended' : 'restored'}`.slice(0, 180),
        input.reason, kind === 'store' ? '/seller/store' : '/seller/products', session);
      result = { publicId: subject.publicId, status: subject.status };
    });
  } finally { await session.endSession(); }
  await clearStorefrontCache();
  return result;
}

const DAY = 86_400_000;
const paidStates = ['paid', 'credit_due', 'partially_refunded', 'refunded'];

/** Orders, sales and refunds for each market over the chosen number of days. */
export async function loadMarketPerformance(context, days) {
  const from = new Date(Date.now() - days * DAY), codes = context.country ? [context.country] : context.countries.map(row => row.code);
  const range = { country: { $in: codes }, createdAt: { $gte: from } };
  const byMarket = Model => Model.aggregate([{ $match: range }, { $group: { _id: '$country', count: { $sum: 1 } } }]);
  const [orders, refunds, stores, accounts, daily, topStores] = await Promise.all([
    Order.aggregate([{ $match: range }, { $group: { _id: { country: '$country', currency: '$totals.currency' }, orders: { $sum: 1 },
      paidOrders: { $sum: { $cond: [{ $in: ['$paymentState', paidStates] }, 1, 0] } },
      delivered: { $sum: { $cond: [{ $eq: ['$fulfillmentState', 'delivered'] }, 1, 0] } },
      cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
      salesMinor: { $sum: { $cond: [{ $in: ['$paymentState', paidStates] }, '$totals.totalMinor', 0] } } } }, { $sort: { orders: -1 } }]),
    Refund.aggregate([{ $match: { status: 'completed', createdAt: { $gte: from } } },
      { $lookup: { from: Order.collection.name, localField: 'orderId', foreignField: '_id', as: 'order', pipeline: [{ $project: { country: 1 } }] } }, { $unwind: '$order' },
      { $match: { 'order.country': { $in: codes } } }, { $group: { _id: { country: '$order.country', currency: '$currency' }, amountMinor: { $sum: '$amountMinor' } } }]),
    byMarket(Store), byMarket(User),
    Order.aggregate([{ $match: range }, { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: context.timeZone } }, count: { $sum: 1 } } }]),
    Order.aggregate([{ $match: { ...range, paymentState: { $in: paidStates } } }, { $unwind: '$items' },
      { $group: { _id: { store: '$items.storePublicId', currency: '$totals.currency' }, units: { $sum: '$items.quantity' }, salesMinor: { $sum: { $multiply: ['$items.quantity', '$items.unitPriceMinor'] } } } },
      { $sort: { units: -1 } }, { $limit: 5 }]),
  ]);
  const names = new Map((await Store.find({ publicId: mongoose.trusted({ $in: topStores.map(row => row._id.store) }) }).select('publicId name').lean()).map(row => [row.publicId, row.name]));
  const counts = rows => new Map(rows.map(row => [row._id, row.count])), storeCounts = counts(stores), accountCounts = counts(accounts);
  const markets = context.countries.filter(row => codes.includes(row.code)).map(market => {
    const sales = orders.filter(row => row._id.country === market.code), sum = field => sales.reduce((total, row) => total + row[field], 0);
    return { code: market.code, name: market.name, orders: sum('orders'), paidOrders: sum('paidOrders'), delivered: sum('delivered'), cancelled: sum('cancelled'),
      sales: sales.filter(row => row.salesMinor).map(row => ({ amountMinor: row.salesMinor, currency: row._id.currency })),
      refunds: refunds.filter(row => row._id.country === market.code).map(row => ({ amountMinor: row.amountMinor, currency: row._id.currency })),
      stores: storeCounts.get(market.code) || 0, accounts: accountCounts.get(market.code) || 0 };
  });
  // Long ranges are drawn as weeks, so the bars stay readable on a phone.
  const perDay = new Map(daily.map(row => [row._id, row.count])), step = days > 31 ? 7 : days > 7 ? 3 : 1, trend = [];
  const keyOf = date => new Intl.DateTimeFormat('en-CA', { timeZone: context.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const labelOf = date => new Intl.DateTimeFormat('en-GB', { timeZone: context.timeZone, day: 'numeric', month: 'short' }).format(date);
  for (let start = days - 1; start >= 0; start -= step) {
    let value = 0;
    for (let offset = start; offset > start - step && offset >= 0; offset--) value += perDay.get(keyOf(new Date(Date.now() - offset * DAY))) || 0;
    trend.push({ label: labelOf(new Date(Date.now() - start * DAY)), value });
  }
  return { days, markets, trend, topStores: topStores.map(row => ({ publicId: row._id.store, name: names.get(row._id.store) || 'Store', units: row.units, amountMinor: row.salesMinor, currency: row._id.currency })) };
}

/** The market table on the analytics and reports pages, as a spreadsheet. */
export async function streamMarketReport(request, response) {
  const days = Number(z.enum(['7', '30', '90']).default('30').parse(request.query?.days)), context = await superAdminAccess(request);
  const report = await loadMarketPerformance(context, days), amounts = rows => rows.map(row => `${row.currency} ${majorAmount(row.amountMinor, row.currency)}`).join(' + ');
  const lines = [['Market', 'Orders', 'Paid', 'Delivered', 'Cancelled', 'Sales', 'Refunds', 'New stores', 'New accounts'],
    ...report.markets.map(row => [row.name, row.orders, row.paidOrders, row.delivered, row.cancelled, amounts(row.sales), amounts(row.refunds), row.stores, row.accounts])];
  await assertSuperAdminReadAccess(request, context);
  await writeAudit(request, 'super_admin.records_exported', { actor: context.actor, targetType: 'export', targetPublicId: 'market-report', country: context.country, metadata: { days, rows: report.markets.length } });
  response.set({ 'Cache-Control': 'private, no-store', 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="classic-mart-markets-${days}-days.csv"` });
  response.send(lines.map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n');
}
