import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../core/errors.js';
import rateLimit from '../middleware/rate-limit.js';
import { requireAuth, requireVerified, requireOnboarding } from '../middleware/auth.js';
import { noStore } from '../middleware/request.js';
import { verifyDeferredCsrf } from '../middleware/csrf.js';
import { minorAmount } from '../core/plain-amounts.js';
import { setFlash } from '../middleware/view.js';
import { liveSellerAccountHeader } from '../dashboard/live-account-header.js';
import { DELIVERY_ROUTES, DELIVERY_PAGES, deliveryPath } from '../dashboard/delivery-routes.js';
import { WAREHOUSE_ROUTES } from '../dashboard/warehouse-routes.js';
import { DASHBOARD_PAGES } from '../dashboard/registry.js';
import { deliveryAccess } from '../services/delivery-workspace-access.js';
import { assertWarehouseAccess } from '../services/warehouse-operations.js';
import { advanceDelivery, closeDeliveryException, createDeliveryOffer, deliveryEvidenceImage, loadDeliveryPage, loadWarehouseDeliveryPage, respondDeliveryOffer, reviewCodReceipt, reviewDeliveryProfile, saveDeliveryProfile, setDeliveryAvailability, uploadDeliveryEvidence } from '../services/delivery-workspace.js';
import { savePayoutAccount, requestPayout } from '../services/payments.js';
import { shareRiderLocation, stopRiderLocation } from '../services/delivery-live.js';
import { receiveDoorReturn, recordDoorReturn } from '../services/door-trial.js';
import { uploadVerificationImage } from '../services/media.js';

const router = Router();
const privatePage = (_request, response, next) => { response.set('X-Robots-Tag', 'noindex, nofollow, noarchive'); next(); };
const gates = [noStore, privatePage, requireAuth, requireVerified, requireOnboarding];
const verifyCarrier = asyncHandler(async (request, _response, next) => { await deliveryAccess(request); next(); });
const verifyWarehouse = asyncHandler(async (request, _response, next) => { await assertWarehouseAccess(request); next(); });
const mutationLimit = rateLimit({ scope: 'delivery:write', windowMs: 15 * 60_000, limit: 100, standardHeaders: 'draft-8', legacyHeaders: false });
const uploadLimit = rateLimit({ scope: 'delivery:evidence', windowMs: 15 * 60_000, limit: 25, standardHeaders: 'draft-8', legacyHeaders: false });
const upload = (request, response, next) => uploadVerificationImage(request, response, error => { if (error) return next(error); try { verifyDeferredCsrf(request); next(); } catch (error) { next(error); } });
const json = request => request.accepts(['html', 'json']) === 'json';
const navigation = DELIVERY_PAGES.map(([id, label, icon, section, title, description]) => ({ id, label, icon, group: section, title, description, ready: true, href: DELIVERY_ROUTES[id] }));
const warehouseRoutes = { ...WAREHOUSE_ROUTES, 'warehouse-carriers': '/warehouse/carriers', 'warehouse-deliveries': '/warehouse/deliveries' };
const warehouseNavigation = [...DASHBOARD_PAGES.warehouse, ...[['warehouse-carriers', 'Carriers', 'i-user', 'Delivery', 'Carrier Verification', 'Review private carrier verification.'], ['warehouse-deliveries', 'Deliveries', 'i-truck', 'Delivery', 'Delivery Operations', 'Offer parcels to riders and see who has them.']]].filter((row, index, rows) => rows.findIndex(item => item[0] === row[0]) === index).map(([id, label, icon, section, title, description]) => ({ id, label, icon, group: section, title, description, ready: true, href: warehouseRoutes[id] }));

