/**
 * The start of a run in kesherd (`POST /v1/runs`) for work that writes files or uses the graphics card. The app does
 * such work itself only when kesherd surely started none; a lost reply or "already at work" is never a refusal.
 */
import { kesherdAddress, kesherdStoreSource, type KesherdServices } from "./kesherd-port.js";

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
