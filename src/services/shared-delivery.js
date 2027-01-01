import { Order } from '../models/index.js';

// Share delivery with neighbours. A delivery area can run shared trips on
// chosen weekdays at a lower fee: one rider trip carries every shared order
// in the area that day, so each buyer pays less. The lower fee is fixed when
// the order is placed. Nobody pays more later, and nobody has to be refunded
// when more neighbours join, because the saving comes from the shared trip
// itself and not from dividing one fee after the fact.

const DAY_MS = 86_400_000;
// Orders that are really going out: paid, or confirmed for cash on delivery.
export const SHARED_RUN_ORDER_STATES = ['confirmed', 'paid', 'partially_refunded'];
// A count of one would point at a single household, so the count of
// neighbours on a trip is shown from two upwards.
export const NEIGHBOURS_SHOWN_FROM = 2;

function localDay(date, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function localHour(now, timeZone) {
  try {
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || 'UTC', hour: '2-digit', hourCycle: 'h23' }).format(now);
    return Number(hour) % 24;
  } catch {
    return now.getUTCHours();
  }
}

function addDays(day, days) {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function weekday(day) {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

export function sharedDeliverySettings(zone) {
  const shared = zone?.sharedDelivery;
  if (!shared?.enabled) return null;
  const weekdays = [...new Set((shared.weekdays || []).map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))].sort();
  const feeMinor = Number(shared.feeMinor);
  if (!weekdays.length || !Number.isSafeInteger(feeMinor) || feeMinor < 0) return null;
  const cutoffHour = Number.isInteger(Number(shared.cutoffHour)) ? Math.min(23, Math.max(0, Number(shared.cutoffHour))) : 18;
  return { feeMinor, weekdays, cutoffHour };
}

// The next shared trip (YYYY-MM-DD in the country's time zone). Orders placed
// before the cut-off hour can join tomorrow's trip; later ones the next.
export function nextSharedRun(zone, timeZone, now = new Date()) {
  const settings = sharedDeliverySettings(zone);
  if (!settings) return '';
  const today = localDay(now, timeZone);
  const first = localHour(now, timeZone) >= settings.cutoffHour ? 2 : 1;
  for (let offset = first; offset <= first + 7; offset += 1) {
    const day = addDays(today, offset);
    if (settings.weekdays.includes(weekday(day))) return day;
  }
  return '';
}

// The last minute of `day` in the country's time zone, as a Date.
export function endOfLocalDay(day, timeZone) {
  const guess = Date.parse(`${day}T23:59:00Z`);
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(guess)).map(part => [part.type, part.value]));
    const shownAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
    return new Date(guess - (shownAsUtc - guess));
  } catch {
    return new Date(guess);
  }
}

// What sharing saves for one order, or null when this area has no shared
// trips or the usual fee is already as low (for example free delivery).
export function sharedDeliveryQuote({ zone, timeZone, standardFeeMinor, now = new Date() }) {
  const settings = sharedDeliverySettings(zone);
  if (!settings || !(Number(standardFeeMinor) > settings.feeMinor)) return null;
  const runDate = nextSharedRun(zone, timeZone, now);
  if (!runDate) return null;
  const hours = Math.ceil((endOfLocalDay(runDate, timeZone).getTime() - now.getTime()) / 3_600_000);
  return { runDate, feeMinor: settings.feeMinor, standardFeeMinor: Number(standardFeeMinor), slaHours: Math.max(1, Math.min(720, hours)) };
}

// How many orders from this area are already on that trip.
export async function sharedRunNeighbours({ country, zonePublicId, runDate }) {
  if (!zonePublicId || !runDate) return 0;
  return Order.countDocuments({ country, shippingZonePublicId: zonePublicId, 'sharedDelivery.runDate': runDate, status: { $in: SHARED_RUN_ORDER_STATES } });
}

export function shownNeighbours(count) {
  return count >= NEIGHBOURS_SHOWN_FROM ? count : 0;
}

function fractionDigits(currency) {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; } catch { return 2; }
}

// A price typed in the market's money (for example 2,500 or 12.50) in minor units.
export function minorFromMajor(amount, currency) {
  const value = Number(String(amount ?? '').replace(/[\s,]/g, ''));
  if (!Number.isFinite(value) || value < 0) return NaN;
  return Math.round(value * 10 ** fractionDigits(currency));
}

export function majorFromMinor(minor, currency) {
  return Number(minor || 0) / 10 ** fractionDigits(currency);
}
