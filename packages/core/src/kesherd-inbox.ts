/**
 * Reads of the task inbox's queue file from kesherd (docs/KESHERD.md, "The task inbox: reads only"). Reads only: the
 * runner (inbox-runner.ts) keeps the queue in memory and writes the whole file from it, so nothing else may write it.
 */
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";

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
