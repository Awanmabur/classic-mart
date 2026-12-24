import { publicId } from '../core/ids.js';
import { BusinessMember, Notification, Store } from '../models/index.js';

// Company buying and campaigns pass from one person to the next. Each hand-over
// tells the next person, in the same transaction as the change itself.
async function tell(session, userIds, country, { title, body, href, type = 'business_update' }) {
  const recipients = [...new Set(userIds.filter(Boolean).map(String))];
  if (!recipients.length) return;
  await Notification.create(recipients.map(userId => ({ publicId: publicId('ntf'), userId, country, type,
    title, body: String(body).slice(0, 1500), href })), { session, ordered: true });
}

export const tellPerson = (session, userId, country, notice) => tell(session, [userId], country, notice);

/** People who may approve purchases, apart from the one asking. */
export async function tellApprovers(session, org, exceptUserId, notice) {
  const members = await BusinessMember.find({ organizationId: org._id, status: 'active', userId: { $ne: exceptUserId },
    $or: [{ canApprove: true }, { role: 'owner' }] }).select('userId').limit(50).session(session).lean();
  await tell(session, members.map(row => row.userId), org.country, notice);
}

export async function tellSupplier(session, storeId, notice) {
  const store = await Store.findById(storeId).select('ownerUserId country').session(session).lean();
  if (store) await tell(session, [store.ownerUserId], store.country, notice);
}
