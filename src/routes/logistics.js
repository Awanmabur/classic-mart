import mongoose from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { DeliveryProfile, Shipment, ShippingZone } from '../models/index.js';
import { requireAuth, requireOnboarding, requireVerified } from '../middleware/auth.js';
import { noStore } from '../middleware/request.js';
import { verifyDeferredCsrf } from '../middleware/csrf.js';
import rateLimit from '../middleware/rate-limit.js';
import { setFlash } from '../middleware/view.js';
import { dashboardLanding } from '../dashboard/landing.js';
import { primaryWorkspaceFor } from '../dashboard/access.js';
import { writeAudit } from '../services/audit.js';
import { reconcileCod, reconcileCodBatch } from '../services/logistics.js';
import { countryAdminAccess } from '../services/country-admin-workspace-access.js';
import { financeAccess } from '../services/finance-workspace-access.js';
import { createWarehouseShipment } from '../services/delivery-workspace.js';
import { minorFromMajor } from '../services/shared-delivery.js';

const router = Router();
const mutationLimit = rateLimit({ scope: 'logistics:write', windowMs: 15 * 60_000, limit: 100, standardHeaders: 'draft-8', legacyHeaders: false });
router.use('/operations/logistics', noStore, requireAuth, requireVerified, requireOnboarding, mutationLimit);
// Carrier custody and Warehouse reviews have one implementation in delivery.js.
// Retain only operational shipment repair, market configuration and Finance
// reconciliation. Every write rebuilds current database authority.
router.post('/operations/logistics/orders/:publicId/shipment', asyncHandler(async (request, response) => {
  verifyDeferredCsrf(request);
  await createWarehouseShipment(request);
  response.redirect(303, '/warehouse/deliveries');
}));
const zoneInput = z.object({
  country: z.string().trim().regex(/^[A-Z]{2}$/), currency: z.string().trim().regex(/^[A-Z]{3}$/), name: z.string().trim().min(2).max(120),
  cities: z.string().trim().min(2).max(1800).transform(value => [...new Set(value.split(',').map(city => city.trim()).filter(Boolean))])
    .refine(value => value.length > 0 && value.length <= 30 && value.every(city => city.length <= 60), 'Choose up to 30 cities.'),
  standardFeeMinor: z.coerce.number().int().min(0).max(2_000_000_000), expressFeeMinor: z.coerce.number().int().min(0).max(2_000_000_000),
  standardSlaHours: z.coerce.number().int().min(1).max(720).default(120), expressSlaHours: z.coerce.number().int().min(1).max(720).default(48),
});
router.post('/operations/logistics/zones', asyncHandler(async (request, response) => {
  verifyDeferredCsrf(request);
  const input = zoneInput.parse(request.body), session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const access = await countryAdminAccess(request, { session, write: true, workspace: false, country: input.country });
      if (access.market?.currency !== input.currency) throw new AppError('Choose the configured market currency.', 422, 'DELIVERY_CURRENCY_INVALID');
      const [zone] = await ShippingZone.create([{ publicId: publicId('zon'), ...input }], { session });
      await writeAudit(request, 'logistics.shipping_zone_created', { actor: access.actor, targetType: 'shipping_zone', targetPublicId: zone.publicId, country: input.country, session });
    });
  } finally { await session.endSession(); }
  response.redirect(303, dashboardLanding(request.user));
}));
// Share delivery with neighbours, set by the market's administrator for each
// delivery area: the lower fee, the weekdays of the shared trip and the hour
// after which orders join the following trip.
// One checkbox per weekday (day0 is Sunday): repeated form fields are cut to
// their last value before they reach a route.
const dayBox = z.union([z.literal('on'), z.literal('true'), z.literal('1')]).optional();
const sharedDeliveryInput = z.object({
  version: z.string().trim().min(10).max(40),
  enabled: z.union([z.literal('on'), z.literal('true'), z.literal('1')]).optional(),
  fee: z.string().trim().max(20).default('0'),
  day0: dayBox, day1: dayBox, day2: dayBox, day3: dayBox, day4: dayBox, day5: dayBox, day6: dayBox,
  cutoffHour: z.coerce.number().int().min(0).max(23).default(18),
});
router.post('/operations/logistics/zones/:publicId/shared-delivery', asyncHandler(async (request, response) => {
  verifyDeferredCsrf(request);
  const input = sharedDeliveryInput.parse(request.body), zonePublicId = z.string().trim().min(3).max(100).parse(request.params.publicId);
  const weekdays = [0, 1, 2, 3, 4, 5, 6].filter(day => Boolean(input['day' + day]));
  const enabled = Boolean(input.enabled), session = await mongoose.startSession();
  let country = '';
  try {
    await session.withTransaction(async () => {
      const zone = await ShippingZone.findOne({ publicId: zonePublicId }).session(session).lean();
      if (!zone) throw new AppError('Delivery area not found.', 404, 'DELIVERY_ZONE_NOT_FOUND');
      country = zone.country;
      const access = await countryAdminAccess(request, { session, write: true, workspace: false, country: zone.country });
      if (access.market?.currency !== zone.currency) throw new AppError('This delivery area uses another currency.', 409, 'DELIVERY_CURRENCY_INVALID');
      const feeMinor = minorFromMajor(input.fee, zone.currency);
      if (!Number.isSafeInteger(feeMinor) || feeMinor > 1e12) throw new AppError('Enter the shared trip fee as a number.', 422, 'SHARED_DELIVERY_FEE_INVALID');
      if (enabled && !weekdays.length) throw new AppError('Choose at least one day for the shared trip.', 422, 'SHARED_DELIVERY_DAYS_REQUIRED');
      if (enabled && feeMinor >= Number(zone.standardFeeMinor || 0)) throw new AppError('The shared trip fee must be lower than the usual delivery fee.', 422, 'SHARED_DELIVERY_FEE_TOO_HIGH');
      const sharedDelivery = { enabled, feeMinor, weekdays, cutoffHour: input.cutoffHour };
      const changed = await ShippingZone.updateOne({ _id: zone._id, updatedAt: new Date(input.version) }, { $set: { sharedDelivery } }, { session });
      if (changed.matchedCount !== 1) throw new AppError('This delivery area changed. Reload and try again.', 409, 'DELIVERY_ZONE_VERSION_CONFLICT');
      await writeAudit(request, 'logistics.shared_delivery_saved', { actor: access.actor, targetType: 'shipping_zone', targetPublicId: zone.publicId, country: zone.country,
        metadata: { before: zone.sharedDelivery || null, after: sharedDelivery }, session });
    });
  } finally { await session.endSession(); }
  setFlash(request, 'success', enabled ? 'Shared delivery saved for this area.' : 'Shared delivery switched off for this area.');
  response.redirect(303, '/admin/settings?' + new URLSearchParams({ section: 'delivery', country }));
}));
function financeRequest(request) { request.requiredOperationalWorkspace = primaryWorkspaceFor(request.user); }
router.post('/operations/logistics/shipments/:publicId/reconcile-cod', asyncHandler(async (request, response) => {
  verifyDeferredCsrf(request); financeRequest(request);
  const shipment = await Shipment.findOne({ publicId: request.params.publicId });
  if (!shipment) throw new AppError('Shipment not found.', 404, 'SHIPMENT_NOT_FOUND');
  await reconcileCod({ shipment, request });
  response.redirect(303, dashboardLanding(request.user));
}));
router.post('/operations/logistics/cod-reconciliation', asyncHandler(async (request, response) => {
  verifyDeferredCsrf(request); financeRequest(request);
  const input = z.object({ deliveryProfileId: z.string().trim().min(5).max(100), businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    country: z.string().regex(/^[A-Z]{2}$/).optional(), currency: z.string().regex(/^[A-Z]{3}$/), declaredAmountMinor: z.coerce.number().int().nonnegative().safe() }).parse(request.body);
  const profile = await DeliveryProfile.findOne({ publicId: input.deliveryProfileId, verificationStatus: 'approved' });
  if (!profile) throw new AppError('Approved delivery partner not found.', 404, 'DELIVERY_NOT_FOUND');
  if (input.country && input.country !== profile.country) throw new AppError('Select the delivery partner’s market.', 422, 'COD_CURRENCY_INVALID');
  await financeAccess(request, { workspace: false, country: profile.country });
  await reconcileCodBatch({ country: profile.country, deliveryUserId: profile.userId, businessDate: input.businessDate,
    currency: input.currency, declaredAmountMinor: input.declaredAmountMinor, request });
  setFlash(request, 'success', 'Driver/day COD batch reconciled to the ledger.');
  response.redirect(303, dashboardLanding(request.user));
}));
export default router;
