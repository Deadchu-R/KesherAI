/**
 * The code half of KesherAI's autonomy loop (Roee, 30.11: "KesherAI works almost on its own"): what the PC agents
 * finish becomes a pull request, CI is the gate, small safe PRs merge by themselves, the rest waits in the
 * "Needs Roee" list, and a release goes out by itself after enough merges (dry run first).
 *
 * Shared by the core (packages/core/src/autonomy.ts runs the loop) and the interface (the review list and its settings).
 */

/** What the self-release does: nothing, write what it would do (dry run), or really release. */
export type ReleaseMode = "off" | "dry-run" | "on";

/** Settings › Task inbox › Autonomy (stored as `taskInbox.autonomy`; absent fields take {@link AUTONOMY_DEFAULTS}). */
export interface AutonomySettings {
  /** Open a pull request for every finished code task of the PC agents. */
  prs: boolean;
  /** Merge a small, safe PR by itself once CI is green (see {@link AutonomyPr.why} for what keeps one open). */
  autoMerge: boolean;
  /** At most this many changed files for an automatic merge. */
  maxFiles: number;
  /** At most this many changed lines (added + removed) for an automatic merge. */
  maxLines: number;
  /** The self-release. */
  release: ReleaseMode;
  /** Release once this many PRs were merged since the last release... */
  releaseAfter: number;
  /** ...or every this many hours when at least one was merged. */
  releaseHours: number;
}

/** The defaults: PRs and small auto-merges on, the release only as a dry run. */
export const AUTONOMY_DEFAULTS: AutonomySettings = { prs: true, autoMerge: false, maxFiles: 8, maxLines: 300, release: "dry-run", releaseAfter: 5, releaseHours: 12 };

/**
 * The settings with the defaults filled in and every number in range.
 *
 * @param s - The stored settings (any part may be missing).
 */
export function autonomySettingsOf(s: Partial<AutonomySettings> | undefined): AutonomySettings {
  const v = { ...AUTONOMY_DEFAULTS, ...(s ?? {}) };
  const clamp = (n: number, min: number, max: number, d: number) => (Number.isInteger(n) && n >= min && n <= max ? n : d);
  return {
    prs: v.prs !== false,
    autoMerge: v.autoMerge !== false,
    maxFiles: clamp(v.maxFiles, 1, 50, AUTONOMY_DEFAULTS.maxFiles),
    maxLines: clamp(v.maxLines, 10, 5000, AUTONOMY_DEFAULTS.maxLines),
    release: v.release === "off" || v.release === "on" ? v.release : "dry-run",
    releaseAfter: clamp(v.releaseAfter, 1, 50, AUTONOMY_DEFAULTS.releaseAfter),
    releaseHours: clamp(v.releaseHours, 1, 168, AUTONOMY_DEFAULTS.releaseHours),
  };
}

/**
 * Where a PR stands in the loop:
 * - watching: open, waiting for CI;
 * - fixing: CI failed and the task went back to its executor once with the failing log;
 * - needs-roee: open, waiting for Roee's Merge or Close (too big, sensitive, reviewer doubt, or a second CI failure);
 * - merged / closed: done.
 */
export type AutonomyStage = "watching" | "fixing" | "needs-roee" | "merged" | "closed";

/** One pull request the loop opened, as the review list shows it. */
export interface AutonomyPr {
  /** The inbox task it came from. */
  taskId: string;
  number: number;
  url: string;
  title: string;
  branch: string;
  /** The head commit CI is read for. */
  sha: string;
  /** Who did the work (an inbox executor: local, opencode, ghostcli, antigravity...). */
  executor: string;
  size: "S" | "M" | "L";
  files: number;
  /** Lines added + removed. */
  lines: number;
  /** CI on the head commit. */
  ci: "none" | "pending" | "success" | "failure";
  stage: AutonomyStage;
  /** Why it does not merge by itself (empty: it may). */
  why: string[];
  /** CI-fix runs used (at most 1). */
  fixes: number;
  /** The branch's head moved after it was checked: a new commit from its task is judged again. */
  moved?: boolean;
  openedAt: number;
  endedAt?: number;
  /** The reviewer's verdict from a later pass (see `reviewTries`), with its one-line reason. */
  review?: { verdict: "ok" | "doubtful" | "reject"; reason?: string; at: number };
  /** Re-review passes tried while no model answered (the loop stops at {@link REVIEW_MAX_TRIES}). */
  reviewTries?: number;
  /** Earliest time of the next re-review pass (ms; the backoff). */
  nextReviewAt?: number;
  /** Days since it opened (filled in by the view, not kept). */
  ageDays?: number;
  /** Open for more than {@link STALE_DAYS} days with failed CI (filled in by the view): Roee may close all stale ones with one tap. */
  stale?: boolean;
}

