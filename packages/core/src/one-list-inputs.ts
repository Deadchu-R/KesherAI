import { namesWorkItem, workItemLineOf, workListLines, type InboxTaskView, type OneListItem, type OneListTask, type WorkListItem } from "@kesher/shared";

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
