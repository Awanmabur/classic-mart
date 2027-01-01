import { Router } from 'express';
import { z } from 'zod';
import { AppError, asyncHandler } from '../core/errors.js';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { verifyDeferredCsrf } from '../middleware/csrf.js';
import rateLimit from '../middleware/rate-limit.js';
import { setFlash } from '../middleware/view.js';
import { applyAsPickupAgent, collectAtAgent, decidePickupAgent, pickupAgentPage } from '../services/pickup-agents.js';

// Neighbourhood pickup agents: the shop's own page, the application, the
// handover to buyers and the administrator's decision.
const router = Router();
const agentLimit = rateLimit({ scope: 'pickup-agents:write', windowMs: 15 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });
const wantsJson = request => String(request.get('accept') || '').includes('application/json');

router.get('/pickup-agent', asyncHandler(async (request, response) => {
  response.set({ 'Cache-Control': 'private, no-store' });
  const flow = request.user ? await pickupAgentPage(request) : { point: null };
  response.render('pickup-agent', { flow, signedIn: Boolean(request.user) });
}));

router.post('/pickup-agent/apply', requireAuth, requireVerified, agentLimit, asyncHandler(async (request, response) => {
  await applyAsPickupAgent(request, request.body);
  if (wantsJson(request)) return response.status(201).json({ applied: true });
  setFlash(request, 'success', 'Thank you. We will check your shop and let you know.');
  return response.redirect(303, '/pickup-agent');
}));

const collectInput = z.object({ orderId: z.string().trim().min(3).max(100), code: z.string().trim().max(12) });
router.post('/pickup-agent/collect', requireAuth, requireVerified, agentLimit, asyncHandler(async (request, response) => {
  const input = collectInput.parse(request.body);
  try {
    const result = await collectAtAgent(request, input.orderId, input.code);
    if (wantsJson(request)) return response.json({ collected: result });
    setFlash(request, 'success', 'Handed over. The buyer has their parcel.');
  } catch (error) {
    if (wantsJson(request) || !(error instanceof AppError)) throw error;
    setFlash(request, 'error', error.message);
  }
  return response.redirect(303, '/pickup-agent');
}));

router.post('/operations/pickup-agents/:publicId/decision', requireAuth, requireVerified, agentLimit, asyncHandler(async (request, response) => {
  verifyDeferredCsrf(request);
  const point = await decidePickupAgent(request, request.params.publicId, request.body);
  if (wantsJson(request)) return response.json({ status: point.agent.status });
  setFlash(request, 'success', { approve: 'Shop approved as a pickup point.', reject: 'Application turned down.', suspend: 'Pickup point paused.' }[request.body.decision] || 'Saved.');
  return response.redirect(303, '/admin/settings?' + new URLSearchParams({ section: 'delivery', country: point.country }));
}));

export default router;
