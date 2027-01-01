import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { randomToken } from '../core/crypto.js';
import { noStore } from '../middleware/request.js';
import { confirmGift, giftPage } from '../services/gifts.js';

// The receiver's side of a gift: no account, only the private link.
const router = Router();
const readLimit = rateLimit({ scope: 'gifts:read', windowMs: 10 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });
const writeLimit = rateLimit({ scope: 'gifts:write', windowMs: 60 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });

router.get('/gift/:token', noStore, readLimit, asyncHandler(async (request, response) => {
  response.set({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' });
  let gift = null, problem = '';
  try { gift = await giftPage(request.params.token); }
  catch (error) { if (error.status !== 404) throw error; problem = error.message; response.status(404); }
  response.render('gift', { gift, giftToken: gift ? request.params.token : '', problem, csrfToken: (request.session.csrfToken ||= randomToken()) });
}));

router.post('/api/v1/gifts/:token', noStore, writeLimit, asyncHandler(async (request, response) => {
  response.json({ gift: await confirmGift(request.params.token, request.body, { country: request.country?.code }) });
}));

export default router;
