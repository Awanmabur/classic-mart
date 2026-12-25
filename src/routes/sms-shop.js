import { Router } from 'express';
import { logger } from '../config/logger.js';
import rateLimit from '../middleware/rate-limit.js';
import { validCallbackToken } from '../services/africastalking.js';
import { handleIncomingSms, handleUssd } from '../services/sms-shop.js';

// Africa's Talking callbacks for ordering by SMS and USSD. Both URLs end with
// a long secret token; without it, or while SMS shopping is off, they are 404.
const router = Router();
const limiter = rateLimit({ scope: 'webhooks:sms-shop', windowMs: 60_000, limit: 900, standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'sms-shop' });
const notFound = response => response.status(404).type('text/plain').send('Not found');

router.post('/webhooks/sms/:token', limiter, (request, response) => {
  if (!validCallbackToken(request.params.token)) return notFound(response);
  // Answer at once; the reply SMS goes out on its own call.
  response.status(200).type('text/plain').send('OK');
  handleIncomingSms(request.body || {}).catch(error => logger.error({ err: error }, 'SMS order message could not be handled'));
});

router.post('/webhooks/ussd/:token', limiter, async (request, response) => {
  if (!validCallbackToken(request.params.token)) return notFound(response);
  const screen = await handleUssd(request.body || {});
  return response.status(200).type('text/plain').send(screen);
});

export default router;
