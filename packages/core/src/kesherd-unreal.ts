/**
 * The Blueprint page's changes with the Unreal editor closed, made by kesherd (docs/KESHERD.md, K141): the queue, undo
 * and redo of `routes/unreal.ts`, with the status and body the app's own `UnrealBridge.enqueueEdit` and `undoQueued`
 * give. The live editor link stays in the app, which asks only when the editor is not connected. Each function answers
 * undefined when the app must do it itself (kesherd is off, not running, or refused the request).
 */
import { askKesherdStore, type KesherdServices } from "./kesherd-port.js";
import { kesherdTarget } from "./kesherd-probe.js";

/** What a refused or applied change answers, as the route sends it. */
export interface UnrealOfflineAnswer {
  status: 200 | 409;
  body: Record<string, unknown>;
}

async function ask(s: KesherdServices, path: string, body: Record<string, unknown>): Promise<UnrealOfflineAnswer | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const answer = await askKesherdStore("POST", path, body, s.paths.root, { enabled: true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) });
  if (!answer) return undefined;
  try {
    const parsed = JSON.parse(answer.body) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { status: answer.status, body: parsed as Record<string, unknown> } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * {@link import("./unreal-bridge.js").UnrealBridge.enqueueEdit}, asked of kesherd.
 *
 * @param s - The services.
 * @param path - The Blueprint's object path.
 * @param graph - The graph in it.
 * @param ops - The operations (kesherd takes the first 500).
 * @returns 200 with `{ queued, results, failed }`, or 409 with `{ error }`; undefined when the app must do it itself.
 * @throws Error when it is not known whether the change was queued.
 */
export function unrealEditInKesherd(s: KesherdServices, path: string, graph: string, ops: unknown[]): Promise<UnrealOfflineAnswer | undefined> {
  return ask(s, "/v1/unreal-edit", { path, graph, ops: ops.slice(0, 500) });
}

/**
 * {@link import("./unreal-bridge.js").UnrealBridge.undoQueued}, asked of kesherd.
 *
 * @param s - The services.
 * @param path - The Blueprint's object path.
 * @param redo - Redo instead of undo.
 * @returns 200 with `{ ok, queued }`, or 409 with `{ error }` (nothing to undo or redo); undefined when the app must do it itself.
 * @throws Error when it is not known whether the change was taken back.
 */
export function unrealUndoInKesherd(s: KesherdServices, path: string, redo: boolean): Promise<UnrealOfflineAnswer | undefined> {
  return ask(s, "/v1/unreal-undo", { path, redo });
}
