import { AppError } from '../core/errors.js';
import { SellerVerification } from '../models/index.js';
import { getOrCreateStore, sellerStoreAccesses, storeCapabilities } from '../services/store.js';
import { overlappedRead } from '../core/overlapped-read.js';
import { currentCustomerAccess } from '../services/customer-access.js';

export async function loadSellerStore(request, response, next) {
  try {
    // Both checks only read here, so they run together. The current identity and
    // device are confirmed before the store selection, or any first-visit store
    // provisioning, goes ahead.
    const accessesRead = overlappedRead(() => sellerStoreAccesses(request.user));
    await currentCustomerAccess(request);
    const accesses = await accessesRead();
    const access = await getOrCreateStore(request.user, { preferredStorePublicId: request.session?.activeStorePublicId || '', strictPreferred: Boolean(request.session?.activeStorePublicId), accesses });
    request.store = access.store;
    request.storeMembership = access.membership;
    response.locals.store = access.store;
    response.locals.storeMembership = access.membership;
    response.locals.availableStores = access.availableStores;
    if (request.session) request.session.activeStorePublicId = access.store.publicId;
    // The verification notice tells the seller whether they or Classic Mart act next.
    if (request.method === 'GET' && access.store.status === 'pending_verification') {
      response.locals.storeVerification = await SellerVerification.findOne({ storeId: access.store._id }).select('status reviewReason').lean();
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireStoreCapability(capability) {
  return function storeCapability(request, _response, next) {
    if (request.store?.status === 'suspended') {
      const path = request.path.toLowerCase().replace(/\/$/, '');
      const policyCase = /^\/seller\/(?:trust-cases|cases)(?:\/|$)/.test(path);
      const billingRead = request.method === 'GET' && path === '/seller/subscription';
      const lockedSettingsRead = request.method === 'GET' && path === '/seller/store';
      const billingControl = request.method === 'POST' && /^\/seller\/subscription\/(?:enrollments\/[^/]+\/cancel|payments\/[^/]+\/reconcile)$/.test(path);
      if (!policyCase && !billingRead && !lockedSettingsRead && !billingControl) return next(new AppError('Trading is suspended. Review your private policy cases.', 409, 'STORE_LOCKED'));
    }
    const granted = storeCapabilities(request.storeMembership?.role);
    if (granted.has('*') || granted.has(capability)) return next();
    return next(new AppError('Your store staff role does not allow that action.', 403, 'STORE_PERMISSION_DENIED'));
  };
}