async function renderDelivery(request, response, mode, error = '') {
  const flow = await loadDeliveryPage(request, mode); flow.error = error; flow.actionKey = randomUUID();
  if (json(request)) return response.json(flow);
  const header = await liveSellerAccountHeader(request);
  return response.render('approved-dashboard', { ...header, workspace: 'delivery', initialPage: 'delivery-' + mode, allowedWorkspaces: ['delivery'], customerRoutes: { ...header.customerRoutes, ...DELIVERY_ROUTES }, liveDelivery: { profileRole: 'Delivery', navigation, flow } });
}
async function renderWarehouse(request, response, mode, error = '') {
  const flow = await loadWarehouseDeliveryPage(request, mode); flow.error = error; flow.actionKey = randomUUID();
  if (json(request)) return response.json(flow);
  const header = await liveSellerAccountHeader(request);
  return response.render('approved-dashboard', { ...header, workspace: 'warehouse', initialPage: 'warehouse-' + mode, allowedWorkspaces: ['warehouse'], customerRoutes: { ...header.customerRoutes, ...warehouseRoutes }, liveDeliveryOperations: { profileRole: 'Warehouse', navigation: warehouseNavigation, flow } });
}
for (const [page, path] of Object.entries(DELIVERY_ROUTES)) {
  router.get(path, ...gates, verifyCarrier, asyncHandler((request, response) => renderDelivery(request, response, page.replace('delivery-', ''))));
  router.get('/dashboard/' + page, ...gates, verifyCarrier, (request, response) => response.redirect(308, path + new URL(request.originalUrl, 'http://localhost').search));
}
for (const mode of ['carriers', 'deliveries']) {
  router.get('/warehouse/' + mode, ...gates, verifyWarehouse, asyncHandler((request, response) => renderWarehouse(request, response, mode)));
  router.get('/dashboard/warehouse-' + mode, ...gates, verifyWarehouse, (request, response) => response.redirect(308, '/warehouse/' + mode + new URL(request.originalUrl, 'http://localhost').search));
}
function action(path, fn, mode, message, { multipart = false, warehouse = false } = {}) {
  router.post(path, ...gates, warehouse ? verifyWarehouse : verifyCarrier, multipart ? uploadLimit : mutationLimit, ...(multipart ? [upload] : []), asyncHandler(async (request, response) => {
    try {
      const result = await fn(request); if (json(request)) return response.json({ ok: true, record: result?.publicId ? { publicId: result.publicId } : result }); setFlash(request, 'success', typeof message === 'function' ? message(request, result) : message);
      let target = warehouse ? '/warehouse/' + mode : deliveryPath(mode);
      if (mode === 'jobs' && request.params.publicId) target += '?record=' + encodeURIComponent(request.params.publicId);
      return response.redirect(303, target);
    } catch (error) {
      if (json(request) || ![409, 422, 428].includes(error.statusCode || error.status)) throw error;
      response.status(error.statusCode || error.status); return warehouse ? renderWarehouse(request, response, mode, error.message) : renderDelivery(request, response, mode, error.message);
    }
  }));
}
action('/delivery/profile', saveDeliveryProfile, 'profile', (request, result) => result?.verificationStatus === 'approved' ? 'You can take jobs now. Go available on your delivery page to receive offers.' : request.body?.action === 'submit' ? 'Sent for checking. We will tell you when you can start taking jobs.' : 'Delivery profile saved.');
action('/delivery/profile/evidence', request => uploadDeliveryEvidence(request, { profile: true }), 'profile', 'Private verification image saved.', { multipart: true });
action('/delivery/availability', setDeliveryAvailability, 'overview', 'Availability updated.');
for (const decision of ['accept', 'decline']) action('/delivery/offers/:publicId/' + decision, request => respondDeliveryOffer(request, decision), 'offers', decision === 'accept' ? 'Delivery assigned to you.' : 'Offer declined.');
action('/delivery/jobs/:publicId/evidence', uploadDeliveryEvidence, 'jobs', 'Private delivery evidence saved.', { multipart: true });
action('/delivery/jobs/:publicId/door-return', recordDoorReturn, 'jobs', 'Saved what the buyer gave back at the door.');
action('/delivery/jobs/:publicId/cod-handover', request => uploadDeliveryEvidence(request, { cod: true }), 'jobs', 'Cash receipt saved. The warehouse will check it.', { multipart: true });
for (const status of ['picked_up', 'in_transit', 'delivered', 'failed', 'rescheduled', 'return_to_sender', 'returned']) action('/delivery/jobs/:publicId/' + status, request => advanceDelivery(request, status), 'jobs', 'Delivery updated.');
action('/warehouse/carriers/:publicId/review', reviewDeliveryProfile, 'carriers', 'Rider decision saved.', { warehouse: true });
action('/warehouse/deliveries/:publicId/offer', createDeliveryOffer, 'deliveries', 'Offer sent to the rider. They have 15 minutes to accept.', { warehouse: true });
action('/warehouse/deliveries/:publicId/door-return-received', receiveDoorReturn, 'deliveries', 'Items given back at the door received.', { warehouse: true });
action('/warehouse/deliveries/:publicId/review-cod', reviewCodReceipt, 'deliveries', 'Cash received. Finance can confirm it now.', { warehouse: true });
action('/warehouse/delivery-exceptions/:publicId/resolve', closeDeliveryException, 'deliveries', 'Problem report updated.', { warehouse: true });
// Existing logistics forms use the same current transactional boundaries.
action('/operations/logistics/delivery/:publicId/review', reviewDeliveryProfile, 'carriers', 'Rider decision saved.', { warehouse: true });
action('/operations/logistics/shipments/:publicId/offer', createDeliveryOffer, 'deliveries', 'Delivery offer created.', { warehouse: true });
action('/operations/logistics/exceptions/:publicId/resolve', closeDeliveryException, 'deliveries', 'Exception reviewed.', { warehouse: true });

