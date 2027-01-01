import { Device, User } from '../models/index.js';
import { hashToken, randomToken } from '../core/crypto.js';
import { AppError } from '../core/errors.js';
import { hasPermission } from '../core/roles.js';
import { env } from '../config/env.js';
import { mfaRequiredForUser } from '../services/mfa.js';
import { smsMfaAllowed } from '../services/mfa-policy.js';
import { hasCurrentStrongSessionMfa } from '../services/mfa-assurance.js';
import { hydratePlatformAuthorization, readActivePlatformGrants } from '../services/platform-grants.js';
import { overlappedRead } from '../core/overlapped-read.js';
import { hydrateBusinessAuthorization } from '../services/business-authorization.js';
import { hydrateSellerAuthorization } from '../services/seller-authorization.js';
import { requiresPrivilegedMfaForRequest } from './privileged-mfa-paths.js';

export const SESSION_ABSOLUTE_MS = Object.freeze({ standard: 30 * 24 * 60 * 60_000, privileged: 12 * 60 * 60_000 });
export const absoluteSessionLifetime = actor => (mfaRequiredForUser(actor, true) ? SESSION_ABSOLUTE_MS.privileged : SESSION_ABSOLUTE_MS.standard);

// Replace a revoked or expired sign-in with an empty session. The page being
// opened may be a form, so it needs a token that belongs to the new session.
async function endSession(request, response) {
  const flash = request.session.flash;
  await new Promise((resolve, reject) => {
    request.session.regenerate(error => (error ? reject(error) : resolve()));
  });
  if (flash) request.session.flash = flash;
  if (response.locals.csrfToken) {
    request.session.csrfToken = randomToken();
    response.locals.csrfToken = request.session.csrfToken;
  }
  response.locals.user = null;
}

export async function loadUser(request, response, next) {
  try {
    if (!request.session?.userId) {
      response.locals.user = null;
      return next();
    }

    const sessionHash = hashToken(request.sessionID);
    // Staff sessions remember that their platform access is grant-managed, so
    // the grant read can run with the account read instead of after it. The
    // account record still decides whether those grants are used.
    const now = new Date();
    const grantsRead = request.session.platformAccessManaged
      ? overlappedRead(() => readActivePlatformGrants(request.session.userId, now)) : null;
    const [actor, device] = await Promise.all([
      User.findById(request.session.userId).select('+operationalCountries'),
      Device.findOne({ userId: request.session.userId, sessionHash, revokedAt: null }),
    ]);
    if (actor) await hydratePlatformAuthorization(actor, now, grantsRead);
    if (
      !actor ||
      actor.status !== 'active' ||
      request.session.tokenVersion !== actor.security.tokenVersion
    ) {
      await endSession(request, response);
      return next();
    }

    if (!device) {
      await endSession(request, response);
      return next();
    }

    // Absolute session lifetime (SEC-110): rolling activity cannot keep a
    // session alive past its limit. Sessions created before this rule start
    // their clock now instead of ending at once.
    if (!Number.isFinite(request.session.authenticatedAt)) request.session.authenticatedAt = Date.now();
    if (Date.now() - request.session.authenticatedAt > absoluteSessionLifetime(actor)) {
      device.revokedAt = new Date();
      device.revokedReason = 'session_expired';
      await device.save();
      await endSession(request, response);
      return next();
    }

    if (
      !request.session.deviceTouchedAt ||
      Date.now() - request.session.deviceTouchedAt > 5 * 60_000
    ) {
      device.lastSeenAt = new Date();
      await device.save();
      request.session.deviceTouchedAt = Date.now();
    }

    const managed = Boolean(actor.platformAccessManagedAt);
    if (managed !== Boolean(request.session.platformAccessManaged)) request.session.platformAccessManaged = managed || undefined;

    request.authActor = actor;
    const user = actor;
    request.user = user;
    request.device = device;
    // Both read the already resolved identity and attach independent navigation
    // properties. Operational handlers still reload/fence current authority.
    await Promise.all([
      hydrateBusinessAuthorization(request),
      hydrateSellerAuthorization(request),
    ]);
    response.locals.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

function wantsJson(request) {
  return request.path.startsWith('/api/') || request.accepts(['html', 'json']) === 'json';
}

export function requireAuth(request, response, next) {
  if (request.user) return next();
  if (wantsJson(request)) {
    return next(new AppError('Authentication required.', 401, 'UNAUTHENTICATED'));
  }
  const nextPath = encodeURIComponent(request.originalUrl);
  return response.redirect(`/login?next=${nextPath}`);
}

export function requireVerified(request, response, next) {
  if (env.auth.simpleLogin) return next();
  if (!request.user?.emailVerifiedAt) {
    if (wantsJson(request)) return next(new AppError('Verify your email to continue.', 403, 'EMAIL_UNVERIFIED'));
    return response.redirect('/verify-email');
  }
  return next();
}

export function requireOnboarding(request, response, next) {
  if (env.auth.simpleLogin) return next();
  if (request.user?.onboardingCompletedAt) return next();
  if (wantsJson(request)) {
    return next(
      new AppError('Complete onboarding to continue.', 403, 'ONBOARDING_REQUIRED'),
    );
  }
  return response.redirect('/onboarding');
}

export function requirePermission(permission) {
  return function permissionMiddleware(request, _response, next) {
    if (hasPermission(request.user, permission)) return next();
    return next(new AppError('You do not have permission to do that.', 403, 'FORBIDDEN'));
  };
}


export async function enforcePrivilegedMfaEnrollment(request, response, next) {
  try {
  if (env.auth.simpleLogin) return next();
  const actor = request.authActor || request.user;
  if (!actor || !env.security.privilegedMfaRequired || !mfaRequiredForUser(actor, true)) return next();

  // MFA is a step-up boundary for privileged operational surfaces, not a global
  // browsing lock. Privileged users may still use the marketplace and their
  // customer/account pages before enrollment, while protected operations fail
  // closed until MFA is configured.
  const gateRequest = { path: request.path, query: request.query, user: actor };
  if (!requiresPrivilegedMfaForRequest(gateRequest)) return next();
  // Read the current factors only for a request that needs them.
  const enrolled = smsMfaAllowed(actor) ? actor.security?.mfaEnabled : await hasCurrentStrongSessionMfa(request, actor);
  if (enrolled) return next();

  if (request.path.startsWith('/api/') || request.accepts(['html','json']) === 'json') {
    return next(new AppError('Multi-factor authentication enrollment is required for this privileged operation.', 403, 'MFA_ENROLLMENT_REQUIRED'));
  }
  const nextPath = encodeURIComponent(request.originalUrl || request.url || '/');
  return response.redirect(`/account/security?next=${nextPath}`);
  } catch (error) { return next(error); }
}
