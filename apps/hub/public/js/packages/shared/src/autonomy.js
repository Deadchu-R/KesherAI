/**
 * The code half of KesherAI's autonomy loop (Roee, 30.11: "KesherAI works almost on its own"): what the PC agents
 * finish becomes a pull request, CI is the gate, small safe PRs merge by themselves, the rest waits in the
 * "Needs Roee" list, and a release goes out by itself after enough merges (dry run first).
 *
 * Shared by the core (packages/core/src/autonomy.ts runs the loop) and the interface (the review list and its settings).
 */
/** The defaults: PRs and small auto-merges on, the release only as a dry run. */
export const AUTONOMY_DEFAULTS = { prs: true, autoMerge: true, maxFiles: 8, maxLines: 300, release: "dry-run", releaseAfter: 5, releaseHours: 12 };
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