const payoutAccountInput = z.object({ method: z.enum(['bank', 'mobile_money']), label: z.string().trim().min(2).max(100), beneficiaryName: z.string().trim().min(2).max(120), institution: z.string().trim().min(2).max(40), account: z.string().trim().min(4).max(80) });
action('/delivery/earnings/accounts', async request => {
  const input = payoutAccountInput.parse(request.body); await deliveryAccess(request, { approved: true });
  const destination = input.method === 'bank' ? { beneficiary_name: input.beneficiaryName, account_bank: input.institution, account_number: input.account } : { beneficiary_name: input.beneficiaryName, network: input.institution, phone: input.account };
  return savePayoutAccount(request, { method: input.method, label: input.label, destination });
}, 'earnings', 'Payout account saved. Finance will check it before your first payout.');
action('/delivery/earnings/payouts', async request => {
  const { market } = await deliveryAccess(request, { approved: true }); const { payoutAmount, ...body } = request.body || {}; const input = z.object({ payoutAccountId: z.string().min(5).max(100), amountMinor: z.coerce.number().int().positive().safe(), idempotencyKey: z.string().min(8).max(120) }).parse(payoutAmount === undefined ? body : { ...body, amountMinor: minorAmount(payoutAmount, market.currency) }); return requestPayout(request, input);
}, 'earnings', 'Payout requested. Finance will review it.');
// Live location for the buyer, sent by the rider's phone every few seconds while the parcel is with them.
const locationLimit = rateLimit({ scope: 'delivery:location', windowMs: 15 * 60_000, limit: 200, standardHeaders: 'draft-8', legacyHeaders: false });
router.post('/delivery/jobs/:publicId/location', ...gates, verifyCarrier, locationLimit, asyncHandler(async (request, response) => response.json(await shareRiderLocation(request))));
router.post('/delivery/jobs/:publicId/location/stop', ...gates, verifyCarrier, mutationLimit, asyncHandler(async (request, response) => response.json(await stopRiderLocation(request))));
for (const warehouse of [false, true]) router.get((warehouse ? '/warehouse' : '/delivery') + '/evidence/:publicId', ...gates, warehouse ? verifyWarehouse : verifyCarrier, asyncHandler(async (request, response) => {
  const image = await deliveryEvidenceImage(request, { warehouse }); response.set('Content-Disposition', 'inline'); response.set('X-Content-Type-Options', 'nosniff'); return response.type('image/webp').send(image);
}));
// The previous offline endpoint did not bind a replay to a current Device or input version.
router.post('/api/v1/delivery/actions', ...gates, verifyCarrier, mutationLimit, asyncHandler(async (request, response) => {
  const action = z.object({ shipmentPublicId: z.string().min(5).max(100), status: z.enum(['picked_up', 'in_transit', 'delivered', 'failed', 'rescheduled', 'return_to_sender', 'returned']), version: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]), proofCode: z.string().max(6).optional(), reason: z.string().max(240).optional(), reasonCode: z.string().max(40).optional(), rescheduledFor: z.string().max(60).optional() }).parse(request.body);
  request.params.publicId = action.shipmentPublicId; request.body = { ...request.body, ...action }; const result = await advanceDelivery(request, action.status); return response.json({ ok: true, shipment: { publicId: result.publicId, status: result.status, version: result.__v || 0 } });
}));
export default router;
