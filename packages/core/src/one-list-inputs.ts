import { workListLines, type InboxTaskView, type OneListItem, type OneListTask } from "@kesher/shared";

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
