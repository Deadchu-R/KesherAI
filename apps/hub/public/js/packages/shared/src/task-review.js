/**
 * The review pane of an agent task (WORK_LIST 04, from the Padius post; like Conductor and Paradev): the files the
 * agent changed, a unified diff per file, and the owner's three answers: Approve, Reject, Ask for changes. Pure parts
 * only (types, the diff reader with its size caps, which answers are open for a task); the git reading and the state
 * changes live in packages/core (task-review.ts), the page in apps/web (pages/ReviewPane.tsx).
 */
/** The size caps of one review: nothing here grows with the agent's output. */
export const REVIEW_LIMITS = {
    /** Files listed (the rest are only counted). */
    files: 80,
    /** Characters of one file's patch. */
    patchChars: 20_000,
    /** Characters of all patches together. */
    totalChars: 120_000,
    /** Characters of the owner's "ask for changes" note. */
    noteChars: 2_000,
    /** Days a rejected task's branch is kept. */
    keepDays: 14,
};
/** A path as shown: no quotes, no control characters, no `a/` or `b/` prefix, at most 300 characters. */
const cleanPath = (s) => {
    const t = s.trim();
    const unquoted = t.length > 1 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
    return unquoted.replace(/^[ab]\//, "").replace(/\p{Cc}/gu, "").slice(0, 300);
};
/**
 * Reads a `git diff` (plain, no colour) into files with a per-file patch. Counts added and removed lines from the hunks,
 * lists a binary file without a patch, cuts each patch at a line boundary at `patchChars`, and leaves the patch out of
 * every file once `totalChars` is used up (the file stays in the list). Files past `files` are only counted.
 *
 * @param text - The diff text (also the one KesherAI stored with the task).
 * @param limits - The caps (default {@link REVIEW_LIMITS}).
 */
export function parseUnifiedDiff(text, limits = REVIEW_LIMITS) {
    const files = [];
    let totalFiles = 0;
    let truncated = false;
    let used = 0;
    const blocks = text.split(/^diff --git /m).slice(1);
    for (const block of blocks) {
        totalFiles++;
        if (files.length >= limits.files) {
            truncated = true;
            continue;
        }
        const lines = block.split(/\r?\n/);
        const head = /^a\/(.+) b\/(.+)$/.exec(lines[0] ?? "");
        let path = cleanPath(head?.[2] ?? "");
        let oldPath;
        let status = "modified";
        let binary = false;
        let added = 0;
        let removed = 0;
        let hunkAt = -1;
        for (let i = 1; i < lines.length; i++) {
            const l = lines[i] ?? "";
            if (hunkAt < 0) {
                if (l.startsWith("@@"))
                    hunkAt = i;
                else if (l.startsWith("new file mode"))
                    status = "added";
                else if (l.startsWith("deleted file mode"))
                    status = "deleted";
                else if (l.startsWith("rename from ")) {
                    status = "renamed";
                    oldPath = cleanPath(l.slice(12));
                }
                else if (l.startsWith("rename to "))
                    path = cleanPath(l.slice(10));
                else if (l.startsWith("Binary files ") || l.startsWith("GIT binary patch"))
                    binary = true;
                else if (l.startsWith("+++ ") && l !== "+++ /dev/null")
                    path = cleanPath(l.slice(4)) || path;
                continue;
            }
            if (l.startsWith("+"))
                added++;
            else if (l.startsWith("-"))
                removed++;
        }
        if (!path)
            path = "(unnamed)";
        const file = { path, status, added, removed, binary, ...(oldPath && oldPath !== path ? { oldPath } : {}) };
        if (!binary && hunkAt >= 0) {
            let patch = lines.slice(hunkAt).join("\n").replace(/\n+$/, "");
            if (used >= limits.totalChars) {
                truncated = file.truncated = true;
                patch = "";
            }
            else {
                const room = Math.min(limits.patchChars, limits.totalChars - used);
                if (patch.length > room) {
                    const cut = patch.lastIndexOf("\n", room);
                    patch = patch.slice(0, cut > 0 ? cut : room);
                    truncated = file.truncated = true;
                    // Cut by the total: nothing is left for the next files.
                    if (room < limits.patchChars)
                        used = limits.totalChars - patch.length;
                }
                used += patch.length;
                file.patch = patch;
            }
        }
        files.push(file);
    }
    return { files, totalFiles, truncated };
}
/**
 * The owner's answer that still counts: one given after the run ended. A task that went back for changes ends again
 * later, so the old answer no longer applies and the new run is reviewed fresh.
 *
 * @param t - The task.
 */
export function activeDecision(t) {
    const d = t.ownerReview;
    return d && (!t.endedAt || d.at >= t.endedAt) ? d : undefined;
}
/**
 * Which answers are open: Approve only for finished work, Reject and Ask for changes also for unfinished (partial)
 * work; none once the owner approved or rejected this run, and none without a branch.
 *
 * @param t - The task.
 */
export function reviewActions(t) {
    const none = { approve: false, reject: false, changes: false };
    const answered = activeDecision(t)?.decision;
    if (!t.branch || answered === "approved" || answered === "rejected")
        return none;
    if (t.status === "done")
        return { approve: true, reject: true, changes: !!t.pushed };
    if (t.status === "partial")
        return { approve: false, reject: true, changes: !!t.pushed };
    return none;
}
/**
 * Whether a task has something to review: finished or partial work on a branch, or an answer of the owner to show.
 *
 * @param t - The task.
 */
export function hasReview(t) {
    return !!t.branch && (t.status === "done" || t.status === "partial" || !!activeDecision(t));
}
