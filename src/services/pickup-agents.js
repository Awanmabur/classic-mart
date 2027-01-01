import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../config/env.js';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { decryptSensitive, encryptSensitive } from '../core/sensitive.js';
import { Notification, Order, PickupPoint, Shipment } from '../models/index.js';
import { writeAudit } from './audit.js';
import { countryAdminAccess } from './country-admin-workspace-access.js';
import { ensureLedgerAccount, postLedgerTransaction } from './money.js';

// Neighbourhood pickup agents. A shop near the buyer (a kiosk, a phone shop,
// a mobile money agent) holds parcels for buyers who live nearby:
//   1. The shop owner applies from "Become a pickup agent".
//   2. The market's administrator approves the shop and sets its fee.
//   3. Buyers choose the shop at checkout under pickup.
//   4. The rider hands the parcel to the shop with the shop's handover code.
//   5. The buyer gets a collection code and shows it at the shop.
//   6. The shop enters the code, hands the parcel over and earns its fee.
// Cash on delivery is not offered for agent pickup: shops hold parcels, not
// cash.

const OPEN_SHIPMENT = ['ready', 'offered', 'assigned', 'picked_up', 'in_transit', 'rescheduled'];
const codeHash = value => crypto.createHmac('sha256', env.security.integrityKey).update(`pickup-collection:${value}`).digest('hex');
function codeMatches(value, hash) {
  const a = Buffer.from(codeHash(String(value || ''))), b = Buffer.from(String(hash || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const applicationInput = z.object({
  name: z.string().trim().min(2).max(140),
  shopType: z.string().trim().max(80).default(''),
  city: z.string().trim().min(2).max(120),
  address: z.string().trim().min(5).max(300),
  phone: z.string().trim().min(7).max(32),
  openingHours: z.string().trim().min(3).max(300),
});

export async function applyAsPickupAgent(request, body) {
  const input = applicationInput.parse(body);
  if (await PickupPoint.exists({ kind: 'agent', 'agent.userId': request.user._id })) throw new AppError('You have already applied. We will let you know when your shop is checked.', 409, 'PICKUP_AGENT_EXISTS');
  const point = await PickupPoint.create({ publicId: publicId('pup'), country: request.country.code, name: input.name, city: input.city, address: input.address, phone: input.phone,
    openingHours: input.openingHours, active: false, kind: 'agent', agent: { userId: request.user._id, shopType: input.shopType, status: 'pending', appliedAt: new Date() } }).catch(error => {
    if (error?.code === 11000) throw new AppError('You have already applied. We will let you know when your shop is checked.', 409, 'PICKUP_AGENT_EXISTS');
    throw error;
  });
  await writeAudit(request, 'pickup_agent.applied', { actor: request.user, targetType: 'pickup_point', targetPublicId: point.publicId, country: point.country });
  return point;
}

const decisionInput = z.object({
  decision: z.enum(['approve', 'reject', 'suspend']),
  fee: z.string().trim().max(20).default('0'),
  note: z.string().trim().max(500).default(''),
  version: z.coerce.number().int().min(0),
});

function feeMinorFrom(amount, currency) {
  let digits = 2;
  try { digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; } catch { /* two decimals */ }
  const value = Number(String(amount ?? '').replace(/[\s,]/g, ''));
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 10 ** digits) : NaN;
}

// The market's administrator approves, rejects or suspends a shop.
export async function decidePickupAgent(request, pointPublicId, body) {
  const input = decisionInput.parse(body);
  const session = await mongoose.startSession();
  try {
    let saved;
    await session.withTransaction(async () => {
      const point = await PickupPoint.findOne({ publicId: String(pointPublicId || '').slice(0, 100), kind: 'agent' }).session(session);
      if (!point) throw new AppError('Pickup agent not found.', 404, 'PICKUP_AGENT_NOT_FOUND');
      const access = await countryAdminAccess(request, { session, write: true, workspace: false, country: point.country });
      if (Number(point.__v || 0) !== input.version) throw new AppError('This application changed. Reload and try again.', 409, 'PICKUP_AGENT_VERSION_CONFLICT');
      if (String(point.agent.userId) === String(access.actor._id)) throw new AppError('Another administrator must decide on your own shop.', 403, 'PICKUP_AGENT_SELF_DECISION');
      const currency = access.market?.currency || '';
      if (input.decision === 'approve') {
        const feeMinor = feeMinorFrom(input.fee, currency);
        if (!Number.isSafeInteger(feeMinor) || feeMinor > 1e12) throw new AppError('Enter the fee per parcel as a number.', 422, 'PICKUP_AGENT_FEE_INVALID');
        point.agent.status = 'approved'; point.agent.feeMinor = feeMinor; point.agent.currency = currency; point.active = true;
      } else if (input.decision === 'reject') {
        if (point.agent.status !== 'pending') throw new AppError('Only a new application can be turned down.', 409, 'PICKUP_AGENT_NOT_PENDING');
        point.agent.status = 'rejected'; point.active = false;
      } else {
        if (point.agent.status !== 'approved') throw new AppError('Only an approved shop can be suspended.', 409, 'PICKUP_AGENT_NOT_APPROVED');
        if (input.note.length < 8) throw new AppError('Say why the shop is suspended.', 422, 'PICKUP_AGENT_REASON_REQUIRED');
        point.agent.status = 'suspended'; point.active = false;
      }
      point.agent.decidedAt = new Date(); point.agent.decidedByUserId = access.actor._id; point.agent.decisionNote = input.note;
      await point.save({ session });
      await writeAudit(request, 'pickup_agent.' + input.decision, { actor: access.actor, targetType: 'pickup_point', targetPublicId: point.publicId, country: point.country,
        metadata: { feeMinor: point.agent.feeMinor, note: input.note }, session });
      await Notification.create([{ publicId: publicId('ntf'), userId: point.agent.userId, country: point.country, type: 'pickup_agent',
        title: input.decision === 'approve' ? 'Your shop is now a Classic Mart pickup point' : input.decision === 'reject' ? 'Your pickup agent application' : 'Your pickup point is paused',
        body: input.decision === 'approve' ? 'Buyers near you can now choose your shop at checkout. Open your pickup agent page to see parcels on their way.' : input.note || 'Open your pickup agent page for details.',
        href: '/pickup-agent' }], { session });
      saved = point.toObject();
    });
    return saved;
  } finally { await session.endSession(); }
}

// Pickup points shown at checkout carry whether they are a neighbourhood shop.
export function isAgentPoint(point) {
  return point?.kind === 'agent' && point.agent?.status === 'approved' && point.active !== false;
}

// Called when the rider hands a parcel to the shop: the order gets a
// collection code and the buyer is told where to collect it.
export async function markReadyAtAgent(shipment, session) {
  if (shipment.kind !== 'outbound' || shipment.mode !== 'pickup') return null;
  const order = await Order.findOne({ _id: shipment.orderId, country: shipment.country }).select('+pickupCollection.codeHash').session(session);
  if (!order?.pickupPointPublicId || order.pickupCollection?.readyAt) return null;
  const point = await PickupPoint.findOne({ publicId: order.pickupPointPublicId, country: order.country, kind: 'agent' }).session(session).lean();
  if (!point) return null;
  const code = String(crypto.randomInt(100000, 1000000));
  order.pickupCollection = { codeHash: codeHash(code), codeEncrypted: encryptSensitive(code), readyAt: new Date(), attempts: 0 };
  order.timeline.push({ type: 'fulfilment.ready_for_collection', message: `Ready to collect at ${point.name}.` });
  await order.save({ session });
  if (order.userId) {
    await Notification.create([{ publicId: publicId('ntf'), userId: order.userId, country: order.country, type: 'order_ready_for_collection', importance: 'high',
      title: 'Your order is ready to collect', body: `Collect it at ${point.name}, ${point.address}. ${point.openingHours ? 'Open ' + point.openingHours + '. ' : ''}Open your order to see your collection code.`,
      href: `/track-order?order=${encodeURIComponent(order.publicId)}` }], { session });
  }
  return order;
}

// What the buyer sees on order tracking for agent pickup.
export async function collectionForTracking(orderPublicId, { canMutate }) {
  const order = await Order.findOne({ publicId: orderPublicId }).select('pickupPointPublicId country +pickupCollection.codeEncrypted pickupCollection.readyAt pickupCollection.collectedAt').lean();
  if (!order?.pickupPointPublicId) return null;
  const point = await PickupPoint.findOne({ publicId: order.pickupPointPublicId, country: order.country, kind: 'agent' }).select('name address city phone openingHours').lean();
  if (!point) return null;
  const view = { agent: { name: point.name, address: point.address, city: point.city, phone: point.phone, openingHours: point.openingHours },
    readyAt: order.pickupCollection?.readyAt || null, collectedAt: order.pickupCollection?.collectedAt || null, code: null };
  if (canMutate && view.readyAt && !view.collectedAt && order.pickupCollection?.codeEncrypted) { try { view.code = decryptSensitive(order.pickupCollection.codeEncrypted); } catch { /* shown as unavailable */ } }
  return view;
}

async function ownPoint(request, session = null) {
  const point = await PickupPoint.findOne({ kind: 'agent', 'agent.userId': request.user._id }).session(session);
  return point;
}

function firstName(value) { return String(value || '').trim().split(/\s+/)[0] || 'Buyer'; }

// The shop's own page: parcels on their way (with the handover code to give
// the rider), parcels waiting for buyers, and what the shop has earned.
export async function pickupAgentPage(request) {
  const point = await ownPoint(request);
  if (!point) return { point: null };
  const view = { point: { publicId: point.publicId, name: point.name, city: point.city, address: point.address, phone: point.phone, openingHours: point.openingHours,
    status: point.agent.status, feeMinor: point.agent.feeMinor, currency: point.agent.currency, decisionNote: point.agent.decisionNote }, incoming: [], waiting: [], collected: [], earnedMinor: 0 };
  if (point.agent.status !== 'approved' && point.agent.status !== 'suspended') return view;
  const orders = await Order.find({ pickupPointPublicId: point.publicId, country: point.country, deliveryMethod: 'pickup' }).select('publicId contact.fullName items.quantity pickupCollection.readyAt pickupCollection.collectedAt createdAt').sort({ createdAt: -1 }).limit(200).lean();
  const byId = new Map(orders.map(order => [order.publicId, order]));
  const shipments = await Shipment.find({ orderPublicId: { $in: [...byId.keys()] }, kind: 'outbound', status: { $in: OPEN_SHIPMENT } }).select('publicId orderPublicId status +deliveryCodeEncrypted').lean();
  for (const shipment of shipments) {
    let code = '';
    if (['assigned', 'picked_up', 'in_transit', 'rescheduled'].includes(shipment.status)) { try { code = decryptSensitive(shipment.deliveryCodeEncrypted); } catch { code = ''; } }
    const order = byId.get(shipment.orderPublicId);
    view.incoming.push({ orderPublicId: shipment.orderPublicId, status: shipment.status, handoverCode: code, items: (order?.items || []).reduce((sum, item) => sum + item.quantity, 0) });
  }
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  for (const order of orders) {
    const entry = { orderPublicId: order.publicId, buyer: firstName(order.contact?.fullName), items: (order.items || []).reduce((sum, item) => sum + item.quantity, 0), readyAt: order.pickupCollection?.readyAt || null, collectedAt: order.pickupCollection?.collectedAt || null };
    if (entry.readyAt && !entry.collectedAt) view.waiting.push(entry);
    else if (entry.collectedAt) { view.collected.push(entry); if (entry.collectedAt >= monthStart) view.earnedMinor += Number(point.agent.feeMinor || 0); }
  }
  view.collected = view.collected.slice(0, 20);
  return view;
}

// The buyer shows their code; the shop enters it and hands the parcel over.
export async function collectAtAgent(request, orderPublicId, code) {
  const value = String(code || '').trim();
  if (!/^\d{6}$/.test(value)) throw new AppError('Enter the six-digit collection code from the buyer.', 422, 'PICKUP_CODE_FORMAT');
  const session = await mongoose.startSession();
  let rejection = null, result = null;
  try {
    await session.withTransaction(async () => {
      rejection = null; result = null;
      const point = await ownPoint(request, session);
      if (!point || point.agent.status !== 'approved') throw new AppError('Only an approved pickup agent can hand over parcels.', 403, 'PICKUP_AGENT_NOT_APPROVED');
      const order = await Order.findOne({ publicId: String(orderPublicId || '').slice(0, 100), pickupPointPublicId: point.publicId, country: point.country }).select('+pickupCollection.codeHash').session(session);
      if (!order?.pickupCollection?.readyAt) throw new AppError('This parcel is not waiting at your shop.', 404, 'PICKUP_PARCEL_NOT_FOUND');
      if (order.pickupCollection.collectedAt) throw new AppError('This parcel was already collected.', 409, 'PICKUP_ALREADY_COLLECTED');
      if (order.pickupCollection.lockedUntil && order.pickupCollection.lockedUntil > new Date()) throw new AppError('Too many wrong codes. Try again in 15 minutes.', 429, 'PICKUP_CODE_LOCKED');
      if (!codeMatches(value, order.pickupCollection.codeHash)) {
        order.pickupCollection.attempts = Number(order.pickupCollection.attempts || 0) + 1;
        if (order.pickupCollection.attempts >= 5) { order.pickupCollection.lockedUntil = new Date(Date.now() + 15 * 60_000); order.pickupCollection.attempts = 0; }
        await order.save({ session });
        rejection = new AppError('That collection code is not right. Ask the buyer to check their order page.', 422, 'PICKUP_CODE_INVALID');
        return;
      }
      order.pickupCollection.collectedAt = new Date(); order.pickupCollection.collectedByUserId = request.user._id; order.pickupCollection.attempts = 0; order.pickupCollection.lockedUntil = undefined;
      order.timeline.push({ type: 'fulfilment.collected', message: `Collected by the buyer at ${point.name}.` });
      await order.save({ session });
      const feeMinor = Number(point.agent.feeMinor || 0), currency = point.agent.currency || order.totals.currency;
      if (feeMinor > 0) {
        const expense = await ensureLedgerAccount({ code: 'pickup_agent_expense', type: 'expense', ownerType: 'platform', ownerPublicId: 'classic-mart', country: point.country, currency }, session);
        const payable = await ensureLedgerAccount({ code: 'pickup_agent_payable', type: 'liability', ownerType: 'delivery', ownerPublicId: String(point.agent.userId), country: point.country, currency }, session);
        await postLedgerTransaction({ idempotencyKey: `pickup-agent-fee:${order.publicId}`, referenceType: 'pickup_agent_fee', referencePublicId: order.publicId, currency, country: point.country,
          description: `Pickup agent fee for ${order.publicId} at ${point.publicId}`, entries: [
            { account: expense, debitMinor: feeMinor, creditMinor: 0, memo: 'Neighbourhood pickup agent fee' },
            { account: payable, debitMinor: 0, creditMinor: feeMinor, memo: 'Pickup agent earning' }] }, session);
      }
      await writeAudit(request, 'pickup_agent.parcel_collected', { actor: request.user, targetType: 'order', targetPublicId: order.publicId, country: order.country, metadata: { pickupPointPublicId: point.publicId, feeMinor }, session });
      result = { orderPublicId: order.publicId, collectedAt: order.pickupCollection.collectedAt, feeMinor };
    });
    if (rejection) throw rejection;
    return result;
  } finally { await session.endSession(); }
}

// Applications and shops for the market's administrator.
export async function pickupAgentsForAdmin(countries) {
  const rows = await PickupPoint.find({ kind: 'agent', country: { $in: countries } }).sort({ 'agent.status': 1, createdAt: -1 }).limit(200).lean();
  return rows.map(row => ({ publicId: row.publicId, version: Number(row.__v || 0), country: row.country, name: row.name, shopType: row.agent?.shopType || '', city: row.city, address: row.address, phone: row.phone,
    openingHours: row.openingHours, status: row.agent?.status || 'pending', feeMinor: Number(row.agent?.feeMinor || 0), currency: row.agent?.currency || '', appliedAt: row.agent?.appliedAt || row.createdAt, decisionNote: row.agent?.decisionNote || '' }));
}
