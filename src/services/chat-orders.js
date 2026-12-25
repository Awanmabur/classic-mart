import mongoose from 'mongoose';
import { logger } from '../config/logger.js';
import { decryptSensitive } from '../core/sensitive.js';
import { GiftOrder, Order, Shipment } from '../models/index.js';
import { chatPhrase } from './chat-shop-phrases.js';
import { chatSessionKey, link, moneyMinor, options, text } from './chat-replies.js';
import { cancelOrder } from './checkout.js';
import { collectionForTracking } from './pickup-agents.js';

// "My orders" in a chat. Orders placed in this very chat can be opened, paid,
// cancelled and repeated here. Orders made elsewhere with the same phone
// number show their status only; the rest needs the site's own checks.

export function orderState(order) {
  if (['cancelled', 'expired', 'cancellation_pending'].includes(order.status) || order.fulfillmentState === 'cancelled') return 'cancelled';
  if (order.status === 'refunded') return 'refunded';
  if (order.fulfillmentState === 'delivered') return 'delivered';
  if (['shipped', 'partially_shipped', 'partially_delivered'].includes(order.fulfillmentState)) return 'shipped';
  if (['processing', 'ready', 'partially_ready'].includes(order.fulfillmentState)) return 'processing';
  if (['paid', 'partially_refunded'].includes(order.status)) return 'paid';
  if (order.status === 'confirmed') return 'confirmed';
  return 'pending_payment';
}

const statusOf = (order, language) => chatPhrase(language, `status_${orderState(order)}`);

// Gifts stay a surprise, so a gift's receiver never sees it here.
export async function ordersView(chat, phone, { details = false } = {}) {
  const language = chat.language, key = chatSessionKey(chat);
  const since = new Date(Date.now() - 180 * 86_400_000);
  const rows = await Order.find({ $or: [{ 'contact.phone': phone }, { sessionKey: key }], createdAt: mongoose.trusted({ $gte: since }) }).sort({ createdAt: -1 }).limit(8).select('_id publicId status fulfillmentState sessionKey items.title createdAt').lean();
  const gifts = new Set((await GiftOrder.find({ orderId: mongoose.trusted({ $in: rows.map(row => row._id) }) }).select('orderId').lean()).map(row => String(row.orderId)));
  const orders = rows.filter(row => !gifts.has(String(row._id))).slice(0, 5);
  if (!orders.length) return { replies: [text(chatPhrase(language, 'orders_none'))] };
  const own = details ? orders.filter(order => order.sessionKey === key) : [];
  const others = orders.filter(order => !own.includes(order));
  const replies = [];
  if (others.length) {
    const lines = others.map(order => `${order.publicId}: ${statusOf(order, language)}`).join('\n');
    replies.push(text(chatPhrase(language, 'orders', { lines, link: link('/track-order') })));
  }
  if (own.length) replies.push(options(chatPhrase(language, 'order_pick'), own.map(order => ({ id: `o:${order.publicId}`, title: order.items?.[0]?.title || order.publicId, description: `${order.publicId} · ${statusOf(order, language)}` })), { style: 'list', button: chatPhrase(language, 'menu_orders') }));
  return { replies };
}

export const ownOrder = (chat, orderId) => Order.findOne({ publicId: String(orderId), sessionKey: chatSessionKey(chat) }).lean();

const cancellable = order => ['pending_payment', 'confirmed', 'paid'].includes(order.status)
  && ['unfulfilled', 'processing'].includes(order.fulfillmentState) && ['none', 'rejected'].includes(order.cancellationState || 'none');

// The code the buyer gives the rider or shows at the pickup shop.
async function handoverCode(order, language) {
  if (order.deliveryMethod === 'pickup') {
    const collection = await collectionForTracking(order.publicId, { canMutate: true });
    if (collection) return collection.code ? chatPhrase(language, 'collect_code', { code: collection.code, name: collection.agent.name }) : '';
  }
  const shipment = await Shipment.findOne({ orderPublicId: order.publicId }).select('status +deliveryCodeEncrypted').lean();
  if (!shipment?.deliveryCodeEncrypted || !['assigned', 'picked_up', 'in_transit', 'rescheduled'].includes(shipment.status)) return '';
  try { return chatPhrase(language, 'order_code', { code: decryptSensitive(shipment.deliveryCodeEncrypted) }); } catch { return ''; }
}

export async function orderDetails(chat, market, orderId) {
  const language = chat.language, order = await ownOrder(chat, orderId);
  if (!order) return { replies: [text(chatPhrase(language, 'orders_none'))] };
  const code = await handoverCode(order, language);
  const body = chatPhrase(language, 'order_view', {
    id: order.publicId, status: statusOf(order, language), total: moneyMinor(order.totals.totalMinor, market), code: code ? `\n\n${code}` : '',
    lines: order.items.map(item => `${item.title}${item.variantTitle && item.variantTitle !== 'Default' ? ` (${item.variantTitle})` : ''} × ${item.quantity}`).join('\n'),
  });
  const payable = order.status === 'pending_payment' && order.reservationExpiresAt > new Date();
  return { replies: [options(body, [
    ...(payable ? [{ id: `o:${order.publicId}:pay`, title: chatPhrase(language, 'pay_short') }] : []),
    ...(cancellable(order) ? [{ id: `o:${order.publicId}:cancel`, title: chatPhrase(language, 'order_cancel') }] : []),
    { id: `o:${order.publicId}:again`, title: chatPhrase(language, 'order_again') },
  ])] };
}

export async function cancelFromChat(chat, request, orderId, { sure = false } = {}) {
  const language = chat.language, order = await ownOrder(chat, orderId);
  if (!order) return { replies: [text(chatPhrase(language, 'orders_none'))] };
  const tooLate = { replies: [text(chatPhrase(language, 'order_cancel_no', { id: order.publicId, link: link('/help') }))] };
  if (!cancellable(order)) return tooLate;
  if (!sure) {
    return { replies: [options(chatPhrase(language, 'order_cancel_sure', { id: order.publicId }), [
      { id: `o:${order.publicId}:cancelyes`, title: chatPhrase(language, 'order_cancel_yes') }, { id: `o:${order.publicId}`, title: chatPhrase(language, 'order_keep') },
    ])] };
  }
  try {
    const done = await cancelOrder(request, order.publicId, 'Cancelled by the customer in chat');
    const refunding = done.refundState !== 'none';
    // Told here, so the update worker need not say it again. A refund still
    // gets its own message when it is done.
    await Order.updateOne({ _id: order._id, 'whatsappUpdates.open': true }, { $set: { 'whatsappUpdates.lastState': 'cancelled', 'whatsappUpdates.open': refunding } });
    return { replies: [text(chatPhrase(language, refunding ? 'order_cancelled_refund' : 'order_cancelled', { id: order.publicId }))] };
  } catch (error) {
    if (!error.status || error.status >= 500) throw error;
    logger.info({ code: error.code, order: order.publicId }, 'Chat order could not be cancelled');
    return tooLate;
  }
}

/** The items of one past order from this chat, or of the latest one. */
export async function pastOrderItems(chat, orderId = '') {
  const order = orderId ? await ownOrder(chat, orderId) : await Order.findOne({ sessionKey: chatSessionKey(chat) }).sort({ createdAt: -1 }).lean();
  return (order?.items || []).map(item => ({ productId: item.productPublicId, variantId: item.variantPublicId, quantity: item.quantity }));
}
