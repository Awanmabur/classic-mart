import { getPhoneCountries } from '../services/phone-countries.js';
import { Router } from 'express';
import { accountWorkspaceView } from '../dashboard/account-workspace-view.js';
import { hasSellerSignupIntent, loginDestination, signupDestination } from '../dashboard/landing.js';
import { publicAccountType, assertPublicRegistrationOpen } from '../core/registration.js';
import { hydratePlatformAuthorization } from '../services/platform-grants.js';
import { hydrateBusinessAuthorization } from '../services/business-authorization.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler, AppError, userMessage } from '../core/errors.js';
import { hashToken, hashValue, normalizePhone, randomToken } from '../core/crypto.js';
import { canonicalPhone } from '../core/phone.js';
import { Device, Order, User } from '../models/index.js';
import {
  authenticate,
  changeUnverifiedEmail,
  createDevice,
  registerUser,
  requestPasswordReset,
  resendPhoneVerification,
  resendVerification,
  resetPassword,
  verifyEmail,
  verifyPhone,
} from '../services/auth.js';
import { writeAudit } from '../services/audit.js';
import {
  changeEmailSchema,
  codeSchema,
  forgotSchema,
  loginSchema,
  resetSchema,
  signUpSchema,
} from '../validation/identity.js';
import { requireAuth } from '../middleware/auth.js';
import { setFlash } from '../middleware/view.js';
import { parseCookies } from '../middleware/request.js';
import { getCountries } from '../services/country.js';
import { saveShoppingCountry, shoppingCountryReturn } from '../services/shopping-country.js';
import { acceptReferralCode } from '../services/stage9.js';
import { verifyMfa } from '../services/mfa.js';
import { beginPasskeyAuthentication, currentLoginMfaActor, maskedMfaPhone, sendLoginSmsMfa, verifyLoginSmsMfa, verifyPasskeyAuthentication } from '../services/mfa-methods.js';
import { enabledMfaMethods } from '../services/mfa-policy.js';
import { writeSecurityEvent } from '../services/security.js';
import { acceptPlatformStaffInvitation, platformStaffInvitationPreview } from '../services/staff-access.js';
import { customerTransaction } from '../services/customer-access.js';

const router = Router();

router.get('/staff/invitations/:token',requireAuth,asyncHandler(async(request,response)=>{
  const invitation=await platformStaffInvitationPreview(request,request.params.token);
  return response.render('approved-dashboard',{...await accountWorkspaceView(request,'invitation'),invitation,token:request.params.token});
}));
router.post('/staff/invitations/:token/accept',requireAuth,asyncHandler(async(request,response)=>{
  await acceptPlatformStaffInvitation(request,request.params.token);
  setFlash(request,'success','Staff invitation accepted. Privileged access remains inactive until a different administrator approves it.');
  return response.redirect('/');
}));

// Many shoppers share one mobile-network address, so each form has its own
// budget, successful sign-ins are free, and signed-in checks count per account.
// Wrong passwords still lock the account itself, and each code allows five tries.
function identityLimit(scope, limit, view, options = {}) {
  return rateLimit({
    scope, limit, windowMs: 15 * 60_000, standardHeaders: 'draft-8', legacyHeaders: false, ...options,
    handler(request, response, next) {
      const message = 'Too many attempts. Wait 15 minutes, then try again.';
      if (!view || request.accepts(['html', 'json']) !== 'html') return next(new AppError(message, 429, 'TOO_MANY_ATTEMPTS'));
      return renderIdentityForm(request, response.status(429), view, message);
    },
  });
}
const perAccount = { keyGenerator: request => String(request.user._id) };
const authenticationLimit = identityLimit('identity:1', 12);
const loginLimit = identityLimit('identity:login', 30, 'login', { skipSuccessfulRequests: true });
const signupLimit = identityLimit('identity:signup', 30, 'signup');
const recoveryLimit = identityLimit('identity:recovery', 20, 'forgot-password');
const resetLimit = identityLimit('identity:reset', 30, 'reset-password');
const emailCodeLimit = identityLimit('identity:email-code', 12, 'verify-email', perAccount);
const emailSendLimit = identityLimit('identity:email-send', 6, 'verify-email', perAccount);
const phoneCodeLimit = identityLimit('identity:phone-code', 12, 'verify-phone', perAccount);
const phoneSendLimit = identityLimit('identity:phone-send', 6, 'verify-phone', perAccount);

