import { CountrySetting, CustomerAddress, PickupPoint, ShippingZone } from '../models/index.js';
import { sharedDeliveryQuote, sharedRunNeighbours, shownNeighbours } from './shared-delivery.js';

// Arrival date and delivery cost before checkout. The same zones, fees, free
// delivery threshold and delivery promises that checkout charges are used
// here, so the product page and the final total never disagree. Dates are
// counted in the country's own time zone.

const CITY_LIMIT = 300;

function fractionDigits(currency) {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; } catch { return 2; }
}

function major(minor, currency) {
  return Number(minor || 0) / 10 ** fractionDigits(currency);
}

// The calendar day (YYYY-MM-DD) of `date` in the country's time zone.
export function localDay(date, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

// The day a delivery promised within `hours` arrives, counted from now.
export function arrivalDay(hours, timeZone, now = new Date()) {
  return localDay(new Date(now.getTime() + Math.max(1, Number(hours) || 1) * 3_600_000), timeZone);
}

function sameCity(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

async function defaultCity(user, country) {
  if (!user?._id) return '';
  const address = await CustomerAddress.findOne({ userId: user._id, country, archivedAt: null })
    .sort({ isDefault: -1, updatedAt: -1 }).select('city').lean();
  return address?.city || '';
}

export async function deliveryEstimate(request, rawCity = '', { now = new Date() } = {}) {
  const country = request.country.code;
  const setting = await CountrySetting.findOne({ code: country, active: true })
    .select('code currency locale timeZone delivery freeStandardShippingThresholdMinor').lean();
  if (!setting) return { country, city: '', cities: [], available: false, known: false, standard: null, express: null };
  const currency = setting.currency;
  const zones = await ShippingZone.find({ country, active: true, currency }).select('publicId cities standardFeeMinor expressFeeMinor standardSlaHours expressSlaHours sharedDelivery').lean();
  const cities = [...new Set(zones.flatMap(zone => zone.cities || []).map(city => String(city).trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b)).slice(0, CITY_LIMIT);
  const typed = String(rawCity || '').trim().slice(0, 120);
  // Signed-in shoppers see their own saved town until they pick another.
  const city = typed || await defaultCity(request.user, country);
  const fees = zones.map(zone => Number(zone.standardFeeMinor || 0));
  const cheapest = fees.length ? Math.min(...fees) : null;
  const delivery = setting.delivery || {};
  const result = {
    country,
    currency,
    locale: setting.locale || 'en',
    city,
    cities,
    available: zones.length > 0,
    today: localDay(now, setting.timeZone),
    freeStandardThreshold: major(setting.freeStandardShippingThresholdMinor || 0, currency),
    cheapestStandardFee: delivery.standardEnabled === false || cheapest === null ? null : major(cheapest, currency),
    known: false,
    standard: null,
    express: null,
    shared: null,
    pickupPoints: 0,
  };
  if (!city) return result;
  const zone = zones.find(row => (row.cities || []).some(name => sameCity(name, city)));
  const pickupEnabled = delivery.pickupEnabled !== false;
  result.pickupPoints = pickupEnabled ? await PickupPoint.countDocuments({ country, active: true, city: new RegExp(`^${city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }) : 0;
  if (!zone) return result;
  result.known = true;
  result.city = (zone.cities || []).find(name => sameCity(name, city)) || city;
  if (delivery.standardEnabled !== false) {
    result.standard = { fee: major(zone.standardFeeMinor, currency), slaHours: Number(zone.standardSlaHours || 0), by: arrivalDay(zone.standardSlaHours, setting.timeZone, now) };
    // The area's shared trip with neighbours, at its lower fee.
    const shared = sharedDeliveryQuote({ zone, timeZone: setting.timeZone, standardFeeMinor: Number(zone.standardFeeMinor || 0), now });
    if (shared) {
      const neighbours = await sharedRunNeighbours({ country, zonePublicId: zone.publicId, runDate: shared.runDate });
      result.shared = { fee: major(shared.feeMinor, currency), by: shared.runDate, neighbours: shownNeighbours(neighbours) };
    }
  }
  if (delivery.expressEnabled !== false && Number(zone.expressSlaHours) > 0) {
    result.express = { fee: major(zone.expressFeeMinor, currency), slaHours: Number(zone.expressSlaHours || 0), by: arrivalDay(zone.expressSlaHours, setting.timeZone, now) };
  }
  return result;
}
