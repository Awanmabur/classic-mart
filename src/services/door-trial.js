import mongoose from 'mongoose';
import { AppError } from '../core/errors.js';
import { Order, PaymentIntent, Refund, SellerOrder, Shipment } from '../models/index.js';
import { writeAudit } from './audit.js';
import { deliveryAccess, deliveryVersion } from './delivery-workspace-access.js';
import { shipmentSource } from './delivery-source.js';
import { assertWarehouseAccess } from './warehouse-operations.js';

// Try at the door: the buyer tries the items marked for it when the rider
// arrives and gives back what they do not want. The rider records what came
// back before the delivery code is checked, so a cash buyer pays only for what
// they keep. A different warehouse operator confirms the goods came back;
// only then can Finance reconcile the cash and make the refund for them.

const EDITABLE = new Set(['picked_up', 'in_transit']);
const fail = (message, code = 'DOOR_RETURN_INVALID', status = 422) => { throw new AppError(message, status, code); };
const recordId = value => { const text = String(value || '').trim(); if (!/^[a-z][a-z0-9_-]{4,99}$/.test(text)) fail('Choose a valid record.'); return text; };
export const doorRefundKey = shipment => `door-return:${shipment.publicId}`;

async function transaction(work) {
  const session = await mongoose.startSession();
  try { let result; await session.withTransaction(async () => { result = await work(session); }); return result; }
  finally { await session.endSession(); }
}

/** What the buyer paid for each order line, from the seller order snapshot made at checkout. */
async function paidByLine(order, session = null) {
  const sellerOrders = await SellerOrder.find({ orderId: order._id }).select('storePublicId items.orderLineId items.customerPaidMinor').session(session).lean();
  const paid = new Map();
  for (const sellerOrder of sellerOrders) for (const line of sellerOrder.items || []) if (line.orderLineId) paid.set(`${sellerOrder.storePublicId}:${line.orderLineId}`, Number(line.customerPaidMinor || 0));
  return paid;
}

// Part of a line is valued in proportion, rounded down, so what the buyer
// still pays for the kept part is never less than its share.
const shareOf = (paid, quantity, of) => (quantity >= of ? paid : Math.floor((paid * quantity) / of));

/** The lines a rider may take back, with what each one would come to. */
export async function doorTrialLines(order, session = null) {
  const paid = await paidByLine(order, session);
  return (order.items || []).filter(item => item.doorTrial === true).map(item => ({
    linePublicId: item.linePublicId, storePublicId: item.storePublicId, productPublicId: item.productPublicId,
    title: item.variantTitle && item.variantTitle !== 'Default' && item.variantTitle !== 'Standard' ? `${item.title} (${item.variantTitle})` : item.title,
    quantity: Number(item.quantity || 0), paidMinor: paid.get(`${item.storePublicId}:${item.linePublicId}`) || 0,
  })).filter(line => line.quantity > 0 && line.paidMinor > 0);
}

/** For the rider's job page. */
export async function doorTrialView(shipment, order) {
  if (shipment.kind !== 'outbound' || !order) return null;
  const lines = await doorTrialLines(order);
  if (!lines.length) return null;
  const back = new Map((shipment.doorReturn?.lines || []).map(line => [line.linePublicId, line.quantity]));
  const amountMinor = Number(shipment.doorReturn?.amountMinor || 0);
  return {
    editable: EDITABLE.has(shipment.status),
    lines: lines.map(line => ({ linePublicId: line.linePublicId, title: line.title, quantity: line.quantity, returned: back.get(line.linePublicId) || 0 })),
    amountMinor,
    codDueMinor: shipment.cod?.required ? Math.max(0, Number(shipment.cod.amountMinor || 0) - amountMinor) : null,
    receivedAt: shipment.doorReturn?.receivedAt || null,
  };
}

/**
 * The rider records what the buyer gave back, as quantities per line
 * (form fields named back:<line>). All zero clears it. The buyer must keep at
 * least one item; a parcel refused in full goes back as a failed delivery.
 */
