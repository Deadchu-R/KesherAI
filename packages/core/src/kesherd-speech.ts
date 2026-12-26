/**
 * The speech routes' side of kesherd's refusals (K77, `port/speech.rs`): a request the app would refuse with a 400 or a
 * 409 is put to kesherd first. Only those two statuses are taken (a 200 or a 503 "declined" is the app's to answer),
 * so the status and body are the ones the app would send. Off, not running, too slow or any other answer: undefined,
 * and the route answers itself as before. Nothing is written by kesherd for these routes, so a failed ask is safe.
 */
import type { FastifyReply } from "fastify";
import { isLoopbackUrl, pickKesherd } from "./kesherd-probe.js";
import { kesherdStoreSource, type KesherdPortOptions, type KesherdServices } from "./kesherd-port.js";

/** What kesherd refused with. */
export interface KesherdRefusal {
  status: 400 | 409;
  /** JSON text. */
  body: string;
}

/**
 * Asks kesherd whether it refuses this request.
 *
 * @param method - The request's method.
 * @param path - The route's path (no query).
 * @param contentType - The request's `content-type`.
 * @param body - The request's body, as it arrived.
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs.
 * @returns The refusal; undefined when the app must answer itself.
 */
export async function askKesherdRefusal(method: "PUT" | "POST", path: string, contentType: string, body: string | Buffer, dataDir: string, o: KesherdPortOptions): Promise<KesherdRefusal | undefined> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const url = new URL(`${target.url}${path}`);
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path) return undefined;
    const r = await (o.fetch ?? fetch)(url, {
      method,
      headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir), "content-type": contentType },
      body: typeof body === "string" ? body : new Uint8Array(body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
    });
    if (r.status === 400 || r.status === 409) return { status: r.status, body: await r.text() };
    await r.body?.cancel();
    return undefined;
  } catch {
    return undefined;
  }
}

/** Asks kesherd about a route's request, with the app's own settings. */
export type KesherdRefuser = (method: "PUT" | "POST", path: string, contentType: string, body: string | Buffer) => Promise<KesherdRefusal | undefined>;

/**
 * {@link askKesherdRefusal} with the app's settings (`kesherd.enabled`, its data folder).
 *
 * @param s - The services.
 * @returns The asker.
 */
export function kesherdRefuser(s: KesherdServices): KesherdRefuser {
  const source = kesherdStoreSource(s);
  return async (method, path, contentType, body) => {
    const o = source();
    return o ? askKesherdRefusal(method, path, contentType, body, s.paths.root, o) : undefined;
  };
}

/**
 * Sends kesherd's refusal as the reply.
 *
 * @param refusal - What {@link KesherdRefuser} gave.
 * @param reply - The request's reply.
 * @returns True when the reply is sent; false when the route must answer itself.
 */
export function sendRefusal(refusal: KesherdRefusal | undefined, reply: FastifyReply): boolean {
  if (!refusal) return false;
  reply.code(refusal.status).type("application/json; charset=utf-8").send(refusal.body);
  return true;
}
