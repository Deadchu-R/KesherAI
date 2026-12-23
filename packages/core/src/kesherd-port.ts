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

/** What kesherd said to a store request: its answer (200 done, 409 refused), or that nothing was written. */
export type KesherdStoreAnswer = { status: 200 | 409; body: string } | undefined;

/**
 * A request to a store kesherd owns (docs/KESHERD.md, "D2"). Call it only after the app's own checks.
 *
 * @param method - `GET` reads; the others write.
 * @param path - `/store/…`, already encoded.
 * @param body - The JSON to send with a `POST`.
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs.
 * @returns kesherd's answer; undefined when the app must do it itself (nothing was written).
 * @throws Error when a write may or may not have happened: the app must not write it too.
 */
export async function askKesherdStore(method: "GET" | "POST" | "DELETE", path: string, body: unknown, dataDir: string, o: KesherdPortOptions): Promise<KesherdStoreAnswer> {
  if (!o.enabled) return undefined;
  let url: URL;
  let token: string;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    url = new URL(`${target.url}${path}`);
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path) return undefined;
    token = target.token;
  } catch {
    return undefined;
  }
  try {
    const r = await (o.fetch ?? fetch)(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "x-kesher-data": encodeURIComponent(dataDir), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
    });
    if (r.status === 200 || r.status === 409) return { status: r.status, body: await r.text() };
    await r.body?.cancel();
    return undefined;
  } catch (e) {
    // Nobody listened: the request never left.
    if (method === "GET" || (e as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") return undefined;
    throw new Error("kesherd did not answer, so it is not known whether the change was saved. Check the list and try again.");
  }
}
