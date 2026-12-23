/**
 * A time estimate for every whole category (Roee, 23.12): the board's open tasks by their measured estimate, plus the
 * work-list items that have no task yet, by size times the measured time of finished tasks of that size. Items that wait
 * for the owner or a device are counted apart and never in the time. Pure (no I/O).
 */
import { minutesText, median, isRealRun } from "./time-estimates.js";
import { itemCategory, itemName, ITEM_ID, NEEDS_PERSON, TITLE_NUMBERS } from "./one-list-sync.js";
import { categoryRank, classifyCategory, TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";
import { workListLines, type WorkListItem } from "./work-list.js";

/** An item's size. */
export type WorkSize = "S" | "M" | "L";
export const WORK_SIZES: readonly WorkSize[] = ["S", "M", "L"];

/** What an item with no size mark counts as (what is left of a 🟨 item, built but not complete, counts as S). */
export const DEFAULT_ITEM_SIZE: WorkSize = "M";
/** Finished tasks of a size needed before its own average counts as measured. */
export const MIN_SIZE_SAMPLES = 3;
/** Minutes per size when no finished task was measured at all. */
export const DEFAULT_SIZE_MINUTES: Record<WorkSize, number> = { S: 15, M: 35, L: 90 };
/** When a size has too few samples but others were measured: this many times the average of every measured task. */
const SCALE: Record<WorkSize, number> = { S: 0.5, M: 1, L: 2.5 };

/** Minutes per size, and where the number comes from. */
export interface SizePace {
  minutes: number;
  /** `measured`: finished tasks of this size; `scaled`: from all finished tasks; `default`: no history. */
  basis: "measured" | "scaled" | "default";
  samples: number;
}

/**
 * The average run time (median, so one hung run does not decide) of finished tasks of each size.
 *
 * @param runs - Finished runs with their task's size.
 */
export function sizePace(runs: ReadonlyArray<{ size: WorkSize; ms: number; steps?: number }>): Record<WorkSize, SizePace> {
  const real = runs.filter(isRealRun);
  const all = median(real.map((r) => r.ms)) / 60_000;
  const one = (size: WorkSize): SizePace => {
    const own = real.filter((r) => r.size === size).map((r) => r.ms);
    if (own.length >= MIN_SIZE_SAMPLES) return { minutes: Math.max(1, median(own) / 60_000), basis: "measured", samples: own.length };
    if (real.length >= MIN_SIZE_SAMPLES) return { minutes: Math.max(1, all * SCALE[size]), basis: "scaled", samples: own.length };
    return { minutes: DEFAULT_SIZE_MINUTES[size], basis: "default", samples: own.length };
  };
  return { S: one("S"), M: one("M"), L: one("L") };
}

/** A size mark in an item's first line: "S, Editors", "[M]", "(L)", "(S): …", "size M". */
const SIZE_MARK = /(?:^|[\s)])([SML])(?=[,:] )|[[(]([SML])(?:[\])]|, | spike)|\bsize:? ([SML])\b/;

