/**
 * The app's routes that kesherd can answer too (docs/KESHERD.md, "A moved route"). With `kesherd.enabled` on and
 * kesherd running, the route asks kesherd for the same path and passes its answer on. Off (the default), not running,
 * too old, too slow or any answer but 200: the route answers itself as before.
 */
import type { FastifyReply } from "fastify";
import { isLoopbackUrl, kesherdTarget, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";
import type { KesherServices } from "./services.js";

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

/** A request with a body: the change routes and the runs. Without it the request is a GET. */
export interface KesherdSend {
  method: "PUT" | "POST";
  /** Sent as JSON. */
  body: unknown;
}

/** A moved route's answer from kesherd for this path and query; undefined when the app must answer itself. */
export type KesherdRead = (url: string) => Promise<string | undefined>;

/**
 * Sends kesherd's answer of a read route, when it gives one. Call it only after the route's own checks.
 *
 * @param read - How to ask (none: never).
 * @param url - The request's path and query.
 * @param reply - The request's reply.
 * @returns The sent reply, or undefined when the route must answer itself.
 */
export async function sendFromKesherd(read: KesherdRead | undefined, url: string, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const text = await read?.(url);
  return text === undefined ? undefined : reply.type("application/json; charset=utf-8").send(text);
}

/**
 * A route's answer from kesherd. Call it only after the app's own checks of the caller: kesherd knows none of them.
 *
 * @param path - The request's path and query, as it arrived.
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs.
 * @param send - The method and body, for a request that is not a GET.
 * @returns The JSON text of a 200; undefined when the app must answer itself.
 */
export async function askKesherdRoute(path: string, dataDir: string, o: KesherdPortOptions, send?: KesherdSend): Promise<string | undefined> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const url = new URL(`${target.url}${path}`);
    // fetch folds `.` and `..` segments (also written as %2e): that would be another route.
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path.split("?")[0]) return undefined;
    const headers = { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir), ...(send ? { "content-type": "application/json" } : {}) };
    const r = await (o.fetch ?? fetch)(url, { headers, ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}), signal: AbortSignal.timeout(o.timeoutMs ?? 5000) });
    if (r.status !== 200) {
      await r.body?.cancel();
      return undefined;
    }
    return await r.text();
  } catch {
    return undefined;
  }
}

/**
 * {@link askKesherdRoute} with the app's own settings, for a route that has the services. As there: call it only after
 * the app's own checks of the caller.
 *
 * @param path - The request's path and query, as it arrived.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param send - The method and body, for a request that is not a GET.
 * @returns The JSON text of a 200; undefined when the app must answer itself.
 */
export async function askKesherdFor(path: string, s: Pick<KesherServices, "config" | "paths" | "kesherd">, send?: KesherdSend): Promise<string | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  return askKesherdRoute(path, s.paths.root, { enabled: true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) }, send);
}
