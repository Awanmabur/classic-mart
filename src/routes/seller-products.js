import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { env } from '../config/env.js';
import { AppError, asyncHandler } from '../core/errors.js';
import { noStore } from '../middleware/request.js';
import { requireAuth, requireVerified, requireOnboarding } from '../middleware/auth.js';
import { loadSellerStore, requireStoreCapability } from '../middleware/store.js';
import { verifyDeferredCsrf } from '../middleware/csrf.js';
import { setFlash } from '../middleware/view.js';
import { canAccessWorkspace, allowedWorkspacesFor } from '../dashboard/access.js';
import { liveSellerAccountHeader as liveAccountHeader } from '../dashboard/live-account-header.js';
import { sellerNavigation, SELLER_LIVE_ROUTES } from '../dashboard/seller-navigation.js';
import { uploadListingPhotos, uploadProductImage } from '../services/media.js';
import { scanUpload, scannerDidNotRun } from '../services/malware.js';
import { snapToSellSuggestion } from '../services/snap-to-sell.js';
import { sellerProductList, sellerProductOptions, sellerProductDetail, createSellerProduct, updateSellerProduct, setSellerProductDoorTrial,
  addSellerProductVariant, updateSellerProductVariant, createSellerProductWarehouse, adjustSellerProductStock,
  uploadSellerProductImage, updateSellerProductImage, removeSellerProductImage, reorderSellerProductImages,
  transitionSellerProduct, sellerShareCardQr } from '../services/seller-products.js';
import { reviewProduct } from '../services/product-moderation.js';
import { loadModerationCataloguePage, streamModerationCatalogueCsv } from '../services/moderation-catalogue-pages.js';
import { moderationPageGates, renderModerationPage } from '../dashboard/moderation-page-view.js';
import { csvCell } from '../core/csv.js';

const router = Router();
const privatePage = (_request, response, next) => { response.set('X-Robots-Tag', 'noindex, nofollow, noarchive'); next(); };
const common = [noStore, privatePage, requireAuth, requireVerified, requireOnboarding];
const seller = [...common, (request, _response, next) => canAccessWorkspace(request.user, 'seller') ? next() : next(new AppError('Seller access is required.', 403, 'DASHBOARD_FORBIDDEN')),
  loadSellerStore, requireStoreCapability('catalogue')];
const reviewer = moderationPageGates();
const mutationLimit = rateLimit({ scope: 'seller-products:1', windowMs: 15 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });
const uploadLimit = rateLimit({ scope: 'seller-products:2', windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });
// A listing has up to ten photos and each is its own upload, so one product must not use up the allowance.
const photoLimit = rateLimit({ scope: 'seller-products:4', windowMs: 15 * 60_000, limit: 150, standardHeaders: 'draft-8', legacyHeaders: false });
const shareLimit = rateLimit({ scope: 'seller-products:3', windowMs: 15 * 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false });
const productPath = id => '/seller/products/' + encodeURIComponent(id);

