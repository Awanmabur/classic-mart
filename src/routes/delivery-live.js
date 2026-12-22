import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { noStore } from '../middleware/request.js';
import { orderDeliveryLive, orderDeliveryPhoto } from '../services/delivery-live.js';

// The buyer's live view of a delivery: rider, location, arrival estimate and
// the photo at the door. Same access as the tracking page itself.
const router = Router();
// The tracking page asks every 20 seconds while the rider is on the way.
const liveLimit = rateLimit({ scope: 'orders:delivery-live', windowMs: 10 * 60_000, limit: 90, standardHeaders: 'draft-8', legacyHeaders: false });

router.get('/api/v1/orders/:orderId/delivery-live', noStore, liveLimit, asyncHandler(async (request, response) => {
  response.json({ delivery: await orderDeliveryLive(request, request.params.orderId) });
}));

router.get('/api/v1/orders/:orderId/delivery-photo', liveLimit, asyncHandler(async (request, response) => {
  const image = await orderDeliveryPhoto(request, request.params.orderId);
  response.set('Cache-Control', 'private, max-age=300');
  response.set('Content-Disposition', 'inline');
  response.set('X-Content-Type-Options', 'nosniff');
  response.type('image/webp').send(image);
}));

export default router;
