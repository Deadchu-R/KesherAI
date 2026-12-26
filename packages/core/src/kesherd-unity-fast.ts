/**
 * The checks of Unity's fast path that need no running editor, moved into kesherd (K139, docs/KESHERD.md): what a new
 * project needs before Unity is started (its folder, editor, template and argv), the check of the scripts a model sends
 * and of its scene actions. With `kesherd.enabled` on and kesherd running, `POST /v1/unity-fast` answers them. Off (the
 * default), not running, too old, too slow or an odd answer: {@link import("./unity-fast.js").UnityFast} checks them
 * itself as before. The warm editor, its link and starting the program stay in the app.
 */
import { askKesherdStore, kesherdStoreSource, type KesherdServices, type KesherdPortOptions } from "./kesherd-port.js";

/** What the fast path asks. */
export type KesherdUnityFastOp = "new-project" | "scripts" | "scene-actions" | "add-package";

/** Asks kesherd one op; undefined when the app must do it itself. */
export type UnityFastAsk = (op: KesherdUnityFastOp, ask: Record<string, unknown>) => Promise<{ value: unknown } | undefined>;

/**
 * One request to kesherd's Unity fast checks.
 *
 * @param op - What to check.
 * @param ask - The op's members (see `POST /v1/unity-fast`).
 * @param dataDir - The app's data folder.
 * @param o - Whether and where kesherd runs; undefined while it is off.
 * @returns The parsed answer; undefined when the app must answer itself.
 * @throws Error with kesherd's text when it refuses (the same text the app throws).
 */
export async function askKesherdUnityFast(op: KesherdUnityFastOp, ask: Record<string, unknown>, dataDir: string, o: KesherdPortOptions | undefined): Promise<{ value: unknown } | undefined> {
  if (!o) return undefined;
  // Nothing is written by these checks: a request that got no answer is the app's to do.
  const answer = await askKesherdStore("POST", "/v1/unity-fast", { op, ...ask }, dataDir, o).catch(() => undefined);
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
 * The asker the server gives the fast path.
 *
 * @param s - The services.
 * @returns The asker (it asks at each use, so the setting can change).
 */
export function unityFastAsker(s: KesherdServices): UnityFastAsk {
  const source = kesherdStoreSource(s);
  return (op, ask) => askKesherdUnityFast(op, ask, s.paths.root, source());
}

/** A new project as kesherd planned it. */
export interface PlannedProject {
  path: string;
  exe: string;
  args: string[];
  version: string;
  template: string;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Whether an answer is a planned new project.
 *
 * @param v - The parsed answer.
 * @returns True when the shape fits.
 */
export function isPlannedProject(v: unknown): v is PlannedProject {
  const p = v as Partial<Record<keyof PlannedProject, unknown>> | null;
  return !!p && typeof p.path === "string" && typeof p.exe === "string" && isStrings(p.args) && typeof p.version === "string" && typeof p.template === "string";
}

/** A package added to a manifest's text as kesherd made it. */
export interface PackageAdded {
  id: string;
  version: string;
  manifest: string;
}

/**
 * Whether an answer is a package added to a manifest.
 *
 * @param v - The parsed answer.
 * @returns True when the shape fits.
 */
export function isPackageAdded(v: unknown): v is PackageAdded {
  const p = v as Partial<Record<keyof PackageAdded, unknown>> | null;
  return !!p && typeof p.id === "string" && typeof p.version === "string" && typeof p.manifest === "string";
}

/**
 * Whether an answer is the files of a scripts check, one per script, in order.
 *
 * @param v - The parsed answer.
 * @param count - How many scripts were sent.
 * @returns True when the shape fits.
 */
export function isCheckedScripts(v: unknown, count: number): v is Array<{ abs: string; rel: string }> {
  return Array.isArray(v) && v.length === count && v.every((r) => !!r && typeof r.abs === "string" && typeof r.rel === "string");
}