/** Re-review passes per PR while no model answers (then it stays for Roee with "no review"). */
export const REVIEW_MAX_TRIES = 3;

/** Waits between re-review passes of one PR, by tries so far (ms): 10 minutes, 30 minutes, 90 minutes. */
export const REVIEW_BACKOFF_MS: readonly number[] = [10 * 60_000, 30 * 60_000, 90 * 60_000];

/** A PR whose CI failed is stale after this many days open. */
export const STALE_DAYS = 14;

/**
 * Whether a PR is stale: still open and waiting for Roee, CI failed, and open for more than {@link STALE_DAYS} days.
 * Stale PRs are only ever closed by Roee's tap (never automatically).
 *
 * @param p - The PR (stage, CI and when it opened).
 * @param now - Now (ms).
 */
export function isStalePr(p: Pick<AutonomyPr, "stage" | "ci" | "openedAt">, now: number): boolean {
  return p.stage === "needs-roee" && p.ci === "failure" && now - p.openedAt > STALE_DAYS * 86_400_000;
}

/** Whole days a PR has been open. */
export function prAgeDays(openedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - openedAt) / 86_400_000));
}

/** What a release would do (the dry run writes it; the real one does it). */
export interface ReleasePlan {
  at: number;
  from: string;
  version: string;
  /** The first line and the body of the release commit, with its Desktop-he / Phone-he lines. */
  message: string;
  /** The merged PRs it carries. */
  prs: number[];
  /** "dry-run": only written; "pushed": main and release were pushed; "failed": why is in {@link note}. */
  result: "dry-run" | "pushed" | "failed";
  note?: string;
  /** CI on main when the plan was made (a plan is only released when it is green). */
  mainCi?: "none" | "pending" | "success" | "failure";
}

/** The repository's `.kesher/automerge.yml` as read from the base branch (core/automerge-policy.ts). */
export interface AutomergePolicyView {
  file: string;
  maxFiles: number;
  maxLines: number;
  /** Gitignore-style patterns; empty: anywhere the inbox allows. */
  allowedPaths: string[];
  forbiddenPaths: string[];
  /** Paths that never merge by themselves (the defaults plus the file's own); missing: the defaults. */
  protectedPaths?: string[];
  /** A change that deletes a test file never merges by itself (default true). */
  forbidTestDeletion?: boolean;
  /** Why the file could not be read; auto-merge is off until it is fixed. */
  error?: string;
}

/** GET /api/autonomy: the review list, the settings and the release state. */
export interface AutonomyView {
  settings: AutonomySettings;
  /** The repository's auto-merge policy file, when it has one: it can only tighten `settings`. */
  policy?: AutomergePolicyView;
  /** Why the loop cannot work now (no GitHub account, no project, not a GitHub remote), or undefined. */
  blocked?: string;
  prs: AutonomyPr[];
  /** Merged since the last release. */
  mergedSinceRelease: number;
  lastRelease?: { at: number; version: string };
  /** The newest release plan (dry run or real). */
  plan?: ReleasePlan;
  /** The release workflow being watched after a real release. */
  releaseWatch?: { sha: string; version: string; state: "pending" | "success" | "failure" };
  /** Why the self-release waits now: an update was rolled back on this computer (update-guard.ts). */
  releaseHold?: string;
}
