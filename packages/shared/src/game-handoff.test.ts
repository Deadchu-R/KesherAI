import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandoffSummary, formatHandoffSummary, type HandoffCheck } from './game-handoff.js';

describe('game-handoff end-to-end workflow', () => {
  it('produces a structured Handoff summary listing verified, open, and unverified human-play items', () => {
    // Simulate an orchestration flow: engine workspace inspection → UI/UX checks → QA verification.
    const workflowChecks: HandoffCheck[] = [
      // Engine workspace inspection (automated, verified)
      { id: 'navmesh-build', description: 'NavMesh built for Level 3 without errors', status: 'verified', evidence: 'Build log clean' },
      { id: 'shader-compile', description: 'All URP shaders compile for Android', status: 'verified', evidence: '0 errors in Editor.log' },

      // UI/UX checks (automated where possible, one open)
      { id: 'ui-contrast', description: 'HUD text meets WCAG AA contrast on all safe-area presets', status: 'verified', evidence: 'contrast-ratio ≥ 4.5' },
      { id: 'touch-target-size', description: 'Inventory buttons ≥ 48 dp on smallest target device', status: 'open', evidence: '3 buttons at 44 dp on Pixel 6a frame' },

      // QA verification (requires human playtest)
      { id: 'boss-phase-2-feel', description: 'Boss phase-2 attack rhythm feels fair at Normal difficulty', status: 'unverified-human-play', evidence: 'Needs playtester sign-off' },
      { id: 'tutorial-skip-flow', description: 'Skipping tutorial mid-sequence does not soft-lock progression', status: 'unverified-human-play', evidence: 'Repro steps attached' },
    ];

    const summary = buildHandoffSummary('Level 3 pre-release handoff', workflowChecks, '2026-12-10T17:30:00.000Z');

    // Structural assertions — the acceptance requires all three buckets populated correctly.
    assert.equal(summary.title, 'Level 3 pre-release handoff');
    assert.equal(summary.createdAt, '2026-12-10T17:30:00.000Z');

    assert.equal(summary.verifiedChecks.length, 3);
    assert.deepEqual(summary.verifiedChecks.map((c) => c.id), ['navmesh-build', 'shader-compile', 'ui-contrast']);

    assert.equal(summary.openItems.length, 1);
    assert.equal(summary.openItems[0].id, 'touch-target-size');

    assert.equal(summary.unverifiedHumanPlayItems.length, 2);
    assert.deepEqual(summary.unverifiedHumanPlayItems.map((c) => c.id), ['boss-phase-2-feel', 'tutorial-skip-flow']);

    // Rendered output must also surface all three sections (chat card / log contract).
    const rendered = formatHandoffSummary(summary);
    assert.ok(rendered.includes('## Verified checks (3)'));
    assert.ok(rendered.includes('✅ navmesh-build'));
    assert.ok(rendered.includes('## Open items (1)'));
    assert.ok(rendered.includes('⚠️ touch-target-size'));
    assert.ok(rendered.includes('## Unverified human-play items (2)'));
    assert.ok(rendered.includes('🎮 boss-phase-2-feel'));
  });
});