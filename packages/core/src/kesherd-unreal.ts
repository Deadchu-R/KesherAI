/**
 * The Blueprint page's changes with Unreal closed, moved into kesherd (K141, docs/KESHERD.md): a change made on the page
 * and its undo and redo. With `kesherd.enabled` on and kesherd running, `POST /v1/unreal-pages` does them on the same
 * files. Off (the default), not running, too old, too slow or an odd answer: {@link UnrealBridge} does it itself as
 * before. The live editor link stays in the app.
 */
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";

/** What the page asks. */
export type KesherdUnrealOp = "enqueue" | "undo" | "redo";

/** The parts of a request besides its op. */
export interface KesherdUnrealAsk {
  /** The Blueprint's object path. */
  path: string;
  /** The tab (`enqueue`). */
  graph?: string;
  /** The operations (`enqueue`). */
  ops?: unknown[];
}

/**
 * One request to kesherd's Blueprint page changes.
 *
 * @param op - What to do.
 * @param ask - The Blueprint and changes.
 * @param dataDir - The app's data folder (not its `unreal` folder).
 * @param o - Whether and where kesherd runs; undefined while it is off.
 * @returns The parsed answer; undefined when the app must answer itself.
 * @throws Error with kesherd's text when the change is refused (the same text the app throws).
 */
export async function askKesherdUnrealPages(op: KesherdUnrealOp, ask: KesherdUnrealAsk, dataDir: string, o: KesherdPortOptions | undefined): Promise<{ value: unknown } | undefined> {
  if (!o) return undefined;
  const answer = await askKesherdStore("POST", "/v1/unreal-pages", { op, ...ask }, dataDir, o);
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

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Whether an answer is the result of a queued change.
 *
 * @param v - The parsed answer.
 * @returns True when the shape fits.
 */
export function isKesherdUnrealEnqueued(v: unknown): v is { queued: boolean; results: Array<{ ok: boolean }>; failed: number } {
  return isObject(v) && typeof v.queued === "boolean" && typeof v.failed === "number" && Array.isArray(v.results) && v.results.every((r) => isObject(r) && typeof r.ok === "boolean");
}