const typedText = value => (typeof value === 'string' ? value : '');

// Every failure shows the same form again with what the person typed, except passwords.
function renderIdentityForm(request, response, view, pageError) {
  const body = request.body || {};
  const locals = { pageError };
  if (view === 'login') Object.assign(locals, { values: { email: typedText(body.email) }, next: safeNext(body.next), signupHref: signupDestination(body.next) });
  if (view === 'signup') locals.values = {
    name: typedText(body.name), email: typedText(body.email), phone: typedText(body.phone), phoneCountry: typedText(body.phoneCountry),
    referralCode: typedText(body.referralCode), accountType: publicAccountType(body.accountType),
  };
  if (view === 'forgot-password') locals.values = { identity: typedText(body.identity) };
  if (view === 'verify-email') locals.values = { email: typedText(body.email) };
  return response.render(view, locals);
}

// Expected problems are explained on the form. Anything else is a fault, and
// goes to the error handler to be logged instead of shown.
function failIdentityForm(request, response, view, error) {
  if (!(error instanceof AppError) && error?.name !== 'ZodError') throw error;
  if (error.status >= 500) logger.error({ err: error, requestId: request.id, errorCode: error.code, form: view }, 'Identity form could not be completed');
  return renderIdentityForm(request, response.status(error.status || 422), view, userMessage(error));
}

