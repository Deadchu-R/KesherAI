/**
 * A chat that is not open, read by kesherd (port/closed_chat.rs) so a big file is not parsed on the app's event loop.
 * Only for big files: kesherd's answer takes longer than the app's own parse (measured 24.12, 10 MB of chat: 225 ms
 * against a 75 ms stall; 2.5 MB: 87 ms against 12 ms), so for a small chat there is nothing to gain.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/** The smallest chat file (on disk, mostly gzipped) kesherd is asked about. */
export const CLOSED_CHAT_MIN_BYTES = 1024 * 1024;

/**
 * kesherd's answer about a saved chat. Call it only after the app's own checks, and only when the chat has no events in
 * memory.
 *
 * @param path - The moved route's path.
 * @param id - The chat.
 * @param s - The services.
 * @param ask - How to ask (a fake in tests).
 * @returns The JSON text; undefined when the app must read the chat itself.
 */
export async function askClosedChat(path: string, id: string, s: Pick<KesherServices, "config" | "paths" | "kesherd">, ask: typeof askKesherdFor = askKesherdFor): Promise<string | undefined> {
  if (s.config?.kesherd?.enabled !== true || !/^[\w-]+$/.test(id)) return undefined;
  const size = await stat(join(s.paths.library, "conversations", `${id}.json`)).then((f) => f.size, () => 0);
  return size < CLOSED_CHAT_MIN_BYTES ? undefined : ask(path, s);
}
