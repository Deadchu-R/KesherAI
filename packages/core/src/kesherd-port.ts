/**
 * The app's routes that kesherd can answer too (docs/KESHERD.md, "A moved route"). With `kesherd.enabled` on and
 * kesherd running, the route asks kesherd for the same path and passes its answer on. Off (the default), not running,
 * too old, too slow or any answer but 200: the route answers itself as before.
 */
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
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
  /** What the route told the app's open pages (its `x-kesher-events` header), in order. */
  onEvent?: (name: string, data: unknown) => void;
}

/** A request with a body: the change routes and the runs. Without it the request is a GET. */
export interface KesherdRequest {
  method: "PUT" | "POST" | "DELETE";
  /** Sent as JSON. */
  body: unknown;
}

/** A moved route's answer from kesherd for this path and query; undefined when the app must answer itself. */
export type KesherdRead = (url: string) => Promise<string | undefined>;

/**
 * Sends kesherd's answer of a read route, when it gives one. Call it only after the route's own checks.
 *
 * It says so with a boolean, never with the reply: a sent reply is a thenable, so awaiting it gives undefined.
 *
 * @param read - How to ask (none: never).
 * @param url - The request's path and query.
 * @param reply - The request's reply.
 * @returns True when the reply is sent; false when the route must answer itself.
 */
export async function sendFromKesherd(read: KesherdRead | undefined, url: string, reply: FastifyReply): Promise<boolean> {
  const text = await read?.(url);
  if (text === undefined) return false;
  reply.type("application/json; charset=utf-8").send(text);
  return true;
}

/**
 * A route's answer: kesherd's when it was sent, else the route's own.
 *
 * @param handled - What {@link sendFromKesherd} or a {@link KesherdSend} said.
 * @param reply - The request's reply.
 * @param own - The route's own work; not run when kesherd answered.
 * @returns What the route returns.
 */
export async function kesherdOr<T>(handled: Promise<boolean>, reply: FastifyReply, own: () => T): Promise<FastifyReply | Awaited<T>> {
  return (await handled) ? reply : await own();
}

/** Asks kesherd; a 200 with its body still to be read, else undefined. `done` ends the time limit. */
async function ask(path: string, dataDir: string, o: KesherdPortOptions, headers: Record<string, string>, send?: KesherdRequest): Promise<{ response: Response; done: () => void } | undefined> {
  if (!o.enabled) return undefined;
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), o.timeoutMs ?? 5000);
  const done = () => clearTimeout(timer);
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return void done();
    const url = new URL(`${target.url}${path}`);
    // fetch folds `.` and `..` segments (also written as %2e): that would be another route.
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path.split("?")[0]) return void done();
    const named = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(v)]));
    const sent = { ...named, authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir), ...(send ? { "content-type": "application/json" } : {}) };
    const response = await (o.fetch ?? fetch)(url, { headers: sent, ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}), signal: limit.signal });
    if (response.status !== 200) {
      await response.body?.cancel();
      return void done();
    }
    tell(response.headers.get("x-kesher-events"), o.onEvent);
    return { response, done };
  } catch {
    return void done();
  }
}

/** Passes on the events of an answer; a header that cannot be read is dropped (the answer itself still counts). */
function tell(header: string | null, onEvent: KesherdPortOptions["onEvent"]): void {
  if (!header || !onEvent) return;
  try {
    for (const [name, data] of JSON.parse(decodeURIComponent(header)) as Array<[string, unknown]>) onEvent(name, data);
  } catch {
    /* not kesherd's form */
  }
}

/**
 * A route's answer from kesherd. Call it only after the app's own checks of the caller: kesherd knows none of them.
 *
 * @param path - The request's path and query, as it arrived.
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs.
 * @param headers - What the route sends with it (values as they are; they are percent-encoded here).
 * @param send - The method and body, for a request that is not a GET.
 * @returns The JSON text of a 200; undefined when the app must answer itself.
 */
export async function askKesherdRoute(path: string, dataDir: string, o: KesherdPortOptions, headers: Record<string, string> = {}, send?: KesherdRequest): Promise<string | undefined> {
  const a = await ask(path, dataDir, o, headers, send);
  if (!a) return undefined;
  try {
    return await a.response.text();
  } catch {
    return undefined;
  } finally {
    a.done();
  }
}

/** An answer of kesherd as bytes. */
export interface KesherdBytes {
  type: string;
  length: number;
  disposition?: string;
  body: Readable;
}

/**
 * {@link askKesherdRoute} for an answer of bytes: passed on as they arrive, so a big file is not held in memory. The
 * time limit is for the answer's start.
 *
 * @param path - The request's path and query, as it arrived.
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs.
 * @param headers - What the route sends with it.
 * @returns The bytes of a 200; undefined when the app must answer itself.
 */
