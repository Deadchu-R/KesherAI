/**
 * A time estimate for every whole category (Roee, 23.12): the board's open tasks by their measured estimate, plus the
 * work-list items that have no task yet, by size times the measured time of finished tasks of that size. Items that wait
 * for the owner or a device are counted apart and never in the time. Pure (no I/O).
 */
import { minutesText, median, isRealRun } from "./time-estimates.js";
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
/**
 * The average run time (median, so one hung run does not decide) of finished tasks of each size.
 *
 * @param runs - Finished runs with their task's size.
 */
export function sizePace(runs) {
    const real = runs.filter(isRealRun);
    const all = median(real.map((r) => r.ms)) / 60_000;
    const one = (size) => {
        const own = real.filter((r) => r.size === size).map((r) => r.ms);
        if (own.length >= MIN_SIZE_SAMPLES)
            return { minutes: Math.max(1, median(own) / 60_000), basis: "measured", samples: own.length };
        if (real.length >= MIN_SIZE_SAMPLES)
            return { minutes: Math.max(1, all * SCALE[size]), basis: "scaled", samples: own.length };
        return { minutes: DEFAULT_SIZE_MINUTES[size], basis: "default", samples: own.length };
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
        return [{ id: i.id, category, name: itemName(i.title), text: i.text, section: i.section, size: partial ? "S" : (size ?? DEFAULT_ITEM_SIZE), marked: partial || size !== undefined, waits: itemWaits(i, partial) }];
    });
}
/** Task statuses whose work still has to be done (their time is in the total). */
export const ROLLUP_OPEN = new Set(["running", "waiting", "queued", "held", "deferred-quota", "waiting-batch"]);
const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
const TASK_ID = /(?<![\w-])[rs]-\d{8}-\d+(?!\w)/g;
/**
 * The open items no task covers. A task covers an item when its text names the item's id, its title holds the item's
 * name, or the item names the open task. `waits`: the item waits for a person, or a task already built it or holds it
 * for the owner (then it is not work to time either).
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
        const built = own.some((t) => t.status === "done" || t.waitsForOwner);
        return [built ? { ...item, waits: true } : item];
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
const empty = (category) => ({ category, tasks: 0, taskMinutes: 0, items: { S: 0, M: 0, L: 0 }, itemMinutes: 0, open: 0, estMinutes: 0, etaAt: 0, waiting: 0 });
/**
 * Rows added up: the total, or the total of categories chosen together (0a + 0b + 16). One agent at a time.
 *
 * @param rows - The categories' rows.
 * @param now - ms.
 */
export function sumRows(rows, now) {
    const sum = empty("total");
    for (const r of rows) {
        for (const k of ["tasks", "taskMinutes", "itemMinutes", "open", "estMinutes", "waiting"])
            sum[k] += r[k];
        for (const s of WORK_SIZES)
            sum.items[s] += r.items[s];
        if (r.guess)
            sum.guess = true;
    }
    sum.etaAt = now + sum.estMinutes * 60_000;
    return sum;
}
/** Work the hand-written rough figure stands for (the Rust move): an open list item about it replaces the figure. */
const ROUGH_COVER = { redesign: /\brust\b|kesherd/i };
/**
 * The rollup: per category and overall.
 *
 * @param items - {@link openWorkItems} of the work list (empty when it could not be read).
 * @param tasks - The board's tasks, open ones with their measured run minutes.
 * @param pace - {@link sizePace}.
 * @param now - ms.
 */
export function workRollup(items, tasks, pace, now) {
    const by = new Map();
    const row = (c) => by.get(c) ?? by.set(c, empty(c)).get(c);
    for (const t of tasks) {
        const c = t.category ?? "other";
        if (t.status === "needs-approval" || (t.waitsForOwner && (t.status === "failed" || t.status === "partial")))
            row(c).waiting++;
        else if (ROLLUP_OPEN.has(t.status)) {
            const r = row(c);
            r.tasks++;
            r.taskMinutes += t.runMinutes ?? 0;
        }
    }
    let unmarked = 0;
    // An owner-held task already counts as waiting; its item (turned waiting by it) must not count again.
    const held = tasks.filter((t) => t.waitsForOwner && (t.status === "failed" || t.status === "partial")).map((t) => `${t.goal ?? ""}\n${t.note ?? ""}`);
    for (const i of uncoveredItems(items, tasks)) {
        const r = row(i.category);
        if (i.waits) {
            if (!held.some((h) => h.includes(i.id)))
                r.waiting++;
            continue;
        }
        r.items[i.size]++;
        r.itemMinutes += pace[i.size].minutes;
        if (pace[i.size].basis !== "measured")
            r.guess = true;
        if (ROUGH_COVER[i.category]?.test(i.text))
            r.coversRough = true;
        if (!i.marked)
            unmarked++;
    }
    const categories = [...by.values()].sort((a, b) => categoryRank(a.category) - categoryRank(b.category));
    for (const r of categories) {
        r.taskMinutes = Math.round(r.taskMinutes);
        r.itemMinutes = Math.round(r.itemMinutes);
        r.open = r.tasks + r.items.S + r.items.M + r.items.L;
        r.estMinutes = r.taskMinutes + r.itemMinutes;
        r.etaAt = now + r.estMinutes * 60_000;
    }
    const total = sumRows(categories, now);
    return { categories, total, pace, unmarked, listRead: items.length > 0 };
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
/** The rollup as the `kesher_tasks` answer says it. */
export function rollupText(x, set = []) {
    const name = (c) => (Object.hasOwn(TASK_CATEGORY_NAMES, c) ? `${TITLE_NUMBERS[c] ?? c} ${TASK_CATEGORY_NAMES[c].en}`.replace(/^([a-z]+) \1$/, "$1") : c);
    const picked = sumRows(x.categories.filter((r) => set.includes(r.category)), 0);
    const chosen = set.length ? ` Selected set (${set.map(name).join(" + ")}): ${minutesText(picked.estMinutes)} = ${rowParts(picked) || "nothing to time"}.` : "";
    const rows = x.categories.map((r) => `${name(r.category)}: ${minutesText(r.estMinutes)} = ${rowParts(r) || "nothing to time"}`).join("; ");
    return `${chosen} Time left by category (agent time, one at a time): ${rows}. Total ${minutesText(x.total.estMinutes)} = ${rowParts(x.total)}. Per size: ${paceText(x.pace)}; ${x.unmarked} item(s) with no size mark count as ${DEFAULT_ITEM_SIZE}.`;
}
