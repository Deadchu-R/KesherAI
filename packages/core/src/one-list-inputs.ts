import { isRealRun, namesWorkItem, openWorkItems, sizePace, type OpenWorkItem, type RollupTask, type SizePace, type WorkSize, workItemLineOf, workListLines, type InboxTaskView, type OneListItem, type OneListTask, type WorkListItem } from "@kesher/shared";
import { OWNER_HELD, taskSize } from "./task-inbox.js";

/** The board's tasks as the report reads them (the saved category, the text where a WORK_LIST anchor may be named). */
export function oneListTasksOf(tasks: readonly InboxTaskView[]): OneListTask[] {
  return tasks.map((t) => ({ id: t.id, title: t.title, notes: [t.goal, t.note].filter(Boolean).join("\n"), status: t.status, category: t.category }));
}

/** WORK_LIST items in the report's shape: the category is the number in the heading ("Backlog 12 – …"), else empty. */
export function oneListItemsOf(markdown: string): OneListItem[] {
  return workListLines(markdown, { partial: true }).map((i) => ({
    id: i.id,
    category: /^\s*(?:backlog\s+)?(0a2|0a|0b|0c|1[0-7]|[1-9])\b/i.exec(i.section)?.[1]?.toLowerCase() ?? "",
    status: i.status === "done" ? "done" : i.status === "doing" ? "partial" : "todo",
    title: i.title,
  }));
}

/**
 * The task cards' work-list line. Never waits: the list is read through git (a fetch), so it is read in the background,
 * only when a task names an item and at most every 10 minutes; until the first read a card has no line.
 *
 * @param read - Reads `docs/WORK_LIST.md`.
 * @returns For the tasks of one answer: each task's line, or undefined.
 */
export function workLineReader(read: () => Promise<string | undefined>, ttlMs = 10 * 60_000, now: () => number = Date.now): (tasks: readonly InboxTaskView[]) => (t: InboxTaskView) => string | undefined {
  let items: WorkListItem[] = [];
  let at: number | undefined;
  let reading = false;
  return (tasks) => {
    if (!reading && (at === undefined || now() - at >= ttlMs) && tasks.some(namesWorkItem)) {
      reading = true;
      void read()
        .then((md) => {
          if (md !== undefined) items = workListLines(md, { partial: true });
        })
        .catch(() => undefined)
        .finally(() => {
          at = now();
          reading = false;
        });
    }
    return (t) => workItemLineOf(t, items);
  };
}

/** The board's tasks as the whole-category rollup reads them. */
export function rollupTasksOf(tasks: readonly InboxTaskView[], runMinutes: ReadonlyMap<string, number>): RollupTask[] {
  return tasks.map((t) => ({ id: t.id, status: t.status, title: t.title, goal: t.goal, ...(t.note ? { note: t.note, waitsForOwner: t.note.startsWith(OWNER_HELD) } : {}), ...(t.category ? { category: t.category } : {}), ...(runMinutes.has(t.id) ? { runMinutes: runMinutes.get(t.id)! } : {}) }));
}

/** The measured time per task size, from the finished tasks' real runs. */
export function paceOf(tasks: readonly InboxTaskView[]): Record<WorkSize, SizePace> {
  return sizePace(tasks.flatMap((t) => {
    if ((t.status !== "done" && t.status !== "partial") || !t.startedAt || !t.endedAt) return [];
    const run = { size: taskSize(t), ms: t.endedAt - t.startedAt, ...(t.steps ? { steps: t.steps } : {}) };
    return isRealRun(run) ? [run] : [];
  }));
}

/**
 * The work list's open items, read and parsed at most every 10 minutes (the read goes through git). `now` never waits:
 * it gives the last items and reads again in the background. `fresh` waits for a read that is due.
 *
 * @param read - Reads `docs/WORK_LIST.md`.
 */
export function workItemsCache(read: () => Promise<string | undefined>, ttlMs = 10 * 60_000, now: () => number = Date.now): { now: () => OpenWorkItem[]; fresh: () => Promise<OpenWorkItem[]> } {
  let items: OpenWorkItem[] = [];
  let text: string | undefined;
  let at: number | undefined;
  let reading: Promise<void> | undefined;
  const refresh = (): Promise<void> | undefined => {
    if (reading || (at !== undefined && now() - at < ttlMs)) return reading;
    reading = read()
      .then((md) => {
        // The same text is not parsed again.
        if (md !== undefined && md !== text) {
          text = md;
          items = openWorkItems(md);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        at = now();
        reading = undefined;
      });
    return reading;
  };
  return {
    now: () => {
      void refresh();
      return items;
    },
    fresh: async () => {
      await refresh();
      return items;
    },
  };
}