function preservedDraft(request) {
  const draft = {};
  for (const [field, max] of Object.entries({ title: 180, description: 5000, categoryPublicId: 100, brandPublicId: 100, tags: 500, videoUrl: 800,
    variantTitle: 120, sku: 64, price: 30, compareAt: 30, barcode: 64, weightGrams: 20, optionName: 60, optionValue: 80, active: 5,
    altText: 180, position: 10, reason: 300, reorderPoint: 20, quantity: 20, variantPublicId: 100, warehousePublicId: 100, name: 140, warehouseName: 120, city: 120, address: 300, doorTrial: 5 })) {
    if (typeof request.body?.[field] === 'string') draft[field] = request.body[field].slice(0, max);
  }
  for (const [field, value] of Object.entries(request.body || {}).slice(0, 80)) {
    if (/^attribute\[[a-zA-Z0-9_-]{1,60}\]$/.test(field) && typeof value === 'string') draft[field] = value.slice(0, 500);
  }
  if (request.params.variantId) draft.variantPublicId = request.params.variantId;
  if (request.params.mediaId) draft.mediaPublicId = request.params.mediaId;
  if (request.path.endsWith('/replace')) draft.draftImageAction = 'replace';
  return draft;
}
async function sellerPage(request, response, mode = 'detail', error = '') {
  const filters = { status: String(request.query.status || '').slice(0, 30), search: String(request.query.search || '').slice(0, 100) };
  const [header, data] = await Promise.all([liveAccountHeader(request), mode === 'list'
    ? sellerProductList(request, { after: request.query.after, status: filters.status, q: filters.search })
    : mode === 'create' ? sellerProductOptions(request) : sellerProductDetail(request)]);
  const options = data.options || (mode === 'create' ? data : {});
  const product = data.product;
  return response.render('approved-dashboard', { ...header, workspace: 'seller', initialPage: mode === 'create' ? 'seller-add-product' : 'seller-products',
    customerRoutes: { ...header.customerRoutes, ...SELLER_LIVE_ROUTES },
    allowedWorkspaces: allowedWorkspacesFor(request.user),
    liveSeller: { profileRole: 'Seller', store: options.store || request.store.toObject(), navigation: sellerNavigation(request),
      productFlow: { needsReview: env.approvals.manual, ...options, ...data, store: options.store || request.store.toObject(), mode, filters, stocks: data.stock || [], error,
        draft: error ? preservedDraft(request) : {}, draftSection: error ? request.path.split('/')[4] || 'update' : '', canPublish: product?.status === 'approved',
        canReopen: ['submitted', 'approved', 'published', 'archived'].includes(product?.status),
        canArchive: ['draft', 'submitted', 'changes_requested', 'approved', 'published', 'rejected'].includes(product?.status),
        publicHref: product?.status === 'published' ? '/products/' + encodeURIComponent(product.publicId) : '' } } });
}
const publishedMessage = 'Product published. Use the share card to post it on WhatsApp, TikTok or Facebook.';
const submittedMessage = product => product.status === 'published' ? publishedMessage : 'Product sent for a check. It goes on sale once our team approves it.';
function sellerAction(work, message, mode = 'detail', { steps = false, quiet = false } = {}) {
  return asyncHandler(async (request, response) => {
    try {
      const product = await work(request, response);
      const href = productPath(request.params.publicId || product.publicId);
      // The Add Product page saves in steps and opens the product itself at the end.
      if (steps && request.accepts(['html', 'json']) === 'json') {
        if (!quiet) setFlash(request, 'success', typeof message === 'function' ? message(product) : message);
        return response.json({ publicId: product.publicId, version: product.__v, status: product.status, href });
      }
      setFlash(request, 'success', typeof message === 'function' ? message(product) : message);
      return response.redirect(href);
    } catch (error) {
      const status = error.name === 'ZodError' ? 422 : error.status;
      if ((![422, 409, 413].includes(status) && !scannerDidNotRun(error)) || request.accepts(['html', 'json']) === 'json') throw error;
      response.status(status);
      return sellerPage(request, response, mode, error.name === 'ZodError' ? error.issues[0].message : error.message);
    }
  });
}
const parseUpload = (request, response, upload = uploadProductImage) => new Promise((resolve, reject) => upload(request, response, error => {
  if (error) return reject(error.name === 'MulterError' ? new AppError(error.code === 'LIMIT_FILE_SIZE' ? 'Upload an image smaller than 8 MB.' : 'Upload one product image using the image field.', error.code === 'LIMIT_FILE_SIZE' ? 413 : 422, error.code) : error);
  try { verifyDeferredCsrf(request); resolve(); } catch (csrfError) { reject(csrfError); }
}));
router.get('/seller/products', ...seller, asyncHandler((request, response) => sellerPage(request, response, 'list')));
router.get('/seller/products/new', ...seller, asyncHandler((request, response) => sellerPage(request, response, 'create')));
router.get('/seller/products/export.csv', ...seller, uploadLimit, asyncHandler(async (request, response) => {
  const filters = { status: String(request.query.status || '').slice(0, 30), q: String(request.query.search || '').slice(0, 100) };
  let result = await sellerProductList(request, filters);

  response.type('text/csv').set('Content-Disposition', 'attachment; filename="classic-mart-products.csv"');
  response.write('Product,Store,PriceMinor,Currency,AvailableStock,Status\r\n');
  while (!response.destroyed) {
    const output = result.items.map(product => {
      return [product.title, request.store.name, product.priceMinor, product.currency, product.availableStock, product.status].map(csvCell).join(',') + '\r\n';
    }).join('');
    if (output && !response.write(output)) await new Promise((resolve, reject) => {
      const cleanup = () => { response.off('drain', drained); response.off('close', closed); response.off('error', failed); };
      const drained = () => { cleanup(); resolve(); };
      const closed = () => { cleanup(); resolve(); };
      const failed = error => { cleanup(); reject(error); };
      response.once('drain', drained); response.once('close', closed); response.once('error', failed);
    });
    if (!result.page.hasMore) break;
    result = await sellerProductList(request, { ...filters, after: result.page.next });
  }
  if (!response.destroyed) response.end();
}));
router.get('/seller/products/:publicId/share-qr.png', ...seller, shareLimit, asyncHandler(async (request, response) => {
  const image = await sellerShareCardQr(request);
  response.type('png').set('Cache-Control', 'private, max-age=300').send(image);
}));
router.get('/seller/products/:publicId', ...seller, asyncHandler((request, response) => sellerPage(request, response)));
for (const [id, href] of [['seller-products', '/seller/products'], ['seller-add-product', '/seller/products/new']]) {
  router.get('/dashboard/' + id, ...seller.slice(0, 6), (request, response) => response.redirect(308, href + new URL(request.originalUrl, 'http://localhost').search));
}
router.post('/seller/products', ...seller, mutationLimit, sellerAction(createSellerProduct, 'Product draft created.', 'create', { steps: true }));
// Snap to sell: up to four photos of one item in, a suggested listing out. Nothing is saved until the seller presses Save.
router.post('/seller/products/snap', ...seller, uploadLimit, asyncHandler(async (request, response) => {
  await parseUpload(request, response, uploadListingPhotos);
  if (!request.files?.length) throw new AppError('Take or choose a photo of your item.', 422, 'SNAP_IMAGE_REQUIRED');
  await Promise.all(request.files.map(file => scanUpload(file.buffer)));
  response.set('Cache-Control', 'private, no-store');
  response.json(await snapToSellSuggestion(request, request.files.map(file => file.buffer)));
}));
for (const [suffix, handler, message] of [
  ['update', updateSellerProduct, 'Product details saved.'], ['variants', addSellerProductVariant, 'Variant added.'],
  ['variants/:variantId', updateSellerProductVariant, 'Variant saved.'], ['warehouses', createSellerProductWarehouse, 'Warehouse created.'],
  ['stock', adjustSellerProductStock, 'Stock adjustment recorded.'], ['images/reorder', reorderSellerProductImages, 'Image order saved.'],
  ['door-trial', setSellerProductDoorTrial, 'Try at the door setting saved.'],
]) router.post('/seller/products/:publicId/' + suffix, ...seller, mutationLimit, sellerAction(handler, message));
router.post('/seller/products/:publicId/images', ...seller, photoLimit, sellerAction(async (request, response) => {
  await parseUpload(request, response); return uploadSellerProductImage(request);
}, 'Product image uploaded.', 'detail', { steps: true, quiet: true }));
router.post('/seller/products/:publicId/images/:mediaId/replace', ...seller, photoLimit, sellerAction(async (request, response) => {
  await parseUpload(request, response); return uploadSellerProductImage(request);
}, 'Product image replaced.'));
router.post('/seller/products/:publicId/images/:mediaId', ...seller, mutationLimit, sellerAction(request => {
  if (request.body.action === 'remove') return removeSellerProductImage(request);
  if (request.body.action !== 'update') throw new AppError('Choose a valid image action.', 422, 'IMAGE_ACTION_INVALID');
  return updateSellerProductImage(request);
}, 'Product image updated.'));
for (const action of ['submit', 'publish', 'archive', 'reopen']) router.post('/seller/products/:publicId/' + action, ...seller, mutationLimit,
  sellerAction(request => transitionSellerProduct(request, action === 'reopen' ? 'draft' : action),
    ({ submit: submittedMessage, publish: publishedMessage, archive: 'Product archived.', reopen: 'Product returned to draft. Publish it again after editing.' })[action], 'detail', { steps: action === 'submit' }));

