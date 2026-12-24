import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/**
 * A fetch-only read of a public list, done by kesherd (port/web_reads.rs: it asks only the addresses listed there).
 * Undefined when the app must fetch it itself: kesherd is off, the address is not listed, or the answer was not a 2xx
 * JSON. So a caller writes `(await web?.(url, init)) ?? (await fetch(url, init))`.
 */
export type KesherdWeb = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response | undefined>;

/**
 * The reader with the app's own settings. A bearer token of `init` is passed to kesherd for this one call (loopback
 * only); its other headers are kesherd's own.
 *
 * @param s - Settings, data folder, the desktop app's kesherd.
 * @returns The reader.
 */
export function kesherdWeb(s: Pick<KesherServices, "config" | "paths" | "kesherd">): KesherdWeb {
  return async (url, init) => {
    const token = /^Bearer (.+)$/.exec(init?.headers?.authorization ?? "")?.[1];
    const text = await askKesherdFor(`/api/web-read?url=${encodeURIComponent(url)}`, s, token ? { "x-kesher-web-token": token } : undefined, undefined, 12_000);
    return text === undefined ? undefined : new Response(text, { headers: { "content-type": "application/json" } });
  };
}
