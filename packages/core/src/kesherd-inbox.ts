/**
 * The task inbox's queue file through kesherd (docs/KESHERD.md, "The task inbox: reads only"): the log lines, and the two
 * field edits that touch nothing but the file. kesherd edits under the file's lock, as every save of the runner
 * (inbox-queue-store.ts) does, and the runner takes the change at its next look.
 */
import { isTaskCategory, type InboxTaskView } from "@kesher/shared";
import { askKesherdFor, askKesherdRoute, type KesherdPortOptions, type KesherdServices } from "./kesherd-port.js";

/**
 * A task's category, or "only this executor" on, written by kesherd (`setCategory` and `setOnlyThis` of inbox-runner.ts).
 * The other edits stay with the runner: they look for tasks to move or need what it holds. After an answer the caller lets
 * the runner take the change (and, for a category, work the line order out again).
 * Sending it again is safe (the same values), so the app makes the edit itself after any answer but a 200.
 *
 * @param id - The task.
 * @param edit - The category, or `{ on: true }`.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns The task as written; undefined when the app must make the edit itself.
 */
export async function askKesherdInboxEdit(id: string, edit: { category: string } | { on: boolean }, s: KesherdServices): Promise<InboxTaskView | undefined> {
  // "Only this" off: the runner then moves tasks. A cleared category is its keyword guess.
  if ("on" in edit ? !edit.on : !isTaskCategory(edit.category)) return undefined;
  const path = `/store/task-inbox/tasks/${encodeURIComponent(id)}/${"on" in edit ? "only-this" : "category"}`;
  const body = await askKesherdFor(path, s, undefined, { method: "POST", body: edit });
  if (body === undefined) return undefined;
  try {
    return (JSON.parse(body) as { task?: InboxTaskView }).task;
  } catch {
    return undefined;
  }
}

/**
 * The inbox's log lines (`inboxRunLines` of log-reader.ts), so the app does not parse the whole queue file for them.
 *
 * @param dataDir - The app's data folder (the file is `task-inbox.json` in it).
 * @param o - Whether and where kesherd runs.
 * @returns The lines; undefined when the app must read the file itself.
 */
export async function askKesherdInboxLines(dataDir: string, o: KesherdPortOptions): Promise<string[] | undefined> {
  const body = await askKesherdRoute("/store/task-inbox/log-lines", dataDir, o);
  if (body === undefined) return undefined;
  try {
    const { lines } = JSON.parse(body) as { lines?: unknown };
    return Array.isArray(lines) && lines.every((l) => typeof l === "string") ? (lines as string[]) : undefined;
  } catch {
    return undefined;
  }
}
