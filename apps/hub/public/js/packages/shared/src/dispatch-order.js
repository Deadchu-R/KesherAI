import { categoryRank, TASK_CATEGORY_NAMES } from "./task-category.js";
/** The defaults (the model is unset: off). */
export const DISPATCH_CONFIG_DEFAULTS = { on: true, exploration: 0.3, threads: 4 };
/** The most a model file name may be (the same shape as the CPU pool's `chatModel`: no folders). */
export const DISPATCH_MODEL_PATTERN = /^[\w.+-]{1,200}$/;
/**
 * The dispatcher's settings with the defaults filled in, `exploration` clamped to 0-1 and `threads` to 1-16 (a bad
 * number = the default); a `model` that is not a plain file name is dropped (= off).
 *
 * @param given - What the config holds, if anything.
 * @returns The settings.
 */
export function dispatchConfigOf(given) {
    const on = typeof given?.on === "boolean" ? given.on : DISPATCH_CONFIG_DEFAULTS.on;
    const x = Number(given?.exploration);
    const exploration = given?.exploration === undefined || !Number.isFinite(x) ? DISPATCH_CONFIG_DEFAULTS.exploration : Math.min(1, Math.max(0, x));
    const t = Math.floor(Number(given?.threads));
    const threads = given?.threads === undefined || !Number.isFinite(t) ? DISPATCH_CONFIG_DEFAULTS.threads : Math.min(16, Math.max(1, t));
    const model = typeof given?.model === "string" && DISPATCH_MODEL_PATTERN.test(given.model) ? given.model : undefined;
    return { on, exploration, threads, ...(model ? { model } : {}) };
}
/** The weight of each priority in the urgency (absent = normal). */
export const PRIORITY_WEIGHT = { high: 3, normal: 1, low: 0.5 };
/** Age stops adding urgency after this many hours (3 days), so an old task never buries an urgent one forever. */
export const AGE_CAP_HOURS = 72;
/** The date written in a task id (`t-20261128-06` → that day, 00:00 UTC), or undefined. */
export function idDate(id) {
    const m = /(20\d{2})(\d{2})(\d{2})/.exec(id);
    if (!m)
        return undefined;
    const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isFinite(at) ? at : undefined;
}
/** Hours a task has waited (never negative). */
function ageHours(t, now) {
    const at = t.addedAt ?? idDate(t.id) ?? now;
    return Math.max(0, (now - at) / 3_600_000);
}
/**
 * The three factors of a task's place, each documented:
 * - urgency = `PRIORITY_WEIGHT[priority] × (1 + min(ageHours, 72) / 24)`: high 3, normal 1, low 0.5, and every day
 *   waited adds the base weight once more, up to 3 days (so a normal task waiting 2 days equals a fresh high one);
 * - success = the D2 score, kept in 0.05-2 (a score is a rate plus an exploration bonus, so it may pass 1);
 * - room = `0.25 + 0.75 × left` while its executor is open (left = share of the daily allowance left, 1 when uncapped),
 *   0.05 while it is out (quota, cooldown): such a task cannot start anyway, so it goes to the end of the line.
 *
 * @param t - The task.
 * @param now - The time (ms).
 * @returns The factors and their product.
 */
export function orderFactors(t, now) {
    const urgency = PRIORITY_WEIGHT[t.priority ?? "normal"] * (1 + Math.min(ageHours(t, now), AGE_CAP_HOURS) / 24);
    const success = Math.min(2, Math.max(0.05, Number.isFinite(t.score) ? t.score : 0));
    const left = Math.min(1, Math.max(0, t.room.left ?? 1));
    const room = t.room.open ? 0.25 + 0.75 * left : 0.05;
    return { urgency, success, room, value: urgency * success * room };
}
/** The short urgency words of the reason. */
function urgencyText(t, now) {
    const days = Math.floor(ageHours(t, now) / 24);
    const he = [];
    const en = [];
    const add = (h, e) => {
        he.push(h);
        en.push(e);
    };
    if (t.priority === "high")
        add("דחוף", "urgent");
    if (t.priority === "low")
        add("לא דחוף", "low priority");
    if (days >= 1)
        add(days === 1 ? "ממתין יום" : `ממתין ${days} ימים`, days === 1 ? "waiting 1 day" : `waiting ${days} days`);
    if (!t.room.open)
        add("ממתין למכסה", "waiting for quota");
    return he.length ? { he: he.join(", "), en: en.join(", ") } : { he: "רגיל", en: "normal" };
}
/**
 * The waiting tasks in dispatch order, best first: by category (Roee's list, task-category.ts), then {@link orderFactors}' value, then the oldest, then the order
 * given. Each gets its rank and one short line, e.g. "ראשון: דחוף, GhostCLI: 9/10 הצליחו במחקר".
 *
 * @param tasks - The waiting tasks, in today's order (oldest created first).
 * @param now - The time (ms).
 * @returns One entry per task.
 */
