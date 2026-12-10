/**
 * Structured Handoff summary for game-team orchestration.
 * Connects engine workspace inspection, UI/UX checks, and QA verification
 * into a single transfer artifact between agents or to a human reviewer.
 */

export type HandoffCheckStatus = 'verified' | 'open' | 'unverified-human-play';

export interface HandoffCheck {
  /** Short identifier for the check (e.g. "ui-contrast", "navmesh-build"). */
  id: string;
  /** Human-readable description of what was checked. */
  description: string;
  /** Outcome category. */
  status: HandoffCheckStatus;
  /** Optional evidence or note (file path, metric, screenshot ref). */
  evidence?: string;
}

export interface HandoffSummary {
  /** ISO timestamp when the handoff was produced. */
  createdAt: string;
  /** Free-form title for the handoff (e.g. "Level 3 QA pass"). */
  title: string;
  /** All checks grouped by status for quick scanning. */
  verifiedChecks: HandoffCheck[];
  openItems: HandoffCheck[];
  unverifiedHumanPlayItems: HandoffCheck[];
}

/**
 * Build a HandoffSummary from an unordered list of checks.
 * Pure function — no side effects, safe to use in tests and agents.
 */
export function buildHandoffSummary(
  title: string,
  checks: HandoffCheck[],
  createdAt: string = new Date().toISOString(),
): HandoffSummary {
  const verifiedChecks: HandoffCheck[] = [];
  const openItems: HandoffCheck[] = [];
  const unverifiedHumanPlayItems: HandoffCheck[] = [];

  for (const check of checks) {
    switch (check.status) {
      case 'verified':
        verifiedChecks.push(check);
        break;
      case 'open':
        openItems.push(check);
        break;
      case 'unverified-human-play':
        unverifiedHumanPlayItems.push(check);
        break;
    }
  }

  return { createdAt, title, verifiedChecks, openItems, unverifiedHumanPlayItems };
}

/**
 * Render a compact text representation suitable for chat cards and logs.
 */
export function formatHandoffSummary(summary: HandoffSummary): string {
  const lines: string[] = [`# ${summary.title}`, `Created: ${summary.createdAt}`, ''];

  lines.push(`## Verified checks (${summary.verifiedChecks.length})`);
  for (const c of summary.verifiedChecks) {
    lines.push(`- ✅ ${c.id}: ${c.description}${c.evidence ? ` (${c.evidence})` : ''}`);
  }

  lines.push('', `## Open items (${summary.openItems.length})`);
  for (const c of summary.openItems) {
    lines.push(`- ⚠️ ${c.id}: ${c.description}${c.evidence ? ` (${c.evidence})` : ''}`);
  }

  lines.push('', `## Unverified human-play items (${summary.unverifiedHumanPlayItems.length})`);
  for (const c of summary.unverifiedHumanPlayItems) {
    lines.push(`- 🎮 ${c.id}: ${c.description}${c.evidence ? ` (${c.evidence})` : ''}`);
  }

  return lines.join('\n');
}