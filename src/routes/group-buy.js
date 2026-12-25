import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { randomToken } from '../core/crypto.js';
import { noStore } from '../middleware/request.js';
import { claimGroupPrice, groupBuyView, joinGroupBuy, productGroupOffer, sendGroupPhoneCode, startGroupBuy } from '../services/group-buy.js';

// Group buy for shoppers, with or without an account.
const router = Router();
const readLimit = rateLimit({ scope: 'group-buy:read', windowMs: 10 * 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false });
const writeLimit = rateLimit({ scope: 'group-buy:write', windowMs: 60 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });
// Each text message costs money: a tight limit per address on top of the
// per-number and per-browser limits in the service.
const codeLimit = rateLimit({ scope: 'group-buy:phone-code', windowMs: 60 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });
const csrf = request => (request.session.csrfToken ||= randomToken());

router.get('/group/:token', noStore, readLimit, asyncHandler(async (request, response) => {
  response.set({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' });
  let group = null, problem = '';
  try { group = await groupBuyView(request, request.params.token); }
  catch (error) { if (error.status !== 404) throw error; problem = error.message; response.status(404); }
  response.render('group-buy', { group, problem, csrfToken: csrf(request) });
}));

router.get('/api/v1/group-buys/products/:productId', noStore, readLimit, asyncHandler(async (request, response) => {
  response.json({ ...await productGroupOffer(request, request.params.productId), csrfToken: csrf(request) });
}));

router.get('/api/v1/group-buys/:token', noStore, readLimit, asyncHandler(async (request, response) => {
  response.json({ group: await groupBuyView(request, request.params.token), csrfToken: csrf(request) });
}));

router.post('/api/v1/group-buys/phone-code', noStore, codeLimit, asyncHandler(async (request, response) => {
  response.json(await sendGroupPhoneCode(request, request.body));
}));

router.post('/api/v1/group-buys', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.status(201).json({ group: await startGroupBuy(request, request.body) });
}));

router.post('/api/v1/group-buys/:token/join', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.json({ group: await joinGroupBuy(request, request.params.token, request.body) });
}));

router.post('/api/v1/group-buys/:token/claim', noStore, writeLimit, asyncHandler(async (request, response) => {
  const result = await claimGroupPrice(request, request.params.token);
  response.json({ checkout: result.checkout });
}));

export default router;
