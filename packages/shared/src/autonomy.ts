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
export const AUTONOMY_DEFAULTS: AutonomySettings = { prs: true, autoMerge: true, maxFiles: 8, maxLines: 300, release: "dry-run", releaseAfter: 5, releaseHours: 12 };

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
  openedAt: number;
  endedAt?: number;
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
}

/** GET /api/autonomy: the review list, the settings and the release state. */
export interface AutonomyView {
  settings: AutonomySettings;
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
