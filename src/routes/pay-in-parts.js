import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { randomToken } from '../core/crypto.js';
import { noStore } from '../middleware/request.js';
import { buyPlanItem, cancelPayPlan, myPayPlans, payPlanPart, payPlanView, productPayOffer, startPayPlan } from '../services/pay-in-parts.js';

// Pay in parts: a quarter today, the rest weekly, into the shopper's own wallet.
const router = Router();
const readLimit = rateLimit({ scope: 'pay-in-parts:read', windowMs: 10 * 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false });
const writeLimit = rateLimit({ scope: 'pay-in-parts:write', windowMs: 60 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false });
const csrf = request => (request.session.csrfToken ||= randomToken());
const privatePage = (request, response, next) => {
  response.set({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' });
  if (!request.user) return response.redirect(`/login?next=${encodeURIComponent(request.originalUrl.split('?')[0])}`);
  return next();
};

router.get('/pay-in-parts', noStore, readLimit, privatePage, asyncHandler(async (request, response) => {
  response.render('pay-in-parts', { plans: await myPayPlans(request), plan: null, csrfToken: csrf(request) });
}));

router.get('/pay-in-parts/:planId', noStore, readLimit, privatePage, asyncHandler(async (request, response) => {
  response.render('pay-in-parts', { plans: null, plan: await payPlanView(request, request.params.planId), csrfToken: csrf(request) });
}));

router.get('/api/v1/pay-in-parts/products/:productId', noStore, readLimit, asyncHandler(async (request, response) => {
  response.json({ ...await productPayOffer(request, request.params.productId, typeof request.query.variant === 'string' ? request.query.variant : ''), csrfToken: csrf(request) });
}));

router.get('/api/v1/pay-in-parts/:planId', noStore, readLimit, asyncHandler(async (request, response) => {
  response.json({ plan: await payPlanView(request, request.params.planId) });
}));

router.post('/api/v1/pay-in-parts', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.status(201).json(await startPayPlan(request, request.body));
}));

router.post('/api/v1/pay-in-parts/:planId/pay', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.json(await payPlanPart(request, request.params.planId, request.body));
}));

router.post('/api/v1/pay-in-parts/:planId/buy', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.json(await buyPlanItem(request, request.params.planId));
}));

router.post('/api/v1/pay-in-parts/:planId/cancel', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.json(await cancelPayPlan(request, request.params.planId));
}));

export default router;
