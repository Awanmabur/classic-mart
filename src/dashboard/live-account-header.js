import { customerAvatar, customerLoyalty, customerWallet, customerCatalogue, customerCartBadge, customerUnread } from './customer-reads.js';
import { CUSTOMER_ROUTES } from './customer-routes.js';
import { overlappedRead } from '../core/overlapped-read.js';

// The Seller shell has no buyer loyalty, wallet, wishlist or cart controls.
// Keep its personal notification count without reading or provisioning those records.
export async function liveSellerAccountHeader(request) {
  const [unread, avatarUrl] = await Promise.all([customerUnread(request), customerAvatar(request)]);
  return { customerRoutes: { ...CUSTOMER_ROUTES, profile: '/account/profile' }, avatarUrl,
    liveHeader: { unread, points: 0, balanceMinor: 0, tier: '', wishlistCount: 0, cartCount: 0 } };
}

/**
 * Start a workspace page's own header and sidebar reads once its access check
 * has passed, so they run alongside the page's data reads instead of after
 * them. Only full page loads of the workspace's own pages start them; exports,
 * JSON reads and other requests keep reading nothing extra. The page still
 * runs its final access check before rendering.
 */
export function prefetchPageChrome(request, pagePaths, loadSidebar) {
  if (!['GET', 'HEAD'].includes(request.method) || request.accepts(['html', 'json']) === 'json') return;
  const path = new URL(request.originalUrl, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pagePaths.has(path)) return;
  // Both reads are memoized for this request; the render awaits the same promises.
  for (const read of [customerUnread(request), customerAvatar(request)]) read.catch(() => {});
  if (loadSidebar) request.pageSidebar = overlappedRead(loadSidebar);
}

/** The sidebar started by prefetchPageChrome, or a fresh read when none was started. */
export function pageSidebar(request, loadSidebar) {
  return request.pageSidebar ? request.pageSidebar() : loadSidebar();
}

export async function liveAccountHeader(request) {
  const [loyalty, wallet, catalogue, cart, unread] = await Promise.all([
    customerLoyalty(request), customerWallet(request), customerCatalogue(request), customerCartBadge(request), customerUnread(request),
  ]);
  return { customerRoutes: CUSTOMER_ROUTES,
    liveHeader: { points: Math.max(0, loyalty?.points || 0), balanceMinor: wallet.balanceMinor, tier: loyalty?.tier || 'Classic',
      wishlistCount: catalogue?.wishlistProductIds?.length || 0, cartCount: (cart?.items || []).reduce((sum, item) => sum + item.quantity, 0), unread } };
}
