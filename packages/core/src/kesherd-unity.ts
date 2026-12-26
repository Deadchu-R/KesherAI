/**
 * The Visual Scripting page with Unity closed, moved into kesherd (K137, docs/KESHERD.md): the saved copy of a graph with
 * the waiting changes on top, whether Unity saved its file since, the queue, and a change with its undo and redo. With
 * `kesherd.enabled` on and kesherd running, `POST /v1/unity-graphs` answers them from the same files. Off (the default),
 * not running, too old, too slow or an odd answer: {@link UnityCli} does it itself as before. Asking Unity (`unity
 * command`, else a batch editor) is `POST /v1/unity-request`; the queue's sync, which calls it, stays in the app.
 */
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";

/** What the page asks. */
export type KesherdUnityOp = "graph" | "check" | "queue" | "enqueue" | "undo" | "redo";

/** The parts of a request besides its op. */
export interface KesherdUnityAsk {
  /** The project folder. */
  folder: string;
  /** The graph's path. */
  path?: string;
  /** The tab (`enqueue`). */
  graph?: string;
  /** The operations (`enqueue`). */
  ops?: unknown[];
}

/**
 * One request to kesherd's Unity graphs.
 *
 * @param op - What to do.
 * @param ask - The project, graph and changes.
 * @param dataDir - The app's data folder (not its `unity` folder).
 * @param o - Whether and where kesherd runs; undefined while it is off.
 * @returns The parsed answer (`null` when kesherd has no copy); undefined when the app must answer itself.
 * @throws Error with kesherd's text when the change is refused (the same text the app throws).
 */
export async function askKesherdUnityGraphs(op: KesherdUnityOp, ask: KesherdUnityAsk, dataDir: string, o: KesherdPortOptions | undefined): Promise<{ value: unknown } | undefined> {
  if (!o) return undefined;
  // A read that gets no answer is the app's to do; only a change may be "not known whether it was saved".
  const read = op === "graph" || op === "check" || op === "queue";
  const answer = await askKesherdStore("POST", "/v1/unity-graphs", { op, ...ask }, dataDir, o).catch((e: unknown) => {
    if (!read) throw e;
    return undefined;
  });
  if (!answer) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(answer.body);
  } catch {
    return undefined;
  }
  if (answer.status === 409) {
    const message = (value as { error?: unknown } | null)?.error;
    if (typeof message !== "string") return undefined;
    throw new Error(message);
  }
  return { value };
}

/**
 * One Bridge command asked of Unity through kesherd (`POST /v1/unity-request`): the same argv and result as
 * `UnityCli.request`.
 *
 * @param folder - The project folder.
 * @param cmd - The command (list, graph, apply, compile, ...).
 * @param args - Its arguments.
 * @param timeoutMs - How long the app waits for the command; kesherd's answer may take longer (a batch editor boots).
 * @param dataDir - The app's data folder (not its `unity` folder).
 * @param o - Whether and where kesherd runs; undefined while it is off.
 * @returns The command's result; undefined when the app must ask itself (kesherd off, away or declined).
 * @throws Error with the text the app would throw when the command fails, or when it is not known whether it ran.
 */
export async function askKesherdUnityRequest(folder: string, cmd: string, args: Record<string, unknown>, timeoutMs: number, dataDir: string, o: KesherdPortOptions | undefined): Promise<{ value: unknown } | undefined> {
  if (!o) return undefined;
  const wait = { ...o, timeoutMs: Math.max(timeoutMs, 600_000) + 30_000 };
  const answer = await askKesherdStore("POST", "/v1/unity-request", { folder, cmd, args, timeoutMs }, dataDir, wait);
  if (!answer) return undefined;
  let body: { value?: unknown; error?: unknown } | null;
  try {
    body = JSON.parse(answer.body) as { value?: unknown; error?: unknown } | null;
  } catch {
    return undefined;
  }
  if (answer.status === 409) {
    if (typeof body?.error !== "string") return undefined;
    throw new Error(body.error);
  }
  return body && typeof body === "object" && "value" in body ? { value: body.value } : undefined;
}

/**
 * When something last changed in the open Unity editor, asked through kesherd (`POST /v1/unity-changed`): the same
 * argv and answer as `UnityCli.changedAt`.
 *
 * @param folder - The project folder.
 * @param dataDir - The app's data folder (not its `unity` folder).
 * @param o - Whether and where kesherd runs; undefined while it is off.
 * @returns The time (0 when it cannot say); undefined when the app must ask itself (kesherd off, away or declined).
 */
export async function askKesherdUnityChanged(folder: string, dataDir: string, o: KesherdPortOptions | undefined): Promise<number | undefined> {
  if (!o) return undefined;
  const answer = await askKesherdStore("POST", "/v1/unity-changed", { folder }, dataDir, o).catch(() => undefined);
  if (!answer || answer.status !== 200) return undefined;
  try {
    const at = (JSON.parse(answer.body) as { changedAt?: unknown } | null)?.changedAt;
    return typeof at === "number" && Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Whether an answer is the saved graph kesherd read, in the shape the page gets.
 *
 * @param v - The parsed answer.
 * @returns True for an offline copy.
 */
export function isKesherdOfflineGraph(v: unknown): v is { graph: unknown; offline: true; savedAt: string; cached: true; pending?: number } {
  return isObject(v) && isObject(v.graph) && v.offline === true && typeof v.savedAt === "string" && v.cached === true && (v.pending === undefined || typeof v.pending === "number");
}

/**
 * Whether an answer is a closed-Unity `checkSaved` result.
 *
 * @param v - The parsed answer.
 * @returns True when the shape fits.
 */
export function isKesherdSavedCheck(v: unknown): v is { editor: false; same: boolean; stale?: boolean; savedAt?: string; pending: number } {
  return isObject(v) && v.editor === false && typeof v.same === "boolean" && typeof v.pending === "number" && (v.savedAt === undefined || typeof v.savedAt === "string");
}

/**
 * Whether an answer is the result of a queued change.
 *
 * @param v - The parsed answer.
 * @returns True when the shape fits.
 */
export function isKesherdEnqueued(v: unknown): v is { queued: boolean; results: Array<{ ok: boolean }>; failed: number } {
  return isObject(v) && typeof v.queued === "boolean" && typeof v.failed === "number" && Array.isArray(v.results) && v.results.every((r) => isObject(r) && typeof r.ok === "boolean");
}
