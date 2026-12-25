/** Every state, for checking untrusted input. */
export const AGENT_STATES = ["working", "needs-you", "done", "failed", "queued", "idle"];
/** Every reason, for checking untrusted input. */
export const ATTENTION_REASONS = ["approval", "run-ask", "partial", "quota", "stuck"];
/**
 * The one status of a task.
 *
 * @param t - The task.
 * @param now - The clock (ms); a "Run this?" ask that has expired no longer needs the person.
 * @returns The state and, when it waits for the person, why.
 */
export function agentAttentionOf(t, now = Date.now()) {
    switch (t.status) {
        case "running":
            return { state: "working" };
        case "needs-approval":
            return { state: "needs-you", reason: "approval" };
        case "partial":
            return { state: "needs-you", reason: "partial" };
        case "deferred-quota":
            return { state: "needs-you", reason: "quota" };
        case "done":
            return { state: "done" };
        case "failed":
        case "declined":
            return { state: "failed" };
        case "skipped":
            return { state: "idle" };
        default:
            if (t.runAsk && t.runAsk.until > now)
                return { state: "needs-you", reason: "run-ask" };
            if ((t.stuckStops ?? 0) > 0)
                return { state: "needs-you", reason: "stuck" };
            return { state: "queued" };
    }
}
/** The status word in Hebrew and English (the chip's text: a status is never shown by colour alone). */
export const AGENT_STATE_WORDS = {
    working: { he: "עובד", en: "Working" },
    "needs-you": { he: "מחכה לך", en: "Waiting for you" },
    done: { he: "הסתיים", en: "Done" },
    failed: { he: "נכשל", en: "Failed" },
    queued: { he: "בתור", en: "Queued" },
    idle: { he: "דולג", en: "Skipped" },
};
/** The reason words, for the row's detail line and the notification body. */
const REASON_WORDS = {
    approval: { he: "מבקש אישור לצעד", en: "asks you to approve a step" },
    "run-ask": { he: "מחכה לאישור להרצה", en: "waits for your go to run" },
    partial: { he: "עבודה חלקית לבדיקה", en: "partial work to look at" },
    quota: { he: "המכסה נגמרה, אפשר להריץ שוב", en: "quota ran out, run it again later" },
    stuck: { he: "נעצר בלי התקדמות והוחזר לתור", en: "stopped for no progress and put back" },
};
/**
 * The chip tone of a state (same palette as `statusTone`): good = working or done, warn = needs you, bad = failed.
 *
 * @param s - The state.
 */
export function agentStateTone(s) {
    return s === "working" || s === "done" ? "good" : s === "needs-you" ? "warn" : s === "failed" ? "bad" : "muted";
}
/**
 * Why a task waits for the person, in words, naming the step of an approval; empty when it does not wait.
 *
 * @param t - The task.
 * @param he - Hebrew text.
 * @param now - The clock (ms).
 */
export function attentionLine(t, he, now = Date.now()) {
    const a = agentAttentionOf(t, now);
    if (a.state !== "needs-you" || !a.reason)
        return "";
    const step = a.reason === "approval" && t.pending?.what ? `: ${t.pending.what}` : "";
    return `${REASON_WORDS[a.reason][he ? "he" : "en"]}${step}`;
}
/**
 * The phone and watch notification text for a task that needs the person (null when it does not). One line each, short
 * enough for a watch card; the title carries the task, the body the reason (an approval names the step).
 *
 * @param t - The task.
 * @param he - Hebrew text.
 * @param now - The clock (ms).
 */
export function attentionNote(t, he, now = Date.now()) {
    const line = attentionLine(t, he, now);
    if (!line)
        return null;
    const title = he ? `סוכן מחכה לך · ${t.id}` : `Agent waits for you · ${t.id}`;
    return { title: title.slice(0, 60), body: `${t.title.slice(0, 80)} · ${line}`.slice(0, 160) };
}
/** The order rows show in: what needs the person first, then what runs, then the rest. */
const STATE_ORDER = { "needs-you": 0, failed: 1, working: 2, queued: 3, done: 4, idle: 5 };
/**
 * The board: one row per task with its status, the counts, and the overlaps.
 *
 * @param tasks - The inbox's tasks.
 * @param now - The clock (ms).
 * @param max - Most rows kept (counts and overlaps still cover every task).
 */
export function agentBoardOf(tasks, now = Date.now(), max = 50) {
    const counts = { working: 0, "needs-you": 0, done: 0, failed: 0, queued: 0, idle: 0 };
    const rows = tasks.map((t) => {
        const a = agentAttentionOf(t, now);
        counts[a.state]++;
        return { id: t.id, title: t.title, state: a.state, ...(a.reason ? { reason: a.reason } : {}), reasonText: a.reason ? REASON_WORDS[a.reason] : undefined };
    });
    rows.sort((x, y) => STATE_ORDER[x.state] - STATE_ORDER[y.state]);
    return { counts, rows: rows.slice(0, Math.max(0, max)), overlaps: findOverlaps(tasks) };
}
/**
 * The ownership of a task, cleaned (blank globs and a leading `./` dropped).
 *
 * @param t - The task.
 */
