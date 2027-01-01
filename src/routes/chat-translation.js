import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { noStore } from '../middleware/request.js';
import { translateConversationMessage } from '../services/chat-translation.js';

// A shopper and a seller read each other's messages in their own language.
const router = Router();
const translateLimit = rateLimit({ scope: 'messages:translate', windowMs: 60_000, limit: 90, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: request => String(request.user?._id || 'anonymous') });

router.post('/api/v1/messages/:threadId/translate', noStore, requireAuth, translateLimit, asyncHandler(async (request, response) => {
  response.json(await translateConversationMessage(request, request.params.threadId));
}));

export default router;
