import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { randomToken } from '../core/crypto.js';
import { noStore } from '../middleware/request.js';
import { subscribeWebPush, unsubscribeWebPush, webPushDeviceStatus, webPushSettings } from '../services/web-push.js';

// Phone alerts: a browser or installed app asks once, then gets order,
// delivery and price-drop alerts. Works with or without an account.
const router = Router();
const pushLimit = rateLimit({ scope: 'web-push', windowMs: 10 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false });

router.get('/api/v1/web-push/key', noStore, pushLimit, asyncHandler(async (request, response) => {
  request.session.csrfToken ||= randomToken();
  response.json({ ...await webPushSettings(), csrfToken: request.session.csrfToken, signedIn: Boolean(request.user) });
}));

router.post('/api/v1/web-push/subscriptions', noStore, pushLimit, asyncHandler(async (request, response) => {
  response.status(201).json(await subscribeWebPush(request, request.body));
}));

router.post('/api/v1/web-push/subscriptions/status', noStore, pushLimit, asyncHandler(async (request, response) => {
  response.json(await webPushDeviceStatus(request, request.body));
}));

router.post('/api/v1/web-push/subscriptions/stop', noStore, pushLimit, asyncHandler(async (request, response) => {
  response.json(await unsubscribeWebPush(request.body));
}));

export default router;
