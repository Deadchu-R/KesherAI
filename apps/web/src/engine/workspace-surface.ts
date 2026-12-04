/**
 * The workspace chat surface (surfaces.ts; board EngineWorkspaceCard): the data the `game_workspace` tool puts in its
 * result's `surface` field (packages/core/src/game-workspace-tool.ts) and the item the chat makes from it. No React
 * here, so it is tested on its own.
 */
import type { ResultExtra } from "../surfaces";
import type { WorkspaceEngine } from "./workspace-line";

/** The surface's kind (the same text as `WORKSPACE_KIND` in the core tool). */
export const WORKSPACE_SURFACE_KIND = "engine-workspace";

/** What the card needs to open a workspace. */
export interface WorkspaceData { engine: WorkspaceEngine; name: string; path: string }

/**
 * Reads the surface data defensively (it came through a model turn's tool result and a saved chat): a wrong engine
 * or a missing name or folder gives nothing, and long text is cut.
 *
 * @param raw - The data, as an object or as its JSON text.
 */
export function parseWorkspace(raw: unknown): WorkspaceData | undefined {
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return undefined; }
  }
  if (!v || typeof v !== "object") return undefined;
  const { engine, name, path } = v as Record<string, unknown>;
  if ((engine !== "unity" && engine !== "unreal" && engine !== "godot") || typeof name !== "string" || typeof path !== "string" || !name || !path) return undefined;
  return { engine, name: name.slice(0, 120), path: path.slice(0, 500) };
}

/**
 * The item a `game_workspace` step makes.
 *
 * @param tool - The tool's name.
 * @param ok - It succeeded.
 * @param extra - Its surface data.
 * @returns The item, or undefined when the step is not one.
 */
export function workspaceFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "game_workspace" || !ok || extra?.surface?.kind !== WORKSPACE_SURFACE_KIND) return undefined;
  const d = parseWorkspace(extra.surface.data);
  return d ? { kind: WORKSPACE_SURFACE_KIND, id: `${d.engine}-${d.path}`.slice(0, 200), title: d.name, data: JSON.stringify(d) } : undefined;
}
