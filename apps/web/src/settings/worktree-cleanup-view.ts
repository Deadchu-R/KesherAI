/** The words of the worktree cleanup buttons (Settings › Task inbox). */

/** What `POST /api/task-inbox/worktree-cleanup` answers. */
export interface WorktreeCleanupView {
  /** True for a preview: nothing was removed. */
  dryRun: boolean;
  /** Worktrees looked at and kept. */
  kept: number;
  /** What goes (or went). */
  removed: Array<{ name: string; reason: "merged" | "empty" | "duplicate"; branch?: string }>;
}

const REASONS = { merged: ["כבר מוזג", "already merged"], empty: ["ריק", "empty"], duplicate: ["כפילות", "duplicate"] } as const;

/**
 * The line above the list.
 *
 * @param r - The answer.
 * @param he - Hebrew.
 */
export function cleanupHead(r: WorktreeCleanupView, he: boolean): string {
  const n = r.removed.length;
  if (!n) return he ? `אין מה לנקות (${r.kept} נשארים).` : `Nothing to clean (${r.kept} kept).`;
  if (r.dryRun) return he ? `אפשר להסיר ${n} (${r.kept} יישארו):` : `${n} can be removed (${r.kept} stay):`;
  return he ? `הוסרו ${n} (${r.kept} נשארו):` : `Removed ${n} (${r.kept} kept):`;
}

/**
 * The reason's name.
 *
 * @param reason - Why a worktree goes.
 * @param he - Hebrew.
 */
export function cleanupReason(reason: WorktreeCleanupView["removed"][number]["reason"], he: boolean): string {
  return REASONS[reason][he ? 0 : 1];
}
