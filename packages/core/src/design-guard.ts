/**
 * Design tasks and the code executors: a task of kind "design" waits for the design agents (kesher_next_design) and
 * never goes to a code executor, so the training-risk guard of those executors can no longer fail it.
 */

/** Executors that do code work; a design task is never given to one. */
export const CODE_EXECUTORS: ReadonlySet<string> = new Set(["gemini-code", "ghostcli", "opencode", "antigravity", "local"]);

/** The note an old guard wrote on a design task it failed (the exact reason the migration looks for). */
const OLD_GUARD = /^Not sent to Gemini code: only low-risk tasks go to services that may train/;

/** The fields of a task these helpers read and change. */
export interface DesignGuardTask {
  id: string;
  kind?: string;
  status: string;
  note?: string;
  endedAt?: number;
  runBy?: string;
}

/**
 * Puts a design task that sits on a code executor back to waiting (no failure).
 *
 * @param t - The task (changed in place).
 * @returns True when something changed.
 */
export function keepDesignWaiting(t: DesignGuardTask): boolean {
  if (t.kind !== "design") return false;
  let changed = false;
  if (t.status !== "waiting" && t.status !== "queued") {
    t.status = "waiting";
    changed = true;
  }
  if (t.endedAt !== undefined) {
    delete t.endedAt;
    changed = true;
  }
  if (t.runBy && CODE_EXECUTORS.has(t.runBy) && t.runBy !== "antigravity") {
    t.runBy = "antigravity";
    changed = true;
  }
  const note = "Waits for the design agents (a design task does not go to code executors).";
  if (t.note !== note) {
    t.note = note;
    changed = true;
  }
  return changed;
}

/** How long an identical title counts as the same task being added twice (connector timeouts retry). */
export const TWIN_WINDOW_MS = 10 * 60_000;

/**
 * The task a new add duplicates: same title (case and spacing aside), added in the last 10 minutes.
 *
 * @param tasks - All tasks.
 * @param title - The new task's title.
 * @param now - The time now (ms).
 * @returns The existing task, or undefined.
 */
export function findRecentTwin<T extends { title: string; addedAt?: number }>(tasks: readonly T[], title: string, now: number): T | undefined {
  const key = title.trim().replace(/\s+/g, " ").toLowerCase();
  return tasks.find((t) => t.addedAt !== undefined && now - t.addedAt >= 0 && now - t.addedAt < TWIN_WINDOW_MS && t.title.trim().replace(/\s+/g, " ").toLowerCase() === key);
}

/**
 * Migration on load: design tasks failed by the "only low-risk tasks go to services that may train" guard go back to waiting.
 *
 * @param tasks - All tasks (changed in place).
 * @returns The ids moved, each once.
 */
export function revivePolicyFailedDesigns(tasks: readonly DesignGuardTask[]): string[] {
  const moved: string[] = [];
  for (const t of tasks) {
    if (t.kind !== "design" || t.status !== "failed" || !OLD_GUARD.test(t.note ?? "")) continue;
    keepDesignWaiting(t);
    if (!moved.includes(t.id)) moved.push(t.id);
  }
  return moved;
}