export function orderQueue(tasks, now) {
    const rows = tasks.map((t, i) => ({ t, i, f: orderFactors(t, now), age: ageHours(t, now) }));
    rows.sort((a, b) => categoryRank(a.t.category) - categoryRank(b.t.category) || b.f.value - a.f.value || b.age - a.age || a.i - b.i);
    return rows.map(({ t, f }, k) => {
        const rank = k + 1;
        const u = urgencyText(t, now);
        const head = rank === 1 ? { he: "ראשון", en: "First" } : { he: `#${rank}`, en: `#${rank}` };
        const c = t.category ? TASK_CATEGORY_NAMES[t.category] : undefined;
        const cat = (n) => (t.category && n ? ` · ${t.category} ${n}` : "");
        return { id: t.id, rank, value: Math.round(f.value * 1000) / 1000, reason: { he: `${head.he}${cat(c?.he)}: ${u.he}, ${t.pickReason.he}`, en: `${head.en}${cat(c?.en)}: ${u.en}, ${t.pickReason.en}` } };
    });
}
/**
 * An executor's line (Roee 18.12: every executor, the same order): by category first (`TASK_CATEGORIES`: 0a, 0b, 0c, 1 … 17; no
 * category last; Roee 21.12: a queue tap never jumps over a better category), and inside one category a task that names its
 * category before one that is only guessed, the user's taps, urgent ones, then the dispatcher's rank, then the
 * oldest, then the order given. So a new 0a task goes before 200 waiting redesign tasks, not after them.
 *
 * @param tasks - The waiting tasks, in the queue file's order.
 * @returns The same tasks, next first (a new array; stable).
 */
export function lineOrder(tasks) {
    const at = (t) => t.addedAt ?? idDate(t.id) ?? Number.POSITIVE_INFINITY;
    return tasks
        .map((t, i) => ({ t, i }))
        .sort((a, b) => categoryRank(a.t.category) - categoryRank(b.t.category) ||
        Number(!!a.t.guessed) - Number(!!b.t.guessed) ||
        Number(!!b.t.tapped) - Number(!!a.t.tapped) ||
        Number(!!b.t.urgent) - Number(!!a.t.urgent) ||
        (a.t.rank ?? Number.POSITIVE_INFINITY) - (b.t.rank ?? Number.POSITIVE_INFINITY) ||
        at(a.t) - at(b.t) ||
        a.i - b.i)
        .map((x) => x.t);
}
/**
 * Why a task has its place in its executor's line, in one short line (the Task inbox row and the lead chat show it).
 *
 * @param t - The task.
 * @param place - Its place (1 = next).
 * @param executor - The executor's name, e.g. "GhostCLI".
 */
export function lineReason(t, place, executor) {
    const c = t.category ? TASK_CATEGORY_NAMES[t.category] : undefined;
    const why = t.tapped ? { he: "הוכנס לתור ביד", en: "queued by hand" } : c && t.category ? { he: `קטגוריה ${t.category} ${c.he}${t.urgent ? ", דחוף" : ""}`, en: `category ${t.category} ${c.en}${t.urgent ? ", urgent" : ""}` } : t.urgent ? { he: "דחוף", en: "urgent" } : { he: "בלי קטגוריה", en: "no category" };
    const head = place === 1 ? { he: "הבא", en: "Next" } : { he: `#${place}`, en: `#${place}` };
    return { he: `${head.he} בתור של ${executor}: ${why.he}`, en: `${head.en} in ${executor}'s line: ${why.en}` };
}
