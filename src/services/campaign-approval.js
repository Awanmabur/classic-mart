const key = value => String(value);

/** Lets a seller campaign start without a staff decision. */
export function startCampaignWithoutReview(row) {
  row.status = 'active'; row.reviewedAt = new Date(); row.reviewedByUserId = undefined; row.autoApproved = true; row.reviewReason = '';
  for (const asset of row.assets) asset.approved = true;
}

/** Whether this seller campaign may run: it started by itself, or someone outside the store approved it. */
export function campaignIsApproved(campaign) {
  if (!campaign.reviewedAt) return false;
  if (campaign.autoApproved) return true;
  return Boolean(campaign.reviewedByUserId)
    && ![campaign.ownerUserId, campaign.createdByUserId, campaign.submittedByUserId].some(value => value && key(value) === key(campaign.reviewedByUserId));
}