export async function askKesherdBytes(path: string, dataDir: string, o: KesherdPortOptions, headers: Record<string, string> = {}): Promise<KesherdBytes | undefined> {
  const a = await ask(path, dataDir, o, headers);
  if (!a) return undefined;
  a.done();
  const type = a.response.headers.get("content-type");
  const length = Number(a.response.headers.get("content-length") ?? NaN);
  if (!type || !Number.isSafeInteger(length) || !a.response.body) {
    await a.response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const disposition = a.response.headers.get("content-disposition");
  return { type, length, ...(disposition ? { disposition } : {}), body: Readable.fromWeb(a.response.body as ReadableStream) };
}

/** The services a route asks kesherd with. */
/** What a request to kesherd needs of the services. */
export type KesherdServices = Pick<KesherServices, "config" | "paths" | "kesherd">;

const options = (s: KesherdServices): KesherdPortOptions => ({ enabled: true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) });

/** For a store kesherd can own (owned-file.ts): where kesherd is, asked at each write; undefined while it is off. */
export const kesherdStoreSource = (s: KesherdServices): (() => KesherdPortOptions | undefined) => () => (s.config?.kesherd?.enabled === true ? options(s) : undefined);

/** Sends a route's bytes from kesherd, when it gives them; false when the route must answer itself. */
export type KesherdSend = (url: string, reply: FastifyReply, headers?: Record<string, string>, timeoutMs?: number) => Promise<boolean>;

/**
 * {@link askKesherdBytes} with the app's own settings, sent as the request's answer. Call it only after the route's own
 * checks.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns The sender.
 */
export function kesherdSender(s: KesherdServices): KesherdSend {
  return async (url, reply, headers, timeoutMs) => {
    if (s.config?.kesherd?.enabled !== true) return false;
    const a = await askKesherdBytes(url, s.paths.root, { ...options(s), ...(timeoutMs ? { timeoutMs } : {}) }, headers);
    if (!a) return false;
    if (a.disposition) reply.header("content-disposition", a.disposition);
    reply.header("content-type", a.type).header("content-length", a.length).send(a.body);
    return true;
  };
}

/**
 * {@link askKesherdRoute} with the app's own settings, for a route that has the services. As there: call it only after
 * the app's own checks of the caller.
 *
 * @param path - The request's path and query, as it arrived.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param headers - What the route sends with it.
 * @param send - The method and body, for a request that is not a GET.
 * @returns The JSON text of a 200; undefined when the app must answer itself.
 */
export async function askKesherdFor(path: string, s: KesherdServices, headers?: Record<string, string>, send?: KesherdRequest, timeoutMs?: number): Promise<string | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  return askKesherdRoute(path, s.paths.root, { ...options(s), ...(timeoutMs ? { timeoutMs } : {}) }, headers, send);
}

/** kesherd's own answer to a request it may refuse: the status the app would send, and the JSON text. */
export interface KesherdRefusal {
  status: 200 | 400 | 409;
  body: string;
}

/** A request for {@link askKesherdRefusal}: the method, the body as sent and its `Content-Type`. */
export interface KesherdRawRequest {
  method: "PUT" | "POST";
  body: string | Buffer;
  contentType: string;
}

/**
 * Asks kesherd for a route whose refusals (400, 409) are answers too (docs/KESHERD.md, K77). Nothing is written or
 * started by these routes in kesherd. Call it only after the app's own checks of the caller.
 *
 * @param path - The request's path.
 * @param s - The services; kesherd off means no request.
 * @param send - The request as it came.
 * @returns kesherd's 200, 400 or 409; undefined (503 "left to the app", any other status, no answer) when the app must answer itself.
 */
export async function askKesherdRefusal(path: string, s: KesherdServices, send: KesherdRawRequest): Promise<KesherdRefusal | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const o = options(s);
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), o.timeoutMs ?? 5000);
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const url = new URL(`${target.url}${path}`);
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path) return undefined;
    const headers = { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(s.paths.root), "content-type": send.contentType };
    const r = await (o.fetch ?? fetch)(url, { method: send.method, headers, body: typeof send.body === "string" ? send.body : new Uint8Array(send.body), signal: limit.signal });
    if (r.status === 200 || r.status === 400 || r.status === 409) return { status: r.status, body: await r.text() };
    await r.body?.cancel();
    return undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends kesherd's refusal (or answer) when it gave one.
 *
 * @param asked - What {@link askKesherdRefusal} said.
 * @param reply - The request's reply.
 * @returns True when the reply is sent; false when the route must answer itself.
 */
export function sendRefusal(asked: KesherdRefusal | undefined, reply: FastifyReply): boolean {
  if (!asked) return false;
  reply.code(asked.status).type("application/json; charset=utf-8").send(asked.body);
  return true;
}

/**
 * A JSON route's kesherd answer, sent when there is one ({@link askKesherdRefusal} with the parsed body as JSON).
 *
 * @param s - The services.
 * @param req - The request (its path and parsed body).
 * @param reply - The request's reply.
 * @returns True when the reply is sent; false when the route must answer itself.
 */
export async function sendJsonRefusal(s: KesherdServices, req: { url: string; method: string; body?: unknown }, reply: FastifyReply): Promise<boolean> {
  const path = req.url.split("?")[0] ?? req.url;
  return sendRefusal(await askKesherdRefusal(path, s, { method: req.method === "PUT" ? "PUT" : "POST", body: JSON.stringify(req.body ?? null), contentType: "application/json" }), reply);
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
