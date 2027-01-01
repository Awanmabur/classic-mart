import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { logger } from '../config/logger.js';
import { validSignature, verifySubscription, whatsappConfigured } from '../services/whatsapp.js';
import { handleWhatsAppWebhook } from '../services/whatsapp-shop.js';

// Meta's WhatsApp webhook. Nothing here answers until WhatsApp is set up, and
// every POST must carry Meta's signature over the exact body it sent.
const router = Router();
const limiter = rateLimit({ scope: 'webhooks:whatsapp', windowMs: 60_000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'whatsapp-webhook' });

router.get('/webhooks/whatsapp', limiter, (request, response) => {
  const challenge = verifySubscription(request.query);
  if (!challenge) return response.status(whatsappConfigured() ? 403 : 404).type('text/plain').send(whatsappConfigured() ? 'Forbidden' : 'Not found');
  return response.status(200).type('text/plain').send(challenge);
});

router.post('/webhooks/whatsapp', limiter, (request, response) => {
  if (!whatsappConfigured()) return response.status(404).json({ error: { code: 'NOT_FOUND' } });
  if (!validSignature(request.rawBody, request.get('x-hub-signature-256'))) return response.status(401).json({ error: { code: 'WHATSAPP_SIGNATURE_INVALID' } });
  // Meta wants a quick 200; the answers go out on their own calls. A repeat
  // delivery of the same message is ignored.
  response.status(200).json({ received: true });
  handleWhatsAppWebhook(request.body).catch(error => logger.error({ err: error }, 'WhatsApp webhook could not be handled'));
});

export default router;
