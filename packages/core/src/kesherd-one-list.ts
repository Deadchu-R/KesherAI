/**
 * The "one list" report and drafts from kesherd (docs/KESHERD.md, "one list"; `port/one_list.rs`): matching a long work
 * list against a full board held the app's event loop for about half a second. The app reads the inbox and the list and
 * sends both; undefined (off, not running, a list over kesherd's body limit, any other answer) means the app works it
 * out itself with the functions of `@kesher/shared`.
 */
import type { OneListReport, OneListTask, SyncTask, TaskCategory, WorkListDraft } from "@kesher/shared";
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";

/** The words of a task's text that hold a work-list item id: all the matching can see of that text. */
const idWords = (text: string): string => (text.match(/[\w-]+/g) ?? []).filter((w) => /w-[0-9a-z]{11}/.test(w)).join(" ");

async function ask(what: "report" | "drafts", s: KesherdServices, list: string, tasks: unknown[]): Promise<unknown> {
  const text = await askKesherdFor(`/api/task-inbox/one-list/${what}`, s, {}, { method: "POST", body: { list, tasks } });
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** kesherd's report as it comes: tasks are named by their place in the list sent. */
interface Placed {
  itemsWithoutTask: OneListReport["itemsWithoutTask"];
  tasksWithoutCategory: number[];
  outOfOrder: Array<{ task: number; category: TaskCategory; waitingCategory: TaskCategory }>;
  tasksNotInWorkList: number[];
}

/**
 * `oneListReport(oneListItemsOf(list), tasks, list)` from kesherd.
 *
 * @param s - The services.
 * @param list - The text of `docs/WORK_LIST.md`.
 * @param tasks - The board's tasks in the report's shape.
 * @returns The report, with these task objects; undefined when the app must work it out.
 */
export async function reportFromKesherd(s: KesherdServices, list: string, tasks: readonly OneListTask[]): Promise<OneListReport | undefined> {
  const slim = tasks.map((t) => ({ id: t.id, title: t.title ?? "", notes: idWords(t.notes ?? ""), status: t.status, category: t.category }));
  const r = (await ask("report", s, list, slim)) as Placed | undefined;
  if (!r) return undefined;
  return {
    itemsWithoutTask: r.itemsWithoutTask,
    tasksWithoutCategory: r.tasksWithoutCategory.map((n) => tasks[n]!),
    outOfOrder: r.outOfOrder.map((o) => ({ ...o, task: tasks[o.task]! })),
    tasksNotInWorkList: r.tasksNotInWorkList.map((n) => tasks[n]!),
  };
}

/**
 * `workListDrafts(list, tasks)` from kesherd.
 *
 * @param s - The services.
 * @param list - The text of `docs/WORK_LIST.md`.
 * @param tasks - The board's tasks.
 * @returns The drafts; undefined when the app must work them out.
 */
export async function draftsFromKesherd(s: KesherdServices, list: string, tasks: readonly SyncTask[]): Promise<WorkListDraft[] | undefined> {
  const slim = tasks.map((t) => ({ id: t.id, title: t.title ?? "", notes: idWords([t.goal, t.note, t.notes].filter(Boolean).join("\n")) }));
  return (await ask("drafts", s, list, slim)) as WorkListDraft[] | undefined;
}