export async function recordDoorReturn(request) {
  return transaction(async session => {
    const access = await deliveryAccess(request, { session, write: true, approved: true });
    const shipment = await Shipment.findOne({ publicId: recordId(request.params.publicId), deliveryUserId: access.actor._id, country: access.market.code }).session(session);
    if (!shipment) fail('Assigned delivery not found.', 'SHIPMENT_NOT_FOUND', 404);
    deliveryVersion(request.body.version, shipment);
    if (shipment.kind !== 'outbound' || !EDITABLE.has(shipment.status)) fail('Record what was given back while the parcel is with you, before you confirm delivery.', 'DOOR_RETURN_CLOSED', 409);
    const { order } = await shipmentSource(shipment, { session, write: true });
    const lines = await doorTrialLines(order, session);
    if (!lines.length) fail('Nothing in this order can be tried at the door.', 'DOOR_TRIAL_UNAVAILABLE', 409);
    const chosen = [];
    for (const line of lines) {
      const raw = request.body?.[`back:${line.linePublicId}`];
      if (raw === undefined || raw === '') continue;
      if (!/^\d{1,4}$/.test(String(raw))) fail('Enter how many of each item were given back.');
      const quantity = Number(raw);
      if (quantity > line.quantity) fail(`Only ${line.quantity} of ${line.title} were delivered.`);
      if (quantity > 0) chosen.push({ linePublicId: line.linePublicId, storePublicId: line.storePublicId, productPublicId: line.productPublicId, title: line.title.slice(0, 220), quantity, grossMinor: shareOf(line.paidMinor, quantity, line.quantity) });
    }
    const unknown = Object.keys(request.body || {}).filter(key => key.startsWith('back:') && !lines.some(line => `back:${line.linePublicId}` === key));
    if (unknown.length) fail('That item cannot be tried at the door.');
    const totalUnits = (order.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const returnedUnits = chosen.reduce((sum, line) => sum + line.quantity, 0);
    if (chosen.length && returnedUnits >= totalUnits) fail('The buyer must keep at least one item. If they refuse everything, record a failed delivery and bring the parcel back.', 'DOOR_RETURN_ALL', 409);
    const amountMinor = chosen.reduce((sum, line) => sum + line.grossMinor, 0);
    if (shipment.cod?.required && amountMinor > Number(shipment.cod.amountMinor || 0)) fail('The items given back cost more than the cash due. Reload and try again.', 'DOOR_RETURN_AMOUNT', 409);
    shipment.doorReturn = chosen.length ? { lines: chosen, amountMinor, currency: order.totals.currency, recordedAt: new Date(), recordedByUserId: access.actor._id } : null;
    shipment.timeline.push({ type: chosen.length ? 'door_return.recorded' : 'door_return.cleared', message: chosen.length ? `Buyer gave back ${returnedUnits} item(s) at the door.` : 'Nothing was given back at the door.', actorUserId: access.actor._id });
    await shipment.save({ session });
    await writeAudit(request, chosen.length ? 'delivery.door_return_recorded' : 'delivery.door_return_cleared', { actor: access.actor, targetType: 'shipment', targetPublicId: shipment.publicId, country: shipment.country, metadata: { amountMinor, units: returnedUnits }, session });
    return { publicId: shipment.publicId, amountMinor, units: returnedUnits };
  });
}

/**
 * A warehouse operator who did not deliver the parcel confirms the items given
 * back reached the warehouse.
 */
export async function receiveDoorReturn(request) {
  const reason = String(request.body?.reason || '').trim();
  if (reason.length < 8 || reason.length > 500) fail('Describe what you received, in at least a few words.', 'REASON_REQUIRED');
  return transaction(async session => {
    const access = await assertWarehouseAccess(request, { mutation: true, session });
    const shipment = await Shipment.findOne({ publicId: recordId(request.params.publicId), country: mongoose.trusted({ $in: access.countries.map(row => row.code) }) }).session(session);
    if (!shipment) fail('Shipment not found.', 'SHIPMENT_NOT_FOUND', 404);
    deliveryVersion(request.body.version, shipment);
    await shipmentSource(shipment, { session, warehouseAccess: access, write: true });
    if (shipment.status !== 'delivered' || !shipment.doorReturn?.lines?.length) fail('There is nothing given back at the door to receive for this delivery.', 'DOOR_RETURN_NOT_READY', 409);
    if (shipment.doorReturn.receivedAt) fail('These items were already received.', 'DOOR_RETURN_RECEIVED', 409);
    if ([shipment.deliveryUserId, shipment.doorReturn.recordedByUserId].some(value => String(value || '') === String(access.actor._id))) fail('A different warehouse operator must receive the items the rider brings back.', 'FOUR_EYES_REQUIRED', 403);
    shipment.doorReturn.receivedAt = new Date();
    shipment.doorReturn.receivedByUserId = access.actor._id;
    shipment.doorReturn.receiveNote = reason;
    shipment.timeline.push({ type: 'door_return.received', message: 'The warehouse received the items given back at the door.', actorUserId: access.actor._id });
    await shipment.save({ session });
    await SellerOrder.updateMany({ orderId: shipment.orderId, storePublicId: mongoose.trusted({ $in: [...new Set(shipment.doorReturn.lines.map(line => line.storePublicId))] }) },
      { $push: { timeline: { type: 'door_return.received', message: 'Items the buyer gave back at the door are back at the warehouse. You are not paid for them.' } } }, { session });
    await writeAudit(request, 'warehouse.door_return_received', { actor: access.actor, targetType: 'shipment', targetPublicId: shipment.publicId, country: shipment.country, metadata: { amountMinor: shipment.doorReturn.amountMinor }, session });
    return { publicId: shipment.publicId };
  });
}

/**
 * Door returns Finance can refund now: the goods are back, the order is paid
 * (cash orders once reconciled), and no refund was made for them yet.
 */
export async function readyDoorRefunds(countries, { limit = 25 } = {}) {
  const shipments = await Shipment.find({ country: mongoose.trusted({ $in: countries }), status: 'delivered', 'doorReturn.receivedAt': mongoose.trusted({ $ne: null }), 'doorReturn.amountMinor': mongoose.trusted({ $gt: 0 }) })
    .select('publicId orderId orderPublicId country cod.required doorReturn').sort({ 'doorReturn.receivedAt': 1 }).limit(200).lean();
  if (!shipments.length) return [];
  const [refunds, orders] = await Promise.all([
    Refund.find({ idempotencyKey: mongoose.trusted({ $in: shipments.map(doorRefundKey) }) }).select('idempotencyKey').lean(),
    Order.find({ _id: mongoose.trusted({ $in: shipments.map(row => row.orderId) }), paymentState: mongoose.trusted({ $in: ['paid', 'partially_refunded'] }) }).select('_id publicId').lean(),
  ]);
  const done = new Set(refunds.map(row => row.idempotencyKey));
  const paidOrders = new Set(orders.map(row => String(row._id)));
  const intents = await PaymentIntent.find({ orderId: mongoose.trusted({ $in: orders.map(row => row._id) }), status: mongoose.trusted({ $in: ['succeeded', 'partially_refunded'] }) }).select('orderId __v paidAt').sort({ paidAt: -1 }).lean();
  const versionByOrder = new Map();
  for (const intent of intents) if (!versionByOrder.has(String(intent.orderId))) versionByOrder.set(String(intent.orderId), Number(intent.__v || 0));
  return shipments.filter(row => !done.has(doorRefundKey(row)) && paidOrders.has(String(row.orderId)) && versionByOrder.has(String(row.orderId))).slice(0, limit).map(row => ({
    shipmentPublicId: row.publicId, orderPublicId: row.orderPublicId, country: row.country, cash: Boolean(row.cod?.required),
    amountMinor: row.doorReturn.amountMinor, currency: row.doorReturn.currency, receivedAt: row.doorReturn.receivedAt,
    idempotencyKey: doorRefundKey(row), paymentVersion: versionByOrder.get(String(row.orderId)),
    lines: row.doorReturn.lines.map(line => ({ linePublicId: line.linePublicId, title: line.title, quantity: line.quantity, grossMinor: line.grossMinor })),
  }));
}
