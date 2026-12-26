/**
 * The Visual Scripting page with Unity closed, moved into kesherd (K137, docs/KESHERD.md): the saved copy of a graph with
 * the waiting changes on top, whether Unity saved its file since, the queue, and a change with its undo and redo. With
 * `kesherd.enabled` on and kesherd running, `POST /v1/unity-graphs` answers them from the same files. Off (the default),
 * not running, too old, too slow or an odd answer: {@link UnityCli} does it itself as before. Asking a running Unity and
 * the queue's sync stay in the app.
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

/** The read tools of `POST /v1/unity-read` (K139): they need only the project's files. */
export type KesherdUnityReadTool = "list_scripts" | "read_script" | "vfx_read";

/**
 * One of the Unity read tools, answered by kesherd from the project's files.
 *
 * @param tool - Which tool.
 * @param project - The Unity project folder (the app has checked it is the chosen one).
 * @param input - The tool's input, as the chat gave it.
 * @param dataDir - The app's data folder (not its `unity` folder).
 * @param o - Whether and where kesherd runs; undefined while it is off.
 * @returns The text the tool gives the chat; undefined when the app must answer itself.
 * @throws Error with kesherd's text when a path is refused (the same text the app throws).
 */
export async function askKesherdUnityRead(tool: KesherdUnityReadTool, project: string, input: Record<string, unknown>, dataDir: string, o: KesherdPortOptions | undefined): Promise<string | undefined> {
  if (!o) return undefined;
  const answer = await askKesherdStore("POST", "/v1/unity-read", { tool, project, input }, dataDir, o).catch(() => undefined);
  if (!answer) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(answer.body);
  } catch {
    return undefined;
  }
  if (!isObject(value)) return undefined;
  if (answer.status === 409 && typeof value.error === "string") throw new Error(value.error);
  return answer.status === 200 && typeof value.output === "string" ? value.output : undefined;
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
