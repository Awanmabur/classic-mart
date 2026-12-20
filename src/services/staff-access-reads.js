import mongoose from 'mongoose';
import { CountrySetting, PlatformGrant, User } from '../models/index.js';
import { overlappedRead } from '../core/overlapped-read.js';

/**
 * The identity, current device and active platform grant reads that every staff
 * workspace check performs. Each is still read from MongoDB for this check and
 * validated in the original order by the caller; outside a transaction they
 * are issued together instead of one round trip after another.
 *
 * The grant read starts early only when the signed-in identity is already
 * platform managed, and the market read starts early for the country scope the
 * signed-in identity already carries. Each early result is used only when the
 * fresh identity asks for exactly that read; anything that changed is read again
 * before a decision is made.
 */
export function staffAccessReads(request, { session = null, select = '+operationalCountries', readDevice = null, now = new Date() } = {}) {
  const userId = request.user._id;
  const actorQuery = () => User.findById(userId).select(select).session(session);
  const grantsQuery = id => PlatformGrant.find({ userId: id, status: 'active', startsAt: mongoose.trusted({ $lte: now }), expiresAt: mongoose.trusted({ $gt: now }) })
    .sort({ createdAt: -1 }).limit(2).session(session).lean();
  const deviceQuery = id => readDevice ? readDevice(id) : null;
  const countriesQuery = scopes => CountrySetting.find({ active: true, ...(scopes.includes('*') ? {} : { code: mongoose.trusted({ $in: scopes }) }) })
    .select('code name currency timeZone locale active __v').sort({ name: 1, code: 1 }).session(session).lean();
  if (session) return { actor: () => actorQuery(), device: deviceQuery, grants: grantsQuery, countries: countriesQuery };
  const hintedScopes = scopeHint(request.user);
  const early = {
    device: readDevice ? overlappedRead(() => readDevice(userId)) : null,
    grants: request.user.platformAccessManagedAt ? overlappedRead(() => grantsQuery(userId)) : null,
    countries: hintedScopes ? overlappedRead(() => countriesQuery(hintedScopes)) : null,
  };
  const same = id => String(id) === String(userId);
  return {
    actor: () => actorQuery(),
    device: id => early.device && same(id) ? early.device() : deviceQuery(id),
    grants: id => early.grants && same(id) ? early.grants() : grantsQuery(id),
    countries: scopes => early.countries && scopeKey(scopes) === scopeKey(hintedScopes) ? early.countries() : countriesQuery(scopes),
  };
}

const scopeKey = scopes => JSON.stringify([...new Set(scopes)].sort());

// The same scope rule the workspace checks apply, taken from the identity that
// loadUser already hydrated with its active grant for this request.
function scopeHint(user) {
  const values = user.role === 'super_admin' ? ['*']
    : [...new Set((user.operationalCountries?.length ? user.operationalCountries : [user.country]).map(value => String(value || '').toUpperCase()))];
  return values.length && values.every(value => value === '*' || /^[A-Z]{2}$/.test(value)) ? values : null;
}
