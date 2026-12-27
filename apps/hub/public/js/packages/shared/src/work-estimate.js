import { needReason, needsYouList } from "./needs-you.js";
import { accuracyFactor, minutesText, median, isRealRun } from "./time-estimates.js";
import { itemCategory, itemName, ITEM_ID, NEEDS_PERSON, TITLE_NUMBERS } from "./one-list-sync.js";
import { categoryRank, classifyCategory, TASK_CATEGORY_NAMES } from "./task-category.js";
import { workListLines } from "./work-list.js";
export const WORK_SIZES = ["S", "M", "L"];
/** What an item with no size mark counts as (what is left of a 🟨 item, built but not complete, counts as S). */
export const DEFAULT_ITEM_SIZE = "M";
/** Finished tasks of a size needed before its own average counts as measured. */
export const MIN_SIZE_SAMPLES = 3;
/** Minutes per size when no finished task was measured at all. */
export const DEFAULT_SIZE_MINUTES = { S: 15, M: 35, L: 90 };
/** When a size has too few samples but others were measured: this many times the average of every measured task. */
const SCALE = { S: 0.5, M: 1, L: 2.5 };
/** Finished runs a provider needs for a size before its own spread is used. */
export const MIN_PROVIDER_SAMPLES = 5;
/** A run longer than this many times the median counts as that long (a hung run must not stretch every range). */
const CAP = 5;
/** With no measured spread, "90% by" is taken as this many times the likely time (an assumption, said on screen). */
export const DEFAULT_HIGH_FACTOR = 2;
/** The 90th percentile of a normal distribution, for a sum of many runs. */
const Z90 = 1.2816;
/** The pace of one size from its samples (minutes); `scale` turns all runs into a guess for a size. */
function paceFrom(samples, scale, basis, count) {
    const mid = Math.max(1, median(samples) * scale);
    const capped = samples.map((x) => Math.min(x * scale, mid * CAP));
    const mean = capped.reduce((a, x) => a + x, 0) / capped.length;
    const variance = capped.reduce((a, x) => a + (x - mean) ** 2, 0) / capped.length;
    const sorted = [...capped].sort((a, b) => a - b);
    const p90 = Math.max(mid, sorted[Math.ceil(sorted.length * 0.9) - 1]);
    return { minutes: mid, mean: Math.max(1, mean), variance, p90, basis, samples: count };
}
/** The pace when nothing was measured: the default, with an assumed spread. */
function defaultPace(size, count) {
    const m = DEFAULT_SIZE_MINUTES[size];
    const high = m * DEFAULT_HIGH_FACTOR;
    return { minutes: m, mean: m, variance: ((high - m) / Z90) ** 2, p90: high, basis: "default", samples: count };
}
/**
 * The run time of finished tasks of each size: median, mean, spread and 90th percentile of the actual times.
 *
 * @param runs - Finished runs with their task's size.
 */
