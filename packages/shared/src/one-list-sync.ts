/**
 * "One list" sync (WORK_LIST category 0a): what the board changes in `docs/WORK_LIST.md`. Pure (no I/O): the caller
 * reads and writes the file (`tools/sync-worklist.mjs`).
 */
import { namesTaskId } from "./one-list-report.js";
import { categoryRank, isTaskCategory, TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";
import { workListLines, type WorkListItem } from "./work-list.js";

/** A board task, as much as the marks need. */
export interface SyncTask {
  id: string;
  status: string;
  goal?: string;
  note?: string;
  notes?: string;
  title?: string;
  /** The task's work is on main (research reports that KesherAI merged itself). */
  merged?: string;
}

/** One change to the work list. */
export interface WorkListMark {
  /** The item's id (`w-…`). */
  itemId: string;
  /** The tasks that ended done for it. */
  taskIds: string[];
  to: "✅" | "🟨";
  /** The item's line (0-based). */
  line: number;
}

/** Whether the text names the item's id (`w-abc` does not count for `w-abc-2`). */
export function namesItem(text: string, itemId: string): boolean {
  return new RegExp(`(?<![\\w-])${itemId}(?![\\w-])`).test(text);
}

const textOf = (t: SyncTask): string => [t.goal, t.note, t.notes].filter(Boolean).join("\n");

/** A work-list item id as a task's text writes it. */
export const ITEM_ID = /(?<![\w-])w-[0-9a-z]{11}(?:-\d+)?(?![\w-])/g;
const MARK_OF: Record<WorkListItem["status"], string> = { done: "✅", doing: "🟨", next: "⬜", roee: "👤", paused: "⏸" };

/** Whether the task's text names any work-list item. */
export function namesWorkItem(t: Pick<SyncTask, "goal" | "note" | "notes">): boolean {
  return textOf(t as SyncTask).search(ITEM_ID) >= 0;
}

/**
 * The line a task card shows for its work-list item: the item's mark and its first sentence. Only an id the task's text
 * names counts (no guessing by title).
 *
 * @param t - The task.
 * @param items - The work list's items.
 * @returns "⬜ Title", or undefined when the task names no item that is still in the list.
 */
export function workItemLineOf(t: Pick<SyncTask, "goal" | "note" | "notes">, items: readonly WorkListItem[]): string | undefined {
  for (const [id] of textOf(t as SyncTask).matchAll(ITEM_ID)) {
    const item = items.find((i) => i.id === id);
    if (item) return `${MARK_OF[item.status]} ${item.title}`;
  }
  return undefined;
}

/**
 * Marks the items whose tasks ended done. A task belongs to an item only when its text names the item's id (no
 * guessing by title). The mark is ✅ only when every task of the item is done and on main; otherwise 🟨 (built, still to
 * be checked). Items already ✅, waiting for the owner (👤) or paused (⏸) are not touched, and a task the list already
 * names is not added again (so running it twice changes nothing).
 *
 * @param markdown - The contents of `docs/WORK_LIST.md`.
 * @param tasks - The board's tasks.
 * @param when - `date` (`DD.MM`) and, when the work is in a build, its `release` number.
 * @returns The new text and what changed.
 */
export function markWorkList(markdown: string, tasks: readonly SyncTask[], when: { date: string; release?: string }): { text: string; marks: WorkListMark[] } {
  const lines = markdown.split("\n");
  const marks: WorkListMark[] = [];
  for (const item of workListLines(markdown, { partial: true })) {
    if (item.status !== "next" && item.status !== "doing") continue;
    const own = tasks.filter((t) => namesItem(textOf(t), item.id));
    const fresh = own.filter((t) => t.status === "done" && !namesTaskId(markdown, t.id));
    if (!fresh.length) continue;
    const to = own.every((t) => t.status === "done" && t.merged) ? "✅" : "🟨";
    const taskIds = fresh.map((t) => t.id);
    const [body, cr] = lines[item.line]!.endsWith("\r") ? [lines[item.line]!.slice(0, -1), "\r"] : [lines[item.line]!, ""];
    const shipped = when.release ? `release ${when.release}` : "not released";
    lines[item.line] = `${body.replace(/(✅|🔨|⬜|🟨)️?/u, to)} (${to} ${when.date}: done by ${taskIds.join(", ")}; ${shipped})${cr}`;
    marks.push({ itemId: item.id, taskIds, to, line: item.line });
  }
  return { text: lines.join("\n"), marks };
}

/** A board task that an open work-list item still lacks. */
export interface WorkListDraft {
  itemId: string;
  category: TaskCategory;
  /** `0a – אוטונומיה: <name>`, so the board reads the category from the title. */
  title: string;
  /** The item's text, ending with the line that ties the task to it. */
  goal: string;
}

/** The categories the numbered list writes as numbers; the word ids are written back as theirs in a title. */
export const TITLE_NUMBERS: Partial<Record<TaskCategory, string>> = { engines: "11", models: "12", editors: "13", study: "14", platform: "15", redesign: "16", future: "17" };
const CAT = "(0a2|0a|0b|0c|1[0-7]|[1-9])(?![\\w.])";
/** Items only the owner or a device can do: no task for them. */
export const NEEDS_PERSON = /👤|check(?:ed)? on (?:the |a )?(?:pc|phone|device|mac)|on a (?:real )?device|not (?:run|checked) on the pc|roee'?s (?:choice|decision)|needs (?:roee|a mac|a device|an? [\w-]+ account)|waits on an? [\w-]+ account|store release/i;
/** A task id: an item that names one is already on the board (or was). */
const HAS_TASK = /(?<![\w-])[rs]-\d{8}-\d+/;

/** The category an item names (`cat 0a …` in its first line), else the number of its section heading. */
export function itemCategory(title: string, section: string): TaskCategory | undefined {
  const m = new RegExp(`\\bcat\\s+${CAT}`, "i").exec(title) ?? new RegExp(`^\\s*(?:backlog\\s+)?${CAT}`, "i").exec(section);
  if (!m) return undefined;
  const raw = m[1]!.toLowerCase();
  const id = raw === "0a2" ? "0a" : (Object.entries(TITLE_NUMBERS).find(([, n]) => n === raw)?.[0] ?? raw);
  return isTaskCategory(id) ? id : undefined;
}

/** The category names a list line may write after its number (some are two words). */
const CATEGORY_WORDS = Object.values(TASK_CATEGORY_NAMES).map((n) => n.he).join("|");

/** The item's name without its date and category prefix, cut to fit a task title. */
export function itemName(title: string): string {
  return title
    .replace(/^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?\s+/, "")
    .replace(new RegExp(`^cat\\s+${CAT}(?:\\s+[–-]\\s+(?:${CATEGORY_WORDS}|[^\\s:·,;]+))?[\\s:·,;–-]*`, "i"), "")
    .slice(0, 150)
    .trim();
}

/**
 * The board tasks that are missing for the work list: one per open (⬜) item that has a category and no task. Left out:
 * items only the owner or a device can do, items that already name a task id, and items a task points to by id or by
 * name. 🔨 and 🟨 items are left out too: someone is on them, or they wait to be checked.
 *
 * @param markdown - The contents of `docs/WORK_LIST.md`.
 * @param tasks - The board's tasks.
 * @returns The drafts, in category order and then list order.
 */
export function workListDrafts(markdown: string, tasks: readonly SyncTask[]): WorkListDraft[] {
  const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
  const out: WorkListDraft[] = [];
  for (const item of workListLines(markdown)) {
    if (item.status !== "next" || NEEDS_PERSON.test(item.text) || HAS_TASK.test(item.text)) continue;
    const category = itemCategory(item.title, item.section);
    const name = itemName(item.title);
    if (!category || name.length < 8) continue;
    if (tasks.some((t) => namesItem(textOf(t), item.id) || norm(t.title ?? "").includes(norm(name)))) continue;
    const number = TITLE_NUMBERS[category] ?? category;
    out.push({ itemId: item.id, category, title: `${number} – ${TASK_CATEGORY_NAMES[category].he}: ${name}`, goal: `${item.text}\n\nWORK_LIST item: ${item.id} (docs/WORK_LIST.md, "${item.section}")` });
  }
  return out.sort((a, b) => categoryRank(a.category) - categoryRank(b.category));
}
