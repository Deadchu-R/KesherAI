/**
 * The app's routes that kesherd can answer too (docs/KESHERD.md, "A moved route"). With `kesherd.enabled` on and
 * kesherd running, the route asks kesherd for the same path and passes its answer on. Off (the default), not running,
 * too old, too slow or any answer but 200: the route answers itself as before.
 */
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdPortOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 5 s). */
  timeoutMs?: number;
}

/**
 * A route's answer from kesherd. Call it only after the app's own checks of the caller: kesherd knows none of them.
 *
 * @param path - The request's path and query, as it arrived.
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs.
 * @returns The JSON text of a 200; undefined when the app must answer itself.
 */
export async function askKesherdRoute(path: string, dataDir: string, o: KesherdPortOptions): Promise<string | undefined> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const url = new URL(`${target.url}${path}`);
    // fetch folds `.` and `..` segments (also written as %2e): that would be another route.
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path.split("?")[0]) return undefined;
    const r = await (o.fetch ?? fetch)(url, { headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir) }, signal: AbortSignal.timeout(o.timeoutMs ?? 5000) });
    if (r.status !== 200) {
      await r.body?.cancel();
      return undefined;
    }
    return await r.text();
  } catch {
    return undefined;
  }
}