async function reviewPage(request, response, error = '') {
  const flow = await loadModerationCataloguePage(request, 'moderator-products', { forPageResponse: ['GET', 'HEAD'].includes(request.method) });
  flow.error = error;
  if (flow.selected?.productFlow) {
    flow.selected.productFlow.error = error;
    flow.selected.productFlow.draft = error && typeof request.body?.reason === 'string' ? { reason: request.body.reason.slice(0, 1000) } : {};
  }
  return renderModerationPage(request, response, 'moderator-products', flow);
}
router.get('/moderation/products/export.csv', ...reviewer, uploadLimit, asyncHandler((request,response) => streamModerationCatalogueCsv(request,response,'moderator-products')));
router.get('/moderation/products', ...reviewer, asyncHandler((request, response) => reviewPage(request, response)));
router.get('/moderation/products/:publicId', ...reviewer, asyncHandler((request, response) => reviewPage(request, response)));
router.get('/dashboard/moderator-products', ...reviewer, (request, response) => response.redirect(308, '/moderation/products' + new URL(request.originalUrl, 'http://localhost').search));
for (const action of ['claim', 'release', 'decision']) router.post('/moderation/products/:publicId/' + action, ...reviewer, mutationLimit, asyncHandler(async (request, response) => {
  try { await reviewProduct(request, action); setFlash(request, 'success', 'Product review updated.'); return response.redirect('/moderation/products/' + encodeURIComponent(request.params.publicId)); }
  catch (error) {
    const status = error.name === 'ZodError' ? 422 : error.status;
    if (![422, 409].includes(status) || request.accepts(['html', 'json']) === 'json') throw error;
    response.status(status);
    return reviewPage(request, response, error.name === 'ZodError' ? error.issues[0].message : error.message);
  }
}));
export default router;
