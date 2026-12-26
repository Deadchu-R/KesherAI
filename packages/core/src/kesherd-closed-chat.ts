/**
 * A saved chat (one that is not open, or an export), read by kesherd (port/closed_chat.rs) so a big file is not parsed on the app's event loop.
 * Only for big files: kesherd's answer takes longer than the app's own parse (measured 24.12, 10 MB of chat: 225 ms
 * against a 75 ms stall; 2.5 MB: 87 ms against 12 ms), so for a small chat there is nothing to gain.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { RunSteps } from "@kesher/shared";
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/** The smallest chat file (on disk, mostly gzipped) kesherd is asked about. */
export const CLOSED_CHAT_MIN_BYTES = 1024 * 1024;

/**
 * kesherd's answer about a saved chat. Call it only after the app's own checks, and only when the app would answer from
 * the chat's file (no events in memory, or an export).
 *
 * @param path - The moved route's path.
 * @param id - The chat.
 * @param s - The services.
 * @param ask - How to ask (a fake in tests).
 * @param headers - What only the app knows.
 * @returns The JSON text; undefined when the app must read the chat itself.
 */
export async function askClosedChat(path: string, id: string, s: Pick<KesherServices, "config" | "paths" | "kesherd"> & { library?: Pick<KesherServices["library"], "hasUnsaved"> }, ask: typeof askKesherdFor = askKesherdFor, headers?: Record<string, string>): Promise<string | undefined> {
  // A change kesherd did not confirm is in a side file only the app reads.
  if (s.config?.kesherd?.enabled !== true || !/^[\w-]+$/.test(id) || s.library?.hasUnsaved(id)) return undefined;
  const size = await stat(join(s.paths.library, "conversations", `${id}.json`)).then((f) => f.size, () => 0);
  return size < CLOSED_CHAT_MIN_BYTES ? undefined : ask(path, s, headers);
}

/**
 * A closed run chat's step count from kesherd (port/companion.rs), on {@link askClosedChat}'s terms.
 *
 * @param id - The run's chat.
 * @param s - The services.
 * @param ask - How to ask (a fake in tests).
 * @returns The count (no `steps`: the agent wrote no list); undefined when the app must read the chat itself.
 */
export async function askRunSteps(id: string, s: Parameters<typeof askClosedChat>[2], ask: typeof askKesherdFor = askKesherdFor): Promise<{ steps?: RunSteps } | undefined> {
  const text = await askClosedChat(`/api/runs/${encodeURIComponent(id)}/steps`, id, s, ask);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as { steps?: RunSteps };
  } catch {
    return undefined;
  }
}
