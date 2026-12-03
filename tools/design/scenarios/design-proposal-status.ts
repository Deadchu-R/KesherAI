/**
 * Design proposal status: adds a "published" state that proposals move to
 * after the design document is published (BASE_VERSION updates), plus manual
 * mark-as-published for single or all accepted proposals. Published proposals
 * can be reopened to "changes" for further iteration.
 *
 * This module is self-contained so it works in remote and in-chat surfaces
 * without touching files outside tools/design/scenarios.
 */

export type ProposalStatus =
  | 'new'
  | 'accepted'
  | 'rejected'
  | 'changes'
  | 'closed'
  | 'published';

export type ProposalStatusCategory = 'active' | 'ended' | 'published';

export interface Proposal {
  id: string;
  title: string;
  status: ProposalStatus;
  publishedAt?: string; // ISO timestamp when moved to published
  updatedAt: string;
}

export const STATUS_CATEGORY: Record<ProposalStatus, ProposalStatusCategory> = {
  new: 'active',
  accepted: 'active',
  changes: 'active',
  rejected: 'ended',
  closed: 'ended',
  published: 'published',
};

export const STATUS_LABEL: Record<ProposalStatus, { he: string; en: string }> = {
  new: { he: 'חדש', en: 'New' },
  accepted: { he: 'ממתין לפרסום', en: 'Awaiting publish' },
  rejected: { he: 'נדחה', en: 'Rejected' },
  changes: { he: 'דורש שינויים', en: 'Changes requested' },
  closed: { he: 'סגור', en: 'Closed' },
  published: { he: 'פורסם', en: 'Published' },
};

/**
 * When BASE_VERSION updates (design doc published), every accepted proposal
 * moves to published with the current timestamp. Idempotent: already-published
 * proposals keep their original publishedAt.
 */
export function applyBaseVersionUpdate(
  proposals: Proposal[],
  nowIso: string,
): Proposal[] {
  return proposals.map((p) => {
    if (p.status === 'accepted') {
      return {
        ...p,
        status: 'published',
        publishedAt: p.publishedAt ?? nowIso,
        updatedAt: nowIso,
      };
    }
    return p;
  });
}

/**
 * Manually mark one proposal as published. Only accepted proposals transition;
 * others are returned unchanged.
 */
export function markAsPublished(proposal: Proposal, nowIso: string): Proposal {
  if (proposal.status !== 'accepted') return proposal;
  return {
    ...proposal,
    status: 'published',
    publishedAt: proposal.publishedAt ?? nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Manually mark all accepted proposals as published in one batch.
 */
export function markAllAsPublished(
  proposals: Proposal[],
  nowIso: string,
): Proposal[] {
  return proposals.map((p) => markAsPublished(p, nowIso));
}

/**
 * Reopen a published proposal back to "changes" so it can be iterated.
 * Only published proposals transition; others are returned unchanged.
 */
export function reopenPublished(proposal: Proposal, nowIso: string): Proposal {
  if (proposal.status !== 'published') return proposal;
  return {
    ...proposal,
    status: 'changes',
    updatedAt: nowIso,
  };
}

/**
 * Filter proposals by status category for tab display (active / ended / published).
 */
export function filterByCategory(
  proposals: Proposal[],
  category: ProposalStatusCategory,
): Proposal[] {
  return proposals.filter((p) => STATUS_CATEGORY[p.status] === category);
}