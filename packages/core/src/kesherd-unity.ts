/**
 * Unity's saved graphs and queue with Unity closed, answered by kesherd (docs/KESHERD.md, K137). Anything it cannot
 * answer is undefined, and the app does it itself.
 */
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import type { UnityOffline } from "./unity-cli.js";

async function ask(s: KesherdServices, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const text = await askKesherdFor("/v1/unity-graphs", s, undefined, { method: "POST", body });
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    return v && typeof v === "object" && v.found === true ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The members of an answer without kesherd's `found`. */
function answer(v: Record<string, unknown>): Record<string, unknown> {
  const { found: _found, ...rest } = v;
  return rest;
}

/**
 * {@link UnityOffline}, asked of kesherd.
 *
 * @param s - The services.
 * @returns The offline reader and writer.
 */
export function unityOfflineInKesherd(s: KesherdServices): UnityOffline {
  return {
    graph: async (folder, path) => {
      const v = await ask(s, { action: "graph", folder, path });
      return v && typeof v.offline === "boolean" && v.graph !== undefined ? (answer(v) as never) : undefined;
    },
    check: async (folder, path) => {
      const v = await ask(s, { action: "check", folder, path });
      return v && typeof v.same === "boolean" ? (answer(v) as never) : undefined;
    },
    enqueue: async (folder, path, graph, ops) => {
      const v = await ask(s, { action: "queue", folder, path, graph, ops });
      return v && typeof v.queued === "boolean" && Array.isArray(v.results) ? (answer(v) as never) : undefined;
    },
    undo: async (folder, path, redo) => {
      const v = await ask(s, { action: "undo", folder, path, redo });
      return v && typeof v.done === "boolean" ? v.done : undefined;
    },
  };
}
