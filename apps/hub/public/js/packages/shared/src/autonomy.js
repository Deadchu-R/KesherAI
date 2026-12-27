/**
 * The code half of KesherAI's autonomy loop (Roee, 30.11: "KesherAI works almost on its own"): what the PC agents
 * finish becomes a pull request, CI is the gate, small safe PRs merge by themselves, the rest waits in the
 * "Needs Roee" list, and a release goes out by itself after enough merges (dry run first).
 *
 * Shared by the core (packages/core/src/autonomy.ts runs the loop) and the interface (the review list and its settings).
 */
/** The defaults: PRs and small auto-merges on, the release only as a dry run. */
export const AUTONOMY_DEFAULTS = { prs: true, autoMerge: false, maxFiles: 8, maxLines: 300, release: "dry-run", releaseAfter: 5, releaseHours: 12 };
/**
 * The settings with the defaults filled in and every number in range.
 *
 * @param s - The stored settings (any part may be missing).
 */
export function autonomySettingsOf(s) {
    const v = { ...AUTONOMY_DEFAULTS, ...(s ?? {}) };
    const clamp = (n, min, max, d) => (Number.isInteger(n) && n >= min && n <= max ? n : d);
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
/** Re-review passes per PR while no model answers (then it stays for Roee with "no review"). */
export const REVIEW_MAX_TRIES = 3;
/** Waits between re-review passes of one PR, by tries so far (ms): 10 minutes, 30 minutes, 90 minutes. */
export const REVIEW_BACKOFF_MS = [10 * 60_000, 30 * 60_000, 90 * 60_000];
/** A PR whose CI failed is stale after this many days open. */
export const STALE_DAYS = 14;
/**
 * Whether a PR is stale: still open and waiting for Roee, CI failed, and open for more than {@link STALE_DAYS} days.
 * Stale PRs are only ever closed by Roee's tap (never automatically).
 *
 * @param p - The PR (stage, CI and when it opened).
 * @param now - Now (ms).
 */
export function isStalePr(p, now) {
    return p.stage === "needs-roee" && p.ci === "failure" && now - p.openedAt > STALE_DAYS * 86_400_000;
}
/** Whole days a PR has been open. */
export function prAgeDays(openedAt, now) {
    return Math.max(0, Math.floor((now - openedAt) / 86_400_000));
}
