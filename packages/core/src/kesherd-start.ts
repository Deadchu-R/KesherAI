/**
 * Asking kesherd for work that writes files or uses the graphics card: the start of a run (`POST /v1/runs`), or a
 * route that changes something. The app does such work itself only when kesherd surely did none; a lost reply or
 * "already at work" is never a refusal.
 */
import { askKesherdRoute, kesherdAddress, kesherdStoreSource, type KesherdRequest, type KesherdServices } from "./kesherd-port.js";

/**
 * A run's number; `"refused"` when nothing was started (off, nobody listening, kesherd said no); `"busy"` when kesherd
 * has such work at work already; `"lost"` when it is not known whether a run started.
 */
export type KesherdStart = number | "refused" | "busy" | "lost";

/** kesherd's 429 for a full run table: nothing is at work that the app would repeat. Its other 429s are busy. */
const TABLE_FULL = "too many runs are at work";

/** Why the app must not do the work: kesherd is doing it, or may be. */
export class KesherdUnsure extends Error {
  /** For a route that lets it through. */
  readonly statusCode = 409;
}

async function answered(r: Response): Promise<KesherdStart> {
  if (r.status === 409) return "busy";
  const body = (await r.json().catch(() => undefined)) as { run?: unknown; error?: unknown } | undefined;
  if (r.status === 200) return typeof body?.run === "number" ? body.run : "lost";
  if (r.status === 429) return body?.error === TABLE_FULL ? "refused" : "busy";
  // 503: a program or setup this kind of run needs is not there, said before anything starts.
  return r.status >= 500 && r.status !== 503 ? "lost" : "refused";
}

/**
 * Starts a run. Call it only after the app's own checks.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param body - The run's kind and arguments.
 * @returns See {@link KesherdStart}.
 */
export async function startKesherdRun(s: KesherdServices, body: Record<string, unknown>): Promise<KesherdStart> {
  const o = kesherdStoreSource(s)();
  const at = o && (await kesherdAddress("/v1/runs", o));
  if (!o || !at) return "refused";
  try {
    const r = await (o.fetch ?? fetch)(at.url, {
      method: "POST",
      headers: { authorization: `Bearer ${at.token}`, "x-kesher-data": encodeURIComponent(s.paths.root), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
    });
    return await answered(r);
  } catch (e) {
    // Nobody listened: the request never left.
    return (e as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED" ? "refused" : "lost";
  }
}

/**
 * A route of kesherd's that changes something and is neither a run nor under `/store`.
 *
 * @param path - The request's path.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param headers - What the route sends with it.
 * @param send - The method and body.
 * @param timeoutMs - How long to wait for kesherd.
 * @returns The JSON text of a 200; undefined when nothing was done (off, not listening, or any other status).
 * @throws KesherdUnsure when the request may have reached kesherd and no whole answer came back.
 */
export async function askKesherdChange(path: string, s: KesherdServices, headers: Record<string, string> | undefined, send: KesherdRequest, timeoutMs?: number): Promise<string | undefined> {
  const at = kesherdStoreSource(s)();
  if (!at) return undefined;
  const o = { ...at, ...(timeoutMs ? { timeoutMs } : {}) };
  let lost = false;
  const watched: typeof fetch = async (input, init) => {
    try {
      const r = await (o.fetch ?? fetch)(input, init);
      // The whole body now: a connection cut inside it is a lost reply too.
      return r.status === 200 ? new Response(await r.arrayBuffer(), { status: 200, headers: r.headers }) : r;
    } catch (e) {
      // Nobody listened: the request never left.
      lost = (e as { cause?: { code?: string } }).cause?.code !== "ECONNREFUSED";
      throw e;
    }
  };
  const text = await askKesherdRoute(path, s.paths.root, { ...o, fetch: watched }, headers, send);
  if (lost) throw new KesherdUnsure("kesherd did not answer, so it is not known whether the change was made. Look, then try again.");
  return text;
}
