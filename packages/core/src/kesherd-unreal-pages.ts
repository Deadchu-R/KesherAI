/**
 * The Blueprint page's changes with the editor closed (queue, undo, redo), done by kesherd (docs/KESHERD.md, K141).
 * The live editor link stays in the app. Anything kesherd cannot answer is undefined, and the app does it itself.
 */
import { kesherdTarget } from "./kesherd-probe.js";
import { askKesherdStore, type KesherdServices } from "./kesherd-port.js";

async function post(s: KesherdServices, path: string, body: unknown): Promise<{ status: 200 | 409; json: Record<string, unknown> } | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const r = await askKesherdStore("POST", path, body, s.paths.root, { enabled: true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) });
  if (!r) return undefined;
  try {
    const json = JSON.parse(r.body) as unknown;
    return json && typeof json === "object" ? { status: r.status, json: json as Record<string, unknown> } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * {@link import("./unreal-bridge.js").UnrealBridge.enqueueEdit}, done by kesherd.
 *
 * @param s - The services.
 * @param path - The Blueprint's object path.
 * @param graph - The graph in it.
 * @param ops - The operations (at most 500).
 * @returns The answer; undefined when the app must do it itself.
 * @throws Error with kesherd's words when it refused (as enqueueEdit does).
 */
export async function enqueueEditInKesherd(s: KesherdServices, path: string, graph: string, ops: unknown[]): Promise<{ queued: boolean; results: unknown[]; failed: number } | undefined> {
  const r = await post(s, "/v1/unreal-pages/apply", { path, graph, ops });
  if (!r) return undefined;
  if (r.status === 409) throw new Error(typeof r.json.error === "string" ? r.json.error : "kesherd refused the change.");
  const { queued, results, failed } = r.json;
  return typeof queued === "boolean" && Array.isArray(results) && typeof failed === "number" ? { queued, results, failed } : undefined;
}

/**
 * {@link import("./unreal-bridge.js").UnrealBridge.undoQueued}, done by kesherd.
 *
 * @param s - The services.
 * @param path - The Blueprint's object path.
 * @param redo - Redo instead of undo.
 * @returns Whether there was one; undefined when the app must do it itself.
 */
export async function undoQueuedInKesherd(s: KesherdServices, path: string, redo: boolean): Promise<boolean | undefined> {
  const r = await post(s, "/v1/unreal-pages/undo", { path, redo });
  return r?.status === 200 && typeof r.json.done === "boolean" ? r.json.done : undefined;
}