function regenerate(request) {
  return new Promise((resolve, reject) => {
    request.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

function saveSession(request) {
  return new Promise((resolve, reject) => {
    request.session.save((error) => (error ? reject(error) : resolve()));
  });
}

function safeNext(value) {
  return typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(value)
    ? value
    : '/';
}

function rememberSellerSignup(request, user, nextPath) {
  if (user.role === 'customer' && !user.platformAccessManagedAt && hasSellerSignupIntent(nextPath)) {
    request.session.accountSetupNext = '/onboarding/seller';
  }
}

function verifiedDestination(request, user = request.user) {
  if (user.role === 'customer' && !user.platformAccessManagedAt && request.session.accountSetupNext === '/onboarding/seller') return '/onboarding/seller';
  return user.onboardingCompletedAt ? loginDestination(user) : '/onboarding';
}

function guestIds(value, limit) {
  return Array.isArray(value) ? value.filter(id => typeof id === 'string' && id.length <= 100).slice(0, limit) : [];
}

async function beginMfaChallenge(request, user, remember, nextPath) {
  const continuity = {
    cartKey: typeof request.session.cartKey === 'string' ? request.session.cartKey : '',
    catalogueKey: typeof request.session.catalogueKey === 'string' ? request.session.catalogueKey : '',
    promoterTouchId: typeof request.session.promoterTouchId === 'string' ? request.session.promoterTouchId : '',
    promoterTouchSessionKey: typeof request.session.promoterTouchSessionKey === 'string' && request.session.promoterTouchSessionKey.length <= 512 ? request.session.promoterTouchSessionKey : '',
    groupMemberKey: typeof request.session.groupMemberKey === 'string' && request.session.groupMemberKey.length <= 64 ? request.session.groupMemberKey : '',
    guestWishlist: guestIds(request.session.guestWishlist, 100),
    guestComparison: guestIds(request.session.guestComparison, 4),
  };
  await regenerate(request);
  if (continuity.cartKey) request.session.cartKey = continuity.cartKey;
  if (continuity.catalogueKey) request.session.catalogueKey = continuity.catalogueKey;
  if (continuity.promoterTouchId) request.session.promoterTouchId = continuity.promoterTouchId;
  if (continuity.promoterTouchSessionKey) request.session.promoterTouchSessionKey = continuity.promoterTouchSessionKey;
  // Groups joined as a guest stay yours after sign-in.
  if (continuity.groupMemberKey) request.session.groupMemberKey = continuity.groupMemberKey;
  // A guest's saved wishlist and comparison move into the account after sign-in.
  if (continuity.guestWishlist.length) request.session.guestWishlist = continuity.guestWishlist;
  if (continuity.guestComparison.length) request.session.guestComparison = continuity.guestComparison;
  request.session.mfaChallenge = { userId: user._id.toString(), tokenVersion: user.security.tokenVersion, remember: Boolean(remember), next: safeNext(nextPath), issuedAt: Date.now() };
  request.session.cookie.maxAge = 10 * 60_000;
  await saveSession(request);
}

async function establishSession(request, user, remember, { deferSave = false } = {}) {
  // Session regeneration prevents fixation, but explicitly preserve only
  // non-authentication shopping continuity needed to merge a guest journey.
  const continuity = {
    cartKey: typeof request.session.cartKey === 'string' ? request.session.cartKey : '',
    catalogueKey: typeof request.session.catalogueKey === 'string' ? request.session.catalogueKey : '',
    promoterTouchId: typeof request.session.promoterTouchId === 'string' ? request.session.promoterTouchId : '',
    promoterTouchSessionKey: typeof request.session.promoterTouchSessionKey === 'string' && request.session.promoterTouchSessionKey.length <= 512 ? request.session.promoterTouchSessionKey : '',
    groupMemberKey: typeof request.session.groupMemberKey === 'string' && request.session.groupMemberKey.length <= 64 ? request.session.groupMemberKey : '',
    guestWishlist: guestIds(request.session.guestWishlist, 100),
    guestComparison: guestIds(request.session.guestComparison, 4),
  };
  await regenerate(request);
  request.session.userId = user._id.toString();
  request.session.tokenVersion = user.security.tokenVersion;
  request.session.authenticatedAt = Date.now();
  if (continuity.cartKey) request.session.cartKey = continuity.cartKey;
  if (continuity.catalogueKey) request.session.catalogueKey = continuity.catalogueKey;
  if (continuity.promoterTouchId) request.session.promoterTouchId = continuity.promoterTouchId;
  if (continuity.promoterTouchSessionKey) request.session.promoterTouchSessionKey = continuity.promoterTouchSessionKey;
  // Groups joined as a guest stay yours after sign-in.
  if (continuity.groupMemberKey) request.session.groupMemberKey = continuity.groupMemberKey;
  // A guest's saved wishlist and comparison move into the account after sign-in.
  if (continuity.guestWishlist.length) request.session.guestWishlist = continuity.guestWishlist;
  if (continuity.guestComparison.length) request.session.guestComparison = continuity.guestComparison;
  request.session.cookie.maxAge = remember
    ? 30 * 24 * 60 * 60_000
    : 8 * 60 * 60_000;
  await Promise.all([
    createDevice(user, request),
    continuity.cartKey
      ? Order.updateMany(
          { sessionKey: continuity.cartKey, userId: null },
          { $set: { userId: user._id } },
        )
      : Promise.resolve(),
  ]);
  if (!deferSave) await saveSession(request);
}

router.get('/login', (request, response) => {
  if (request.user) return response.redirect(loginDestination(request.user, request.query.next));
  return response.render('login', {
    pageError: null,
    values: { email: '' },
    next: safeNext(request.query.next),
    signupHref: signupDestination(request.query.next),
  });
});

router.post(
  '/login',
  loginLimit,
  asyncHandler(async (request, response) => {
    try {
      const input = loginSchema.parse(request.body);
      const user = await authenticate(input.email, input.password, request);
      await hydratePlatformAuthorization(user);
      if (!env.auth.simpleLogin && !env.security.mfaPaused && user.security?.mfaEnabled) {
        await beginMfaChallenge(request, user, false, input.next);
        await writeSecurityEvent(request, 'mfa.challenge_started', { actor: user, category: 'mfa', severity: 'low', result: 'success' });
        return response.redirect('/mfa');
      }
      await establishSession(request, user, false);
      // A password-only session must not count as verified once MFA is back on.
      if (env.security.mfaPaused) request.session.mfaVerifiedMethod = 'paused';
      await hydrateBusinessAuthorization({ user, session: request.session });
      rememberSellerSignup(request, user, input.next);
      await writeAudit(request, 'identity.login', {
        actor: user,
        targetType: 'user',
        targetPublicId: user.publicId,
      });
      if (!env.auth.simpleLogin) {
        if (!user.emailVerifiedAt) return response.redirect('/verify-email');
        if (!user.onboardingCompletedAt) return response.redirect(verifiedDestination(request, user));
      }
      return response.redirect(loginDestination(user, input.next));
    } catch (error) {
      await writeAudit(request, 'identity.login', {
        result: 'failure',
        metadata: { code: error.code || 'LOGIN_FAILED' },
      });
      return failIdentityForm(request, response, 'login', error);
    }
  }),
);



const loginMfaJson = request => request.accepts(['html', 'json']) === 'json';
async function renderLoginMfa(request, response, pageError = null, recovery = false, status = 200) {
  let actor;
  try { actor = await currentLoginMfaActor(request); }
  catch (error) { if (!(error instanceof AppError)) throw error; delete request.session.mfaChallenge; return response.redirect('/login'); }
  return response.status(status).render('mfa', { pageError, recovery,
    mfaMethods: enabledMfaMethods(actor), mfaPhone: maskedMfaPhone(actor),
    smsChallengeId: request.session.mfaLoginSmsChallengeId || '' });
}
async function completeLoginMfa(request, response, result) {
  const challenge = request.session.mfaChallenge;
  const user = await User.findById(result.user._id).select('+security.mfaSmsPhoneHash');
  if (!user || user.status !== 'active' || !user.security.mfaEnabled || user.security.tokenVersion !== result.user.security.tokenVersion
    || !challenge || challenge.tokenVersion !== user.security.tokenVersion) throw new AppError('This account or sign-in request changed. Sign in again.', 403, 'ACCOUNT_UNAVAILABLE');
  if (result.method === 'sms' && (!user.phoneVerifiedAt || normalizePhone(user.phone) !== normalizePhone(result.user.phone)
    || user.security.mfaSmsPhoneHash !== hashValue(normalizePhone(user.phone)) || !enabledMfaMethods(user).includes('sms'))) {
    throw new AppError('Your verified phone changed. Sign in again.', 403, 'MFA_PHONE_CHANGED');
  }
  await hydratePlatformAuthorization(user);
  const nextPath = safeNext(challenge.next), remember = Boolean(challenge.remember);
  await hydrateBusinessAuthorization({ user, session: request.session });
  // Required evidence must commit before an authenticated session exists.
  // Nontransactional writeAudit is deliberately best-effort for other events.
  await customerTransaction(async session => {
    const fenced = await User.updateOne({ _id: user._id, status: 'active', __v: user.__v === undefined ? { $exists: false } : user.__v,
      'security.tokenVersion': user.security.tokenVersion }, { $inc: { __v: 1 } }, { session });
    if (fenced.modifiedCount !== 1) throw new AppError('This account or sign-in request changed. Sign in again.', 403, 'ACCOUNT_UNAVAILABLE');
    await writeAudit(request, 'identity.login', { actor: user, targetType: 'user', targetPublicId: user.publicId, metadata: { mfa: result.method }, session });
  });
  await writeSecurityEvent(request, 'mfa.challenge_succeeded', { actor: user, category: 'mfa', severity: 'low', result: 'success', metadata: { method: result.method } });
  delete request.session.mfaChallenge;
  try {
    // Persist authentication and factor assurance in a single session save.
    await establishSession(request, user, remember, { deferSave: true });
    request.session.mfaVerifiedAt = Date.now();
    request.session.mfaVerifiedMethod = result.method;
    request.session.mfaVerifiedStrong = result.strong === true;
    if (result.method === 'sms') request.session.mfaPhoneHash = user.security.mfaSmsPhoneHash;
    rememberSellerSignup(request, user, nextPath);
    await saveSession(request);
  } catch (error) {
    // A failed device/session write must not leave an authenticated session
    // for Express to autosave while rendering the error response.
    const failedSessionId = request.sessionID;
    if (request.session) await new Promise(resolve => request.session.destroy(() => resolve()));
    if (typeof failedSessionId === 'string' && failedSessionId) {
      await Device.updateMany({ userId: user._id, sessionHash: hashToken(failedSessionId), revokedAt: null },
        { $set: { revokedAt: new Date(), revokedReason: 'mfa_login_failed' } });
    }
    throw error;
  }
  const destination = !user.emailVerifiedAt ? '/verify-email' : !user.onboardingCompletedAt ? verifiedDestination(request, user) : loginDestination(user, nextPath);
  return loginMfaJson(request) ? response.json({ redirect: destination }) : response.redirect(destination);
}
async function failLoginMfa(request, response, error, recovery = false) {
  if (!(error instanceof AppError)) throw error;
  await writeSecurityEvent(request, 'mfa.challenge_failed', { category: 'mfa', severity: 'medium', result: 'failure', metadata: { code: error.code || 'MFA_FAILED' } });
  const message = error.message;
  if (loginMfaJson(request)) return response.status(error.status || 422).json({ error: { code: error.code || 'MFA_FAILED', message } });
  return renderLoginMfa(request, response, message, recovery, error.status || 422);
}
const loginSmsSendLimit = rateLimit({ scope: 'mfa:sms-delivery', windowMs: 15 * 60_000, limit: 5,
  standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: request => String(request.session?.mfaChallenge?.userId || 'unavailable') });
// The pending identity is server-side and survives IP changes. Share this
// budget across proof methods and new password challenges so neither changing
// network nor selecting another method can restart the guessing allowance.
const loginMfaProofLimit = rateLimit({ scope: 'identity:mfa-proof', windowMs: 15 * 60_000, limit: 12,
  standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: request => String(request.session?.mfaChallenge?.userId || 'unavailable'),
  message: 'Too many security verification attempts. Try again later.' });

router.get('/mfa', asyncHandler(async (request, response) => {
  if (request.user) return response.redirect('/');
  return renderLoginMfa(request, response);
}));
router.post('/mfa', authenticationLimit, loginMfaProofLimit, asyncHandler(async (request, response) => {
  try {
    const actor = await currentLoginMfaActor(request);
    const result = await verifyMfa(actor._id, request.body.code);
    return await completeLoginMfa(request, response, result);
  } catch (error) { return failLoginMfa(request, response, error, true); }
}));
router.post('/mfa/sms/send', authenticationLimit, loginSmsSendLimit, asyncHandler(async (request, response) => {
  try {
    const result = await sendLoginSmsMfa(request);
    request.session.mfaLoginSmsChallengeId = result.challengeId;
    setFlash(request, 'success', result.developmentCode ? 'Development code prepared. No SMS was sent.' : 'Your security SMS was accepted for sending.', result.developmentCode ? `Development security code: ${result.developmentCode}` : undefined);
    if (loginMfaJson(request)) return response.json(result);
    return response.redirect(303, '/mfa');
  } catch (error) { return failLoginMfa(request, response, error); }
}));
router.post('/mfa/sms/verify', authenticationLimit, loginMfaProofLimit, asyncHandler(async (request, response) => {
  try { return await completeLoginMfa(request, response, await verifyLoginSmsMfa(request,
    request.body.challengeId || request.session.mfaLoginSmsChallengeId, request.body.code)); }
  catch (error) { return failLoginMfa(request, response, error); }
}));
router.post('/mfa/passkey/options', authenticationLimit, asyncHandler(async (request, response) => {
  try { return response.json(await beginPasskeyAuthentication(request)); }
  catch (error) { return failLoginMfa(request, response, error); }
}));
router.post('/mfa/passkey/verify', authenticationLimit, loginMfaProofLimit, asyncHandler(async (request, response) => {
  try { return await completeLoginMfa(request, response,
    await verifyPasskeyAuthentication(request, request.body.challengeId, request.body.credential)); }
  catch (error) { return failLoginMfa(request, response, error); }
}));

router.use('/signup', asyncHandler(async (request, response, next) => {
  response.locals.phoneCountries = getPhoneCountries();
  response.locals.defaultPhoneCountry = request.country.code;
  next();
}));

router.get('/signup', (request, response) => {
  if (request.user?.role === 'customer' && request.query.role === 'seller') {
    rememberSellerSignup(request, request.user, '/onboarding/seller');
    return response.redirect('/onboarding/seller');
  }
  if (request.user) return response.redirect(loginDestination(request.user));
  assertPublicRegistrationOpen(publicAccountType(request.query.role), { production: env.isProduction, configured: env.auth.publicRegistrationTypes.join(',') });
  return response.render('signup', { pageError: null, values: { accountType: publicAccountType(request.query.role), referralCode: String(request.query.ref || parseCookies(request.headers.cookie).cm_ref || '').trim().slice(0,24) } });
});

router.post(
  '/signup',
  signupLimit,
  asyncHandler(async (request, response) => {
    try {
      const input = signUpSchema.parse(request.body);
      if (input.phoneCountry) {
        const country = response.locals.phoneCountries.find(row => row.code === input.phoneCountry);
        if (!country || !/^\+[1-9]\d{0,3}$/.test(country.phonePrefix || '')) throw new AppError('Select a valid phone country code.', 422, 'INVALID_PHONE_COUNTRY');
      }
      input.phone = canonicalPhone(input.phone, input.phoneCountry);
      const { user, developmentCode, codeSent } = await registerUser(input, request);
      if (input.referralCode) {
        try { await acceptReferralCode(input.referralCode, user); }
        catch (referralError) { await writeAudit(request, 'growth.referral_rejected', { actor: user, targetType: 'referral', result: 'failure', metadata: { code: referralError.code || 'REFERRAL_INVALID' } }); }
      }
      response.clearCookie('cm_ref', { path: '/' });
      await establishSession(request, user, false);
      if (env.security.mfaPaused) request.session.mfaVerifiedMethod = 'paused';
      if (env.auth.simpleLogin) {
        setFlash(request, 'success', 'Your account was created. You are signed in.');
      } else if (!codeSent) {
        setFlash(request, 'error', 'Your account was created, but we could not send the email code. Choose “Send a New Code” to try again.');
      } else {
        setFlash(
          request,
          'success',
          'Your account was created. Enter the six-digit email code.',
          developmentCode
            ? `Development verification code: ${developmentCode}`
            : undefined,
        );
      }
      await writeAudit(request, 'identity.signup', {
        actor: user,
        targetType: 'user',
        targetPublicId: user.publicId,
      });
      if (env.auth.simpleLogin) return response.redirect(loginDestination(user));
      return response.redirect('/verify-email');
    } catch (error) {
      await writeAudit(request, 'identity.signup', {
        result: 'failure',
        metadata: { code: error.code || 'SIGNUP_FAILED' },
      });
      return failIdentityForm(request, response, 'signup', error);
    }
  }),
);

router.get('/verify-email', requireAuth, (request, response) => {
  if (request.user.emailVerifiedAt) {
    return response.redirect(verifiedDestination(request));
  }
  return response.render('verify-email', { pageError: null, values: { email: '' } });
});

router.post(
  '/verify-email',
  requireAuth,
  emailCodeLimit,
  asyncHandler(async (request, response) => {
    try {
      const input = codeSchema.parse(request.body);
      await verifyEmail(request.user, input.code);
      setFlash(request, 'success', 'Your email address is verified.');
      await writeAudit(request, 'identity.email_verified', {
        targetType: 'user',
        targetPublicId: request.user.publicId,
      });
      return response.redirect(verifiedDestination(request));
    } catch (error) {
      return failIdentityForm(request, response, 'verify-email', error);
    }
  }),
);

router.post('/verify-email/resend', requireAuth, emailSendLimit, asyncHandler(async (request, response) => {
  if (request.user.emailVerifiedAt) return response.redirect(verifiedDestination(request));
  try {
    const developmentCode = await resendVerification(request.user, request);
    setFlash(request, 'success', 'We sent a new code. Use the newest one, and check your spam folder.',
      developmentCode ? `Development verification code: ${developmentCode}` : undefined);
    await writeAudit(request, 'identity.email_code_resent', { targetType: 'user', targetPublicId: request.user.publicId });
    return response.redirect('/verify-email');
  } catch (error) { return failIdentityForm(request, response, 'verify-email', error); }
}));

router.post('/verify-email/change', requireAuth, emailSendLimit, asyncHandler(async (request, response) => {
  if (request.user.emailVerifiedAt) return response.redirect(verifiedDestination(request));
  try {
    const input = changeEmailSchema.parse(request.body);
    const developmentCode = await changeUnverifiedEmail(request.user, input.email, request);
    setFlash(request, 'success', 'Your email address was updated and a new code was sent.',
      developmentCode ? `Development verification code: ${developmentCode}` : undefined);
    await writeAudit(request, 'identity.unverified_email_changed', { targetType: 'user', targetPublicId: request.user.publicId });
    return response.redirect('/verify-email');
  } catch (error) {
    if (error.code === 'MAIL_DELIVERY_FAILED' || error.code === 'MAIL_NOT_CONFIGURED') {
      // The new address is saved; only its message failed.
      setFlash(request, 'error', 'Your email address was updated, but we could not send the code. Choose “Send a New Code” to try again.');
      return response.redirect('/verify-email');
    }
    return failIdentityForm(request, response, 'verify-email', error);
  }
}));

router.get('/verify-phone', requireAuth, (request, response) => {
  if (!request.user.emailVerifiedAt) return response.redirect('/verify-email');
  if (request.user.phoneVerifiedAt) return response.redirect(request.user.onboardingCompletedAt ? loginDestination(request.user) : '/onboarding');
  return response.render('verify-phone', { pageError: null });
});

router.post('/verify-phone/send', requireAuth, phoneSendLimit, asyncHandler(async (request, response) => {
  try {
    const developmentCode = await resendPhoneVerification(request.user, request);
    setFlash(request, 'success', developmentCode ? 'Development code prepared. No SMS was sent.' : 'Your verification SMS was accepted for sending. Delivery may take a moment.', developmentCode ? `Development phone verification code: ${developmentCode}` : undefined);
    await writeAudit(request, 'identity.phone_code_sent', { targetType: 'user', targetPublicId: request.user.publicId });
    return response.redirect('/verify-phone');
  } catch (error) {
    return failIdentityForm(request, response, 'verify-phone', error);
  }
}));

router.post('/verify-phone', requireAuth, phoneCodeLimit, asyncHandler(async (request, response) => {
  try {
    const input = codeSchema.parse(request.body);
    await verifyPhone(request.user, input.code);
    setFlash(request, 'success', 'Your phone number is verified.');
    await writeAudit(request, 'identity.phone_verified', { targetType: 'user', targetPublicId: request.user.publicId });
    return response.redirect(request.user.onboardingCompletedAt ? loginDestination(request.user) : '/onboarding');
  } catch (error) {
    return failIdentityForm(request, response, 'verify-phone', error);
  }
}));

router.get('/forgot-password', (request, response) => {
  response.render('forgot-password', { pageError: null, values: { identity: '' } });
});

router.post('/forgot-password', recoveryLimit, asyncHandler(async (request, response) => {
  try {
    const { identity } = forgotSchema.parse(request.body);
    const result = await requestPasswordReset(identity, request);
    request.session.resetUserPublicId = result.publicId || `invalid_${Date.now()}`;
    // The same words for every account, known or not.
    const where = identity.includes('@') ? 'Check that inbox and its spam folder.' : 'It goes to the email address saved on the account.';
    setFlash(request, 'success', 'If that account exists, a reset code has been sent.',
      result.developmentCode ? `Development reset code: ${result.developmentCode}` : where);
    await writeAudit(request, 'identity.password_reset_requested', { result: 'success' });
    return response.redirect('/reset-password');
  } catch (error) { return failIdentityForm(request, response, 'forgot-password', error); }
}));

router.get('/reset-password', (request, response) => {
  if (!request.session.resetUserPublicId) {
    return response.redirect('/forgot-password');
  }
  return response.render('reset-password', { pageError: null });
});

router.post(
  '/reset-password',
  resetLimit,
  asyncHandler(async (request, response) => {
    try {
      const input = resetSchema.parse({
        ...request.body,
        publicId: request.session.resetUserPublicId,
      });
      const user = await resetPassword(
        input.publicId,
        input.code,
        input.password,
      );
      delete request.session.resetUserPublicId;
      setFlash(
        request,
        'success',
        'Your password was changed. Sign in with the new password.',
      );
      await writeAudit(request, 'identity.password_reset_completed', {
        actor: user,
        targetType: 'user',
        targetPublicId: user.publicId,
      });
      return response.redirect('/login');
    } catch (error) {
      return failIdentityForm(request, response, 'reset-password', error);
    }
  }),
);

router.post(
  '/logout',
  requireAuth,
  asyncHandler(async (request, response) => {
    await Device.updateOne(
      { _id: request.device._id },
      { $set: { revokedAt: new Date(), revokedReason: 'logout' } },
    );
    await writeAudit(request, 'identity.logout', {
      targetType: 'user',
      targetPublicId: request.user.publicId,
    });
    request.session.destroy(() => {
      response.clearCookie('cm.sid', { path: '/' });
      response.redirect('/login');
    });
  }),
);

router.get('/api/v1/country-options', asyncHandler(async (request, response) => {
  if (!request.session.csrfToken) request.session.csrfToken = randomToken();
  const countries = await getCountries();
  response.set('Cache-Control', 'private, no-store').json({
    csrfToken: request.session.csrfToken,
    current: request.country.code,
    countries: countries.map(({ code, name, currency, locale }) => ({ code, name, currency, locale })),
  });
}));

router.post(
  '/country',
  asyncHandler(async (request, response) => {
    const code = String(request.body.country || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) {
      throw new AppError('Choose a valid country.', 422, 'INVALID_COUNTRY');
    }
    const selectedCountry = (await getCountries()).find((country) => country.code === code);
    if (!selectedCountry) {
      throw new AppError(
        'That country is not currently available.',
        422,
        'COUNTRY_UNAVAILABLE',
      );
    }
    await saveShoppingCountry(request, selectedCountry);
    response.cookie('cm_country', code, {
      httpOnly: true,
      sameSite: 'lax',
      secure: request.secure,
      path: '/',
      maxAge: 365 * 24 * 60 * 60_000,
    });
    response.redirect(shoppingCountryReturn(request.get('referer'), code));
  }),
);

export default router;