export function ownershipOf(t) {
    const clean = (l) => (l ?? []).map((g) => g.trim().replace(/^\.\//, "")).filter(Boolean);
    return { allow: clean(t.allowedPaths), forbid: clean(t.forbiddenPaths) };
}
/** The fixed folder a glob starts with, up to its first wildcard (`apps/web/src/*.tsx` -> `apps/web/src`, a file -> itself). */
function literalPrefix(glob) {
    const at = glob.search(/[*?[{]/);
    const head = at === -1 ? glob : glob.slice(0, at);
    // A wildcard inside a name (`src/foo*`) leaves a half name: keep only whole folders.
    const whole = at === -1 || head.endsWith("/") ? head : head.slice(0, head.lastIndexOf("/") + 1);
    return whole.replace(/\/+$/, "");
}
/** Whether folder or file `a` is the same as `b` or contains it. */
const contains = (a, b) => a === "" || b === a || b.startsWith(`${a}/`);
/**
 * Whether two globs can reach the same path. Conservative: it compares the fixed folders the globs start with, so a
 * pair that only meets in theory (`a/*.ts` and `a/sub/x.ts`) still counts, and a pair in different folders never does.
 *
 * @param a - A glob (`.gitignore` style).
 * @param b - Another.
 */
export function globsOverlap(a, b) {
    const pa = literalPrefix(a);
    const pb = literalPrefix(b);
    return contains(pa, pb) || contains(pb, pa);
}
/**
 * Whether a forbidden glob wholly covers a place: only a whole-folder glob (`dir/**`, `dir/`) or the exact file does.
 * A pattern such as `**\/*.test.ts` or `dir/*.ts` covers only some of a folder, so it never hides a clash.
 */
function forbids(forbidden, place) {
    const wholeFolder = /\/(\*\*)?$/.test(forbidden) || !/[*?[{]/.test(forbidden);
    const root = literalPrefix(forbidden);
    return wholeFolder && root !== "" && contains(root, literalPrefix(place));
}
/** Whether a task is active: it works, waits for the person or waits its turn (ended and skipped ones do not collide). */
export function isActiveTask(status) {
    return status === "running" || status === "needs-approval" || status === "waiting" || status === "queued";
}
/**
 * The collisions among the active tasks (running, asking, waiting or queued). A pair collides when an allowed glob of one
 * overlaps an allowed glob of the other and neither task forbids the more specific of the two. Tasks without allowed
 * paths state no ownership and are skipped.
 *
 * @param tasks - The inbox's tasks.
 * @returns One entry per colliding pair, the smaller id first.
 */
export function findOverlaps(tasks) {
    const owned = tasks.filter((t) => isActiveTask(t.status)).map((t) => ({ id: t.id, own: ownershipOf(t) })).filter((x) => x.own.allow.length > 0);
    const out = [];
    for (let i = 0; i < owned.length; i++) {
        for (let j = i + 1; j < owned.length; j++) {
            const x = owned[i];
            const y = owned[j];
            const where = [];
            for (const ga of x.own.allow) {
                for (const gb of y.own.allow) {
                    if (!globsOverlap(ga, gb))
                        continue;
                    // The meeting place is the deeper of the two; a forbidden glob of either task that covers it removes the clash.
                    const deeper = literalPrefix(ga).length >= literalPrefix(gb).length ? ga : gb;
                    const forbidden = [...x.own.forbid, ...y.own.forbid].some((f) => forbids(f, deeper));
                    if (!forbidden)
                        where.push(`${ga} ~ ${gb}`);
                }
            }
            if (where.length) {
                const [a, b] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
                out.push({ a, b, where: where.slice(0, 3) });
            }
        }
    }
    return out;
}
/**
 * The one-line warning for a task that overlaps others (empty when it does not).
 *
 * @param id - The task's id.
 * @param overlaps - From {@link findOverlaps}.
 * @param he - Hebrew text.
 */
export function overlapLine(id, overlaps, he) {
    const others = overlaps.filter((o) => o.a === id || o.b === id).map((o) => (o.a === id ? o.b : o.a));
    if (!others.length)
        return "";
    const list = others.slice(0, 3).join(", ") + (others.length > 3 ? ` +${others.length - 3}` : "");
    return he ? `עלול להתנגש עם ${list} (אותם קבצים)` : `May collide with ${list} (same files)`;
}