/** The item's marked size, else undefined. */
export function markedSize(text: string): WorkSize | undefined {
  const m = SIZE_MARK.exec(text.split("\n")[0] ?? "");
  return (m?.[1] ?? m?.[2] ?? m?.[3]) as WorkSize | undefined;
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
function codeLeft(text: string): boolean {
  if (NOT_BUILT.test(text)) return true;
  return [...text.matchAll(LEFT)].some((m) => !ONLY_CHECK.test(m[1]!));
}

/**
 * Whether an open item waits for the owner or a device (never in the time).
 *
 * @param item - The item.
 * @param partial - It is marked 🟨 (built, to be checked).
 */
export function itemWaits(item: Pick<WorkListItem, "status" | "text">, partial: boolean): boolean {
  if (item.status === "roee" || item.status === "paused") return true;
  // Built and not fully checked: what is left is the check, unless the item says code is missing.
  if (partial) return !codeLeft(item.text);
  return NEEDS_PERSON.test(item.text) || WAITS.test(item.text) || CHECK_FIRST.test(item.text.split("\n")[0] ?? "");
}

/** An open work-list item, classified. */
export interface OpenWorkItem {
  id: string;
  category: TaskCategory;
  /** The item's name without its date and category prefix. */
  name: string;
  text: string;
  section: string;
  size: WorkSize;
  marked: boolean;
  waits: boolean;
}

/** The numbered bullet of "Order of work" an item sits under ("0a. **Autonomy**"), as a category. */
function bulletCategory(lines: readonly string[], at: number): TaskCategory | undefined {
  for (let i = at - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (/^#/.test(l)) return undefined;
    const m = /^(0a2|0a|0b|0c|1[0-7]|[1-9])\. \*\*/.exec(l);
    if (m) return itemCategory("", m[1]!);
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
export function openWorkItems(markdown: string): OpenWorkItem[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  return workListLines(markdown, { partial: true }).flatMap((i) => {
    if (i.status === "done") return [];
    const partial = /🟨/u.test(lines[i.line]!.slice(0, 40));
    const size = markedSize(i.text);
    const category = itemCategory(i.title, i.section) ?? bulletCategory(lines, i.line) ?? classifyCategory({ title: i.title, goal: i.text });
    return [{ id: i.id, category, name: itemName(i.title), text: i.text, section: i.section, size: partial ? "S" : (size ?? DEFAULT_ITEM_SIZE), marked: partial || size !== undefined, waits: itemWaits(i, partial) }];
  });
}

/** A board task, as the rollup reads it. */
export interface RollupTask {
  id: string;
  status: string;
  title?: string;
  goal?: string;
  note?: string;
  category?: string;
  /** Minutes of its own run by the measured estimate (open tasks). */
  runMinutes?: number;
  /** It waits for the owner (an approval, or a run that needs an install or the network). */
  waitsForOwner?: boolean;
}

/** Task statuses whose work still has to be done (their time is in the total). */
export const ROLLUP_OPEN = new Set(["running", "waiting", "queued", "held", "deferred-quota", "waiting-batch"]);

/** One category's (or the whole) remaining time. */
export interface WorkRow {
  category: string;
  /** Open tasks on the board in the time, and their measured minutes. */
  tasks: number;
  taskMinutes: number;
  /** Items with no task, by size, and their minutes by size. */
  items: Record<WorkSize, number>;
  itemMinutes: number;
  /** tasks + items with no task. */
  open: number;
  /** taskMinutes + itemMinutes. */
  estMinutes: number;
  etaAt: number;
  /** Items and tasks that wait for the owner or a device: never in the time. */
  waiting: number;
  /** Some item minutes are not measured for their size (scaled or a default). */
  guess?: boolean;
  /** The list's own items cover the hand-written rough figure of this category. */
  coversRough?: boolean;
}

/** Every category's time, the total, and the pace used. */
export interface WorkRollup {
  categories: WorkRow[];
  total: WorkRow;
  pace: Record<WorkSize, SizePace>;
  /** Items without a size mark, counted as {@link DEFAULT_ITEM_SIZE}. */
  unmarked: number;
  /** The work list was read; without it only the tasks are in the time. */
  listRead: boolean;
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
const TASK_ID = /(?<![\w-])[rs]-\d{8}-\d+(?!\w)/g;

/**
 * The open items no task covers. A task covers an item when its text names the item's id, its title holds the item's
 * name, or the item names the open task. `waits`: the item waits for a person, or a task already built it or holds it
 * for the owner (then it is not work to time either).
 *
 * @param items - {@link openWorkItems}.
 * @param tasks - The board's tasks.
 */
export function uncoveredItems(items: readonly OpenWorkItem[], tasks: readonly RollupTask[]): OpenWorkItem[] {
  // Each task's text is read once (300 goals of up to 6000 characters), not once per item.
  const named = new Map<string, RollupTask[]>();
  for (const t of tasks) {
    for (const [id] of `${t.goal ?? ""}\n${t.note ?? ""}`.matchAll(ITEM_ID)) named.set(id, [...(named.get(id) ?? []), t]);
  }
  const titles = tasks.map((t) => ({ t, title: norm(t.title ?? "") }));
  const open = new Set(tasks.filter((t) => ROLLUP_OPEN.has(t.status) || t.status === "needs-approval").map((t) => t.id));
  return items.flatMap((item) => {
    const name = norm(item.name);
    const own = [...(named.get(item.id) ?? []), ...(name.length >= 8 ? titles.filter((r) => r.title.includes(name)).map((r) => r.t) : [])];
    if (own.some((t) => open.has(t.id)) || (item.text.match(TASK_ID) ?? []).some((id) => open.has(id))) return [];
    const built = own.some((t) => t.status === "done" || t.waitsForOwner);
    return [built ? { ...item, waits: true } : item];
  });
}

/** A held task to create for an item that has none. */
export interface HeldDraft {
  itemId: string;
  category: TaskCategory;
  size: WorkSize;
  title: string;
  goal: string;
}

/**
 * The tasks that would split the timed items: one per item with no task that does not wait for anyone, in category
 * order. The goal names the item's id, so the item is covered from then on (no duplicates).
 */
export function heldDrafts(items: readonly OpenWorkItem[], tasks: readonly RollupTask[]): HeldDraft[] {
  const seen = new Set<string>();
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

const empty = (category: string): WorkRow => ({ category, tasks: 0, taskMinutes: 0, items: { S: 0, M: 0, L: 0 }, itemMinutes: 0, open: 0, estMinutes: 0, etaAt: 0, waiting: 0 });

/**
 * Rows added up: the total, or the total of categories chosen together (0a + 0b + 16). One agent at a time.
 *
 * @param rows - The categories' rows.
 * @param now - ms.
 */
export function sumRows(rows: readonly WorkRow[], now: number): WorkRow {
  const sum = empty("total");
  for (const r of rows) {
    for (const k of ["tasks", "taskMinutes", "itemMinutes", "open", "estMinutes", "waiting"] as const) sum[k] += r[k];
    for (const s of WORK_SIZES) sum.items[s] += r.items[s];
    if (r.guess) sum.guess = true;
  }
  sum.etaAt = now + sum.estMinutes * 60_000;
  return sum;
}

/** Work the hand-written rough figure stands for (the Rust move): an open list item about it replaces the figure. */
const ROUGH_COVER: Partial<Record<TaskCategory, RegExp>> = { redesign: /\brust\b|kesherd/i };

/**
 * The rollup: per category and overall.
 *
 * @param items - {@link openWorkItems} of the work list (empty when it could not be read).
 * @param tasks - The board's tasks, open ones with their measured run minutes.
 * @param pace - {@link sizePace}.
 * @param now - ms.
 */
export function workRollup(items: readonly OpenWorkItem[], tasks: readonly RollupTask[], pace: Record<WorkSize, SizePace>, now: number): WorkRollup {
  const by = new Map<string, WorkRow>();
  const row = (c: string): WorkRow => by.get(c) ?? by.set(c, empty(c)).get(c)!;
  for (const t of tasks) {
    const c = t.category ?? "other";
    if (t.status === "needs-approval" || (t.waitsForOwner && (t.status === "failed" || t.status === "partial"))) row(c).waiting++;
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
      if (!held.some((h) => h.includes(i.id))) r.waiting++;
      continue;
    }
    r.items[i.size]++;
    r.itemMinutes += pace[i.size].minutes;
    if (pace[i.size].basis !== "measured") r.guess = true;
    if (ROUGH_COVER[i.category]?.test(i.text)) r.coversRough = true;
    if (!i.marked) unmarked++;
  }
  const categories = [...by.values()].sort((a, b) => categoryRank(a.category as TaskCategory) - categoryRank(b.category as TaskCategory));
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

const PACE_WORD = { measured: "measured", scaled: "from all finished tasks", default: "default, no history" } as const;

/** "S ~12 min (measured, 8 tasks), M …", for the connector's text. */
export function paceText(pace: Record<WorkSize, SizePace>): string {
  return WORK_SIZES.map((s) => `${s} ${minutesText(Math.round(pace[s].minutes))} (${PACE_WORD[pace[s].basis]}${pace[s].basis === "measured" ? `, ${pace[s].samples} tasks` : ""})`).join(", ");
}

/** "tasks 3 ~1 h (measured) + 5 items by size (S 1 / M 3 / L 1) ~3 h", English. */
export function rowParts(r: Pick<WorkRow, "tasks" | "taskMinutes" | "items" | "itemMinutes" | "waiting">): string {
  const n = r.items.S + r.items.M + r.items.L;
  return [
    r.tasks ? `${r.tasks} task(s) ${minutesText(r.taskMinutes)} measured` : "",
    n ? `${n} item(s) with no task ${minutesText(r.itemMinutes)} by size (S ${r.items.S}, M ${r.items.M}, L ${r.items.L})` : "",
    r.waiting ? `waiting for you: ${r.waiting} (not in the time)` : "",
  ].filter(Boolean).join(" + ");
}

/** The rollup as the `kesher_tasks` answer says it. */
export function rollupText(x: WorkRollup, set: readonly TaskCategory[] = []): string {
  const name = (c: string): string => (Object.hasOwn(TASK_CATEGORY_NAMES, c) ? `${TITLE_NUMBERS[c as TaskCategory] ?? c} ${TASK_CATEGORY_NAMES[c as TaskCategory].en}`.replace(/^([a-z]+) \1$/, "$1") : c);
  const picked = sumRows(x.categories.filter((r) => (set as readonly string[]).includes(r.category)), 0);
  const chosen = set.length ? ` Selected set (${set.map(name).join(" + ")}): ${minutesText(picked.estMinutes)} = ${rowParts(picked) || "nothing to time"}.` : "";
  const rows = x.categories.map((r) => `${name(r.category)}: ${minutesText(r.estMinutes)} = ${rowParts(r) || "nothing to time"}`).join("; ");
  return `${chosen} Time left by category (agent time, one at a time): ${rows}. Total ${minutesText(x.total.estMinutes)} = ${rowParts(x.total)}. Per size: ${paceText(x.pace)}; ${x.unmarked} item(s) with no size mark count as ${DEFAULT_ITEM_SIZE}.`;
}
