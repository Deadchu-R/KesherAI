/**
 * Claude pulls unstarted work (WORK_LIST 0a, Roee 11.12): the dispatcher keeps sending tasks to the other providers
 * first, and when Claude Code is idle it takes for itself the next code task that is still queued on another provider
 * and has not started there, or one whose last run on GhostCLI failed. Pure: the inbox passes its tasks in.
 *
 * @packageDocumentation
 */
import { pinnedModel } from "@kesher/shared";
import { categoryIsGuessed, categoryOf, categoryRank, type InboxTaskView } from "@kesher/shared";

/** Statuses of a task that is in a line and has not started. */
const UNSTARTED = new Set(["waiting", "queued", "deferred-quota"]);

/**
 * The providers Claude Code may take a task from. Claude's own agent (`opus`) is in: it never starts by itself, so a code
 * task that sat there unstarted moves to Claude Code (r-20261220-10: tasks waited there all night). Self-work keeps its own.
 */
const FROM = new Set(["antigravity", "opencode", "ghostcli", "gemini-code", "opus"]);

/**
 * How long an unstarted task stays in its own provider's line before Claude may pull it (10 minutes): the dispatcher's
 * pick goes first, and a pump that is just starting the task is never raced.
 */
export const CLAUDE_PULL_AFTER_MS = 10 * 60_000;

/** One candidate as {@link pickClaudePull} sees it. */
export interface ClaudePullCandidate {
  /** The task. */
  t: InboxTaskView;
  /** The task runs now (an executor holds it): never touched. */
  running: boolean;
  /** The task is security-sensitive or private (it goes before the other unstarted tasks). */
  sensitive: boolean;
}

/**
 * Whether a task's last run was on GhostCLI and failed: it failed there, or it was moved off GhostCLI after a run.
 *
 * @param t - The task.
 */
export function ghostcliFailed(t: InboxTaskView): boolean {
  if (t.runBy === "ghostcli" && t.status === "failed") return true;
  return t.movedFrom?.from === "ghostcli" && UNSTARTED.has(t.status) && t.startedAt !== undefined && t.startedAt <= t.movedFrom.at;
}

/**
 * Whether Claude Code may pull this task: a code task on another provider, not pinned there by the user, not running,
 * and either failed on GhostCLI or unstarted in its line for at least {@link CLAUDE_PULL_AFTER_MS}.
 *
 * @param c - The candidate.
 * @param now - The time now (ms).
 */
export function claudeMayPull(c: ClaudePullCandidate, now: number): boolean {
  const t = c.t;
  if (c.running || t.status === "running" || t.status === "needs-approval") return false;
  if ((t.kind ?? "code") !== "code" || t.onlyThis || pinnedModel(t) || !FROM.has(t.runBy)) return false;
  if (ghostcliFailed(t)) return true;
  const since = Math.max(t.addedAt ?? 0, t.movedFrom?.at ?? 0, t.endedAt ?? 0);
  return UNSTARTED.has(t.status) && now - since >= CLAUDE_PULL_AFTER_MS;
}

/**
 * The task Claude Code takes next, or undefined (switch off, or nothing to take). Order: category first (task-category.ts,
 * 0a before the rest, Roee; inside one category a task that names it before a guessed one), then GhostCLI-failed, then security-sensitive, then the oldest.
 *
 * @param candidates - Every task with its running and sensitivity marks.
 * @param on - The `claude.pullUnstarted` setting.
 * @param now - The time now (ms).
 */
export function pickClaudePull(candidates: ClaudePullCandidate[], on: boolean, now: number): InboxTaskView | undefined {
  if (!on) return undefined;
  const key = (c: ClaudePullCandidate): number[] => [categoryRank(categoryOf(c.t)), categoryIsGuessed(c.t) ? 1 : 0, ghostcliFailed(c.t) ? 0 : 1, c.sensitive ? 0 : 1, c.t.addedAt ?? Number.MAX_SAFE_INTEGER];
  const ok = candidates.filter((c) => claudeMayPull(c, now)).map((c) => ({ c, k: key(c) }));
  ok.sort((a, b) => {
    for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i]! - b.k[i]!;
    return 0;
  });
  return ok[0]?.c.t;
}
