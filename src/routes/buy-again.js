import { Router } from 'express';
import { z } from 'zod';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler, AppError } from '../core/errors.js';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { noStore } from '../middleware/request.js';
import { setFlash } from '../middleware/view.js';
import { currentCustomerAccess } from '../services/customer-access.js';
import { addCartItem } from '../services/checkout.js';
import { buyAgainItems, intervalLabel, reorderLastOrder, reorderOrder, setRepeatReminder } from '../services/buy-again.js';

const router = Router();
const buyAgainLimit = rateLimit({ scope: 'buy-again:write', windowMs: 10 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });
const reminderSchema = z.object({ variantPublicId: z.string().trim().min(1).max(100), intervalDays: z.coerce.number().int().min(0).max(60) });
const itemSchema = z.object({ productPublicId: z.string().trim().min(1).max(100), variantPublicId: z.string().trim().max(100).optional().default(''), quantity: z.coerce.number().int().min(1).max(99).default(1) });

router.use(['/api/v1/account/buy-again', '/api/v1/account/reminders', '/account/buy-again', '/account/reminders'], noStore, requireAuth, requireVerified);

function summary({ added, skipped }) {
  const count = added.reduce((sum, line) => sum + line.quantity, 0);
  const message = count ? `Added ${count} item${count === 1 ? '' : 's'} to your cart.` : 'None of these items can be bought right now.';
  const details = skipped.length ? `Not added: ${skipped.map(line => `${line.title} (${line.reason})`).join(', ')}`.slice(0, 500) : undefined;
  return { count, message, details };
}

function reminderMessage(reminder) {
  return reminder ? `We'll remind you to buy ${reminder.title} every ${intervalLabel(reminder.intervalDays)}.` : 'Reminder switched off.';
}

router.get('/api/v1/account/buy-again', asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  response.json({ items: await buyAgainItems(request, { limit: Number(request.query.limit) > 0 ? Math.min(24, Number(request.query.limit)) : 12 }) });
}));

router.post('/api/v1/account/buy-again/last-order', buyAgainLimit, asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  const result = await reorderLastOrder(request);
  response.json({ ...result, ...summary(result) });
}));

router.post('/api/v1/account/buy-again/orders/:orderId', buyAgainLimit, asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  const result = await reorderOrder(request, request.params.orderId);
  response.json({ ...result, ...summary(result) });
}));

router.put('/api/v1/account/reminders/:variantId', buyAgainLimit, asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  const input = reminderSchema.parse({ variantPublicId: request.params.variantId, intervalDays: request.body?.intervalDays });
  const reminder = await setRepeatReminder(request, input);
  response.json({ reminder, message: reminderMessage(reminder) });
}));

// Plain form versions, so the buttons on the orders page work without JavaScript.
router.post('/account/buy-again/orders/:orderId', buyAgainLimit, asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  try {
    const result = await reorderOrder(request, request.params.orderId);
    const { message, details } = summary(result);
    setFlash(request, result.added.length ? 'success' : 'error', message, details);
    return response.redirect(303, result.added.length ? '/cart' : '/orders');
  } catch (error) {
    if (!(error instanceof AppError) || error.status >= 500) throw error;
    setFlash(request, 'error', error.message);
    return response.redirect(303, '/orders');
  }
}));

router.post('/account/buy-again/items', buyAgainLimit, asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  const input = itemSchema.safeParse(request.body || {});
  if (!input.success) { setFlash(request, 'error', 'Choose an item to add.'); return response.redirect(303, '/orders#buy-again'); }
  try {
    await addCartItem(request, { productId: input.data.productPublicId, variantId: input.data.variantPublicId || undefined, quantity: input.data.quantity });
    setFlash(request, 'success', 'Added to your cart.');
    return response.redirect(303, '/cart');
  } catch (error) {
    if (!(error instanceof AppError) || error.status >= 500) throw error;
    setFlash(request, 'error', error.message);
    return response.redirect(303, '/orders#buy-again');
  }
}));

router.post('/account/reminders', buyAgainLimit, asyncHandler(async (request, response) => {
  await currentCustomerAccess(request);
  const input = reminderSchema.safeParse(request.body || {});
  if (!input.success) { setFlash(request, 'error', 'Choose how often to be reminded.'); return response.redirect(303, '/orders#buy-again'); }
  try {
    const reminder = await setRepeatReminder(request, input.data);
    setFlash(request, 'success', reminderMessage(reminder));
  } catch (error) {
    if (!(error instanceof AppError) || error.status >= 500) throw error;
    setFlash(request, 'error', error.message);
  }
  return response.redirect(303, '/orders#buy-again');
}));

export default router;
