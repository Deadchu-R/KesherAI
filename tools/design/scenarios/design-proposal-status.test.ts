import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBaseVersionUpdate,
  markAsPublished,
  markAllAsPublished,
  reopenPublished,
  filterByCategory,
  STATUS_CATEGORY,
  STATUS_LABEL,
  type Proposal,
} from './design-proposal-status.js';

const NOW = '2026-12-03T09:00:00Z';

function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'p1',
    title: 'Test proposal',
    status: 'new',
    updatedAt: NOW,
    ...overrides,
  };
}

describe('design-proposal-status', () => {
  it('defines published in status category and labels (he + en)', () => {
    assert.equal(STATUS_CATEGORY.published, 'published');
    assert.equal(STATUS_LABEL.published.he, 'פורסם');
    assert.equal(STATUS_LABEL.published.en, 'Published');
  });

  it('applyBaseVersionUpdate moves accepted → published with timestamp', () => {
    const proposals = [
      makeProposal({ id: 'a', status: 'accepted' }),
      makeProposal({ id: 'b', status: 'new' }),
      makeProposal({ id: 'c', status: 'rejected' }),
    ];
    const updated = applyBaseVersionUpdate(proposals, NOW);
    assert.equal(updated[0].status, 'published');
    assert.equal(updated[0].publishedAt, NOW);
    assert.equal(updated[0].updatedAt, NOW);
    assert.equal(updated[1].status, 'new');
    assert.equal(updated[2].status, 'rejected');
  });

  it('applyBaseVersionUpdate is idempotent for already-published', () => {
    const earlier = '2026-12-01T10:00:00Z';
    const proposals = [
      makeProposal({ id: 'x', status: 'published', publishedAt: earlier }),
    ];
    const updated = applyBaseVersionUpdate(proposals, NOW);
    assert.equal(updated[0].status, 'published');
    assert.equal(updated[0].publishedAt, earlier);
  });

  it('markAsPublished only transitions accepted proposals', () => {
    const accepted = makeProposal({ status: 'accepted' });
    const rejected = makeProposal({ id: 'r', status: 'rejected' });
    assert.equal(markAsPublished(accepted, NOW).status, 'published');
    assert.equal(markAsPublished(rejected, NOW).status, 'rejected');
  });

  it('markAllAsPublished batches accepted → published', () => {
    const proposals = [
      makeProposal({ id: '1', status: 'accepted' }),
      makeProposal({ id: '2', status: 'accepted' }),
      makeProposal({ id: '3', status: 'changes' }),
    ];
    const updated = markAllAsPublished(proposals, NOW);
    assert.equal(updated.filter((p) => p.status === 'published').length, 2);
    assert.equal(updated[2].status, 'changes');
  });

  it('reopenPublished moves published → changes', () => {
    const pub = makeProposal({ status: 'published', publishedAt: NOW });
    const reopened = reopenPublished(pub, NOW);
    assert.equal(reopened.status, 'changes');
    assert.equal(reopened.updatedAt, NOW);
  });

  it('reopenPublished does not affect non-published proposals', () => {
    const accepted = makeProposal({ status: 'accepted' });
    assert.equal(reopenPublished(accepted, NOW).status, 'accepted');
  });

  it('filterByCategory returns correct sets for active/ended/published', () => {
    const proposals = [
      makeProposal({ id: '1', status: 'new' }),
      makeProposal({ id: '2', status: 'accepted' }),
      makeProposal({ id: '3', status: 'rejected' }),
      makeProposal({ id: '4', status: 'closed' }),
      makeProposal({ id: '5', status: 'published' }),
      makeProposal({ id: '6', status: 'changes' }),
    ];
    assert.equal(filterByCategory(proposals, 'active').length, 3);
    assert.equal(filterByCategory(proposals, 'ended').length, 2);
    assert.equal(filterByCategory(proposals, 'published').length, 1);
  });
});