import { publicId } from '../core/ids.js';
import { Notification } from '../models/index.js';
import { currentSuperAdministrators } from './sole-administrator.js';

/** Tell every current global Super Admin that a record is waiting for a decision. */
export async function queueOwnerAlert({ country, title, body, href }, session) {
  const owners = await currentSuperAdministrators(session);
  if (!owners.length) return 0;
  await Notification.create(owners.map(owner => ({ publicId: publicId('ntf'), userId: owner._id, country,
    type: 'owner_work', title, body, href, importance: 'high' })), { session, ordered: true });
  return owners.length;
}

const STAFF_WORK = [
  ['/moderation/verifications', 'A store is waiting for verification', 'Check the seller’s documents, then approve or reject the store.'],
  ['/moderation/products', 'A product is waiting for review', 'Check the listing, then approve it or ask for changes.'],
  ['/moderation/reviews', 'A customer review needs a check', 'Publish or reject the review.'],
  ['/moderation/', 'A report needs your attention', 'Open the report, look at the evidence and record what you decide.'],
  ['/finance/payouts?tab=destinations', 'A payout account needs checking', 'Confirm the mobile money or bank details before any payout is sent.'],
  ['/finance/payouts', 'A payout request is waiting', 'Check the payout account, then approve or hold the payout.'],
  ['/finance/', 'A payment or refund needs checking', 'Open the record to see what is waiting.'],
  ['/support/returns', 'A customer asked to return an item', 'Open the return, then approve or reject it.'],
  ['/support/escalations', 'A customer opened a dispute', 'Read both sides and record the outcome.'],
  ['/support/', 'A customer needs help', 'Open the ticket and reply.'],
];

/** Staff work with nobody assigned to that market goes to the platform owner instead of nobody. */
export async function alertOwnerOfUnstaffedWork({ country, href }, session) {
  const [, title, body] = STAFF_WORK.find(([path]) => href.startsWith(path)) || [];
  return title ? queueOwnerAlert({ country, title, body, href }, session) : 0;
}
