import mongoose from 'mongoose';
import { PlatformGrant, User } from '../models/index.js';

const current = (now = new Date()) => ({ role: 'super_admin', status: 'active', operationalCountries: '*',
  startsAt: mongoose.trusted({ $lte: now }), expiresAt: mongoose.trusted({ $gt: now }) });

/** Active accounts that hold a current global Super Admin grant. */
export async function currentSuperAdministrators(session = null) {
  const grants = await PlatformGrant.find(current()).select('userId').session(session).lean();
  return User.find({ _id: mongoose.trusted({ $in: grants.map(row => row.userId) }), role: 'super_admin', status: 'active' })
    .select('_id').session(session).lean();
}

/** True only while this account is the platform's one Super Admin. */
export async function isSoleSuperAdministrator(user, session = null) {
  const owners = await currentSuperAdministrators(session);
  return owners.length === 1 && String(owners[0]._id) === String(user?._id);
}

// Changes a sole Super Admin may request and then approve. Anything that moves
// or creates money (payouts, refunds, gift cards, business credit) and customer
// impersonation always need a second person.
const SOLE_APPROVAL_TYPES = new Set(['country_settings', 'feature_flag', 'cms_publish', 'cms_rollback', 'data_export',
  'ai_model_registry', 'subscription_plan', 'personal_account_status', 'platform_staff_access']);

/** Whether a request's own author may decide it because no other Super Admin exists. */
export async function maySelfApprove(approval, actor, session = null) {
  return SOLE_APPROVAL_TYPES.has(approval.type) && await isSoleSuperAdministrator(actor, session);
}