export function sizePace(runs) {
    const real = runs.filter(isRealRun);
    const all = real.map((r) => r.ms / 60_000);
    const one = (size) => {
        const own = real.filter((r) => r.size === size).map((r) => r.ms / 60_000);
        if (own.length >= MIN_SIZE_SAMPLES)
            return paceFrom(own, 1, "measured", own.length);
        if (all.length >= MIN_SIZE_SAMPLES)
            return paceFrom(all, SCALE[size], "scaled", own.length);
        return defaultPace(size, own.length);
    };
    return { S: one("S"), M: one("M"), L: one("L") };
}
/** A size mark in an item's first line: "S, Editors", "[M]", "(L)", "(S): …", "size M". */
const SIZE_MARK = /(?:^|[\s)])([SML])(?=[,:] )|[[(]([SML])(?:[\])]|, | spike)|\bsize:? ([SML])\b/;
/** The item's marked size, else undefined. */
export function markedSize(text) {
    const m = SIZE_MARK.exec(text.split("\n")[0] ?? "");
    return (m?.[1] ?? m?.[2] ?? m?.[3]);
}
/** Wording that says the item waits for a person or a device (beyond {@link NEEDS_PERSON}). */
const WAITS = /waiting for (?:a |an |the )?(?:[\w-]+ ){0,3}?(?:check|measurement|approval|test|download|account|roee|device|phone|pc)|no (?:live|phone|pc|device) check|not (?:yet )?(?:run|tested|checked|seen) (?:yet )?on (?:the |a )?(?:real )?(?:pc|phone|device|watch|mac)|(?:needs|waits? (?:for|on)) (?:the )?(?:owner|roee|a (?:real )?(?:phone|device|check)|approval|a download|sign-?in)|(?:design )?board (?:waits for |needs )?approval|when convenient|ממתינ\S* (?:ל(?:ך|אישור|בדיקה))/i;
/** A first line that is itself a check on a real machine ("Check on Roee's phone", "Measure on the PC"). */
const CHECK_FIRST = /^(?:[\d.]+ )?(?:cat \S+ (?:– \S+ )?)?(?:\[[SML]\]\s*|\([SML]\)\s*|[SML][:,]?\s+)?(?:check\b|real-device|real-world test|measure\b|confirm\b|when the pc is back|on the pc\b)|\bon roee'?s (?:pc|phone)\b|\bpc only\b/i;
/** A 🟨 item's note of what is left: "⬜ Left: …", "still open: …", "missing: …". */
const LEFT = /(?:\bleft|\bstill open|\bstill missing|\bmissing|\bremaining)\s*:\s*([^.]{0,200})/gi;
/** What is left is only looking, hearing, measuring or trying it: a person or a device does it. */
const ONLY_CHECK = /\b(?:check|look|try|test on|hear|measure|render|boards?|roee|owner|on (?:the |a )?(?:real )?(?:pc|phone|device|watch|mac)|real [\w-]+ (?:check|export|installer)|at (?:the )?weekend|after the next|needs a download)\b|בדיקה|לבדוק/i;
/** Code that is plainly not there yet. */
const NOT_BUILT = /\bnot (?:yet )?built\b|\bnot done yet\b|\bis still open\b/i;
/** Whether a 🟨 item (built, not fully checked) still has code to write. */
function codeLeft(text) {
    if (NOT_BUILT.test(text))
        return true;
    return [...text.matchAll(LEFT)].some((m) => !ONLY_CHECK.test(m[1]));
}
/**
 * Whether an open item waits for the owner or a device (never in the time).
 *
 * @param item - The item.
 * @param partial - It is marked 🟨 (built, to be checked).
 */
export function itemWaits(item, partial) {
    if (item.status === "roee" || item.status === "paused")
        return true;
    // Built and not fully checked: what is left is the check, unless the item says code is missing.
    if (partial)
        return !codeLeft(item.text);
    return NEEDS_PERSON.test(item.text) || WAITS.test(item.text) || CHECK_FIRST.test(item.text.split("\n")[0] ?? "");
}
/** The numbered bullet of "Order of work" an item sits under ("0a. **Autonomy**"), as a category. */
function bulletCategory(lines, at) {
    for (let i = at - 1; i >= 0; i--) {
        const l = lines[i];
        if (/^#/.test(l))
            return undefined;
        const m = /^(0a2|0a|0b|0c|1[0-7]|[1-9])\. \*\*/.exec(l);
        if (m)
            return itemCategory("", m[1]);
    }
    return undefined;
}
/**
 * The work list's open items (every mark but ✅), each with its category, size and whether it waits. The category: a
 * `cat X` in its first line, else its section's number, else the numbered bullet it is under, else the board's own
 * keyword guess. Parse once per list text (the caller caches it).
 *
 * @param markdown - The contents of `docs/WORK_LIST.md`.
 */
export function openWorkItems(markdown) {
    const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
    return workListLines(markdown, { partial: true }).flatMap((i) => {
        if (i.status === "done")
            return [];
        const partial = /🟨/u.test(lines[i.line].slice(0, 40));
        const size = markedSize(i.text);
        const category = itemCategory(i.title, i.section) ?? bulletCategory(lines, i.line) ?? classifyCategory({ title: i.title, goal: i.text });
        const waits = itemWaits(i, partial);
        const why = waits ? needReason(i, partial) : undefined;
        return [{ id: i.id, category, name: itemName(i.title), text: i.text, section: i.section, size: partial ? "S" : (size ?? DEFAULT_ITEM_SIZE), marked: partial || size !== undefined, waits, ...(why ? { why } : {}) }];
    });
}
/**
 * The correction for items with no task, from the same accuracy records as the tasks', so categories and tasks agree.
 * An item has no provider yet (it counts as `provider`'s, Claude by default) and no kind, so its group is provider + size.
 */
export function itemCorrection(records, provider = "claude") {
    return (size) => accuracyFactor(records, { provider, size });
}
/** Task statuses whose work still has to be done (their time is in the total). */
export const ROLLUP_OPEN = new Set(["running", "waiting", "queued", "held", "deferred-quota", "waiting-batch"]);
const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
const TASK_ID = /(?<![\w-])[rs]-\d{8}-\d+(?!\w)/g;
/**
 * The open items no task covers. A task covers an item when its text names the item's id, its title holds the item's
 * name, or the item names the open task. `waits`: the item waits for a person, or a task already built it or holds it
 * for the owner (then it is not work to time either). A held one gets `why`; one only built gets none.
 *
 * @param items - {@link openWorkItems}.
 * @param tasks - The board's tasks.
 */
export function uncoveredItems(items, tasks) {
    // Each task's text is read once (300 goals of up to 6000 characters), not once per item.
    const named = new Map();
    for (const t of tasks) {
        for (const [id] of `${t.goal ?? ""}\n${t.note ?? ""}`.matchAll(ITEM_ID))
            named.set(id, [...(named.get(id) ?? []), t]);
    }
    const titles = tasks.map((t) => ({ t, title: norm(t.title ?? "") }));
    const open = new Set(tasks.filter((t) => ROLLUP_OPEN.has(t.status) || t.status === "needs-approval").map((t) => t.id));
    return items.flatMap((item) => {
        const name = norm(item.name);
        const own = [...(named.get(item.id) ?? []), ...(name.length >= 8 ? titles.filter((r) => r.title.includes(name)).map((r) => r.t) : [])];
        if (own.some((t) => open.has(t.id)) || (item.text.match(TASK_ID) ?? []).some((id) => open.has(id)))
            return [];
        if (own.some((t) => t.status !== "done" && t.waitsForOwner))
            return [{ ...item, waits: true, why: item.why ?? "approval" }];
        return [own.some((t) => t.status === "done") ? { ...item, waits: true } : item];
    });
}
/**
 * The tasks that would split the timed items: one per item with no task that does not wait for anyone, in category
 * order. The goal names the item's id, so the item is covered from then on (no duplicates).
 */
export function heldDrafts(items, tasks) {
    const seen = new Set();
    return uncoveredItems(items, tasks)
        .filter((i) => !i.waits && !seen.has(i.id) && seen.add(i.id))
        .map((i) => ({
        itemId: i.id,
        category: i.category,
        size: i.size,
        title: `${TITLE_NUMBERS[i.category] ?? i.category} – ${TASK_CATEGORY_NAMES[i.category].he}: ${i.name || i.id}`,
        goal: `${i.text}\n\nWORK_LIST item: ${i.id} (docs/WORK_LIST.md, "${i.section}")`,
    }))
        .sort((a, b) => categoryRank(a.category) - categoryRank(b.category));
}
const empty = (category) => ({ category, tasks: 0, taskMinutes: 0, items: { S: 0, M: 0, L: 0 }, itemMinutes: 0, open: 0, estMinutes: 0, highMinutes: 0, variance: 0, p90Sum: 0, etaAt: 0, waiting: 0 });
/** "90% by" for a sum: the normal approximation, never above every unit at its own 90th percentile, never below likely. */
const highOf = (r) => Math.round(Math.max(r.estMinutes, Math.min(r.p90Sum, r.estMinutes + Z90 * Math.sqrt(r.variance))));
/**
 * Rows added up: the total, or the total of categories chosen together (0a + 0b + 16). One agent at a time.
 *
 * @param rows - The categories' rows.
 * @param now - ms.
 */
export function sumRows(rows, now) {
    const sum = empty("total");
    for (const r of rows) {
        for (const k of ["tasks", "taskMinutes", "itemMinutes", "open", "estMinutes", "variance", "p90Sum", "waiting"])
            sum[k] += r[k];
        for (const s of WORK_SIZES)
            sum.items[s] += r.items[s];
        if (r.guess)
            sum.guess = true;
    }
    sum.highMinutes = rows.length === 1 ? rows[0].highMinutes : highOf(sum);
    sum.etaAt = now + sum.estMinutes * 60_000;
    return sum;
}
/** Work the hand-written rough figure stands for (the Rust move): an open list item about it replaces the figure. */
const ROUGH_COVER = { redesign: /\brust\b|kesherd/i };
/** A board task's own likely time, spread by how runs of its size (its provider's, when enough) really spread. */
function taskUnit(t, pace, providers) {
    const size = t.size ?? DEFAULT_ITEM_SIZE;
    const p = providers[t.provider ?? ""]?.[size] ?? pace[size];
    const median = t.runMinutes ?? p.minutes;
    const k = median / p.minutes;
    return { task: true, median, mean: p.mean * k, variance: p.variance * k * k, p90: p.p90 * k };
}
/**
 * What {@link workRollup} times, one by one, for the deadline planner: each open task, and each work-list item with no
 * task (it has no provider yet, so it is counted as Claude's). Category order; nothing that waits for the owner.
 *
 * @param items - {@link openWorkItems}.
 * @param tasks - The board's tasks.
 * @param pace - {@link sizePace}.
 * @param providers - Per-provider pace.
 * @param left - Minutes left of the running tasks.
 */
export function planUnits(items, tasks, pace, providers = {}, left = new Map(), itemFactor = () => 1) {
    const own = tasks.filter((t) => ROLLUP_OPEN.has(t.status)).map((t) => {
        const u = taskUnit(t, pace, providers);
        const running = t.status === "running";
        const minutes = running ? (left.get(t.id) ?? u.median) : u.median;
        return { id: t.id, category: t.category ?? "other", provider: t.provider ?? "claude", minutes: Math.round(minutes), minutes90: Math.round(u.median ? (minutes * u.p90) / u.median : u.p90), ...(running ? { running } : {}) };
    });
    const rest = uncoveredItems(items, tasks).filter((i) => !i.waits).map((i) => ({ id: i.id, category: i.category, provider: "claude", minutes: Math.round(pace[i.size].minutes * itemFactor(i.size)), minutes90: Math.round(pace[i.size].p90 * itemFactor(i.size)), noTask: true }));
    return [...own, ...rest].sort((a, b) => categoryRank(a.category) - categoryRank(b.category));
}
/**
 * The rollup: per category and overall. One unit alone shows its median and 90th percentile; several add up by their
 * means and variances.
 *
 * @param items - {@link openWorkItems} of the work list (empty when it could not be read).
 * @param tasks - The board's tasks, open ones with their measured run minutes.
 * @param pace - {@link sizePace}.
 * @param now - ms.
 * @param providers - Per-provider pace for the sizes it has enough runs of.
 */
export function workRollup(items, tasks, pace, now, providers = {}, itemFactor = () => 1) {
    const by = new Map();
    const units = new Map();
    const row = (c) => by.get(c) ?? by.set(c, empty(c)).get(c);
    const add = (c, u) => {
        units.set(c, [...(units.get(c) ?? []), u]);
    };
    for (const t of tasks) {
        const c = t.category ?? "other";
        if (ROLLUP_OPEN.has(t.status)) {
            row(c).tasks++;
            add(c, taskUnit(t, pace, providers));
        }
    }
    let unmarked = 0;
    const uncovered = uncoveredItems(items, tasks);
    const needs = needsYouList(uncovered, tasks, (c) => categoryRank(c));
    for (const e of needs.needsYou)
        row(e.category).waiting++;
    for (const i of uncovered) {
        if (i.waits)
            continue;
        const r = row(i.category);
        const p = pace[i.size];
        r.items[i.size]++;
        const k = itemFactor(i.size);
        add(i.category, { task: false, median: p.minutes * k, mean: p.mean * k, variance: p.variance * k * k, p90: p.p90 * k });
        if (p.basis !== "measured")
            r.guess = true;
        if (ROUGH_COVER[i.category]?.test(i.text))
            r.coversRough = true;
        if (!i.marked)
            unmarked++;
    }
    const categories = [...by.values()].sort((a, b) => categoryRank(a.category) - categoryRank(b.category));
    for (const r of categories) {
        const own = units.get(r.category) ?? [];
        const likely = (u) => (own.length === 1 ? u.median : u.mean);
        r.taskMinutes = Math.round(own.reduce((a, u) => a + (u.task ? likely(u) : 0), 0));
        r.itemMinutes = Math.round(own.reduce((a, u) => a + (u.task ? 0 : likely(u)), 0));
        r.open = r.tasks + r.items.S + r.items.M + r.items.L;
        r.estMinutes = r.taskMinutes + r.itemMinutes;
        r.variance = Math.round(own.reduce((a, u) => a + u.variance, 0));
        r.p90Sum = Math.round(own.reduce((a, u) => a + u.p90, 0));
        r.highMinutes = own.length === 1 ? Math.max(r.estMinutes, r.p90Sum) : highOf(r);
        r.etaAt = now + r.estMinutes * 60_000;
    }
    const total = sumRows(categories, now);
    return { categories, total, pace, needs, unmarked, listRead: items.length > 0, providers };
}
const PACE_WORD = { measured: "measured", scaled: "from all finished tasks", default: "default, no history" };
/** "S ~12 min (measured, 8 tasks), M …", for the connector's text. */
export function paceText(pace) {
    return WORK_SIZES.map((s) => `${s} ${minutesText(Math.round(pace[s].minutes))} (${PACE_WORD[pace[s].basis]}${pace[s].basis === "measured" ? `, ${pace[s].samples} tasks` : ""})`).join(", ");
}
/** "tasks 3 ~1 h (measured) + 5 items by size (S 1 / M 3 / L 1) ~3 h", English. */
export function rowParts(r) {
    const n = r.items.S + r.items.M + r.items.L;
    return [
        r.tasks ? `${r.tasks} task(s) ${minutesText(r.taskMinutes)} measured` : "",
        n ? `${n} item(s) with no task ${minutesText(r.itemMinutes)} by size (S ${r.items.S}, M ${r.items.M}, L ${r.items.L})` : "",
        r.waiting ? `waiting for you: ${r.waiting} (not in the time)` : "",
    ].filter(Boolean).join(" + ");
}
/** "likely ~1 h, 90% within ~2 h". */
function rangeText(r) {
    return r.estMinutes ? `likely ${minutesText(r.estMinutes)}, 90% within ${minutesText(r.highMinutes)}` : "~0 min";
}
/** The rollup as the `kesher_tasks` answer says it. */
export function rollupText(x, set = []) {
    const name = (c) => (Object.hasOwn(TASK_CATEGORY_NAMES, c) ? `${TITLE_NUMBERS[c] ?? c} ${TASK_CATEGORY_NAMES[c].en}`.replace(/^([a-z]+) \1$/, "$1") : c);
    const picked = sumRows(x.categories.filter((r) => set.includes(r.category)), 0);
    const chosen = set.length ? ` Selected set (${set.map(name).join(" + ")}): ${rangeText(picked)} = ${rowParts(picked) || "nothing to time"}.` : "";
    const rows = x.categories.map((r) => `${name(r.category)}: ${rangeText(r)} = ${rowParts(r) || "nothing to time"}`).join("; ");
    return `${chosen} Time left by category (agent time, one at a time): ${rows}. Total ${rangeText(x.total)} = ${rowParts(x.total)}. Per size: ${paceText(x.pace)}; ${x.unmarked} item(s) with no size mark count as ${DEFAULT_ITEM_SIZE}. Ranges come from the actual times of finished tasks (a run counts at most ${CAP} times the median; with no history "90% within" is assumed to be ${DEFAULT_HIGH_FACTOR} times the likely time) and are recalculated on every ask.${x.accuracy ? ` Board tasks are corrected by past estimate against actual: x${x.accuracy.factor.toFixed(2)} over ${x.accuracy.runs} runs.` : ""}`;
}
