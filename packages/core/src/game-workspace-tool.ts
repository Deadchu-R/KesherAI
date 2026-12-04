/**
 * The chat's `game_workspace` tool: opens a game project's workspace (Scene / View / Console / Materials / Animation /
 * Graphs / Code tabs, apps/web/src/engine/EngineWorkspace.tsx) as a card in the chat. Read only and quick: it names
 * the project and returns its surface data; the card and the panel do the rest by themselves through the same API
 * the Games page uses, so it works with the engine closed and from the phone, and no model turn is needed after it.
 */
import type { AgentTool } from "@kesher/agent";
import type { GameProject } from "./game-projects.js";

/** The surface kind the card opens (apps/web/src/engine/workspace-surface.ts). */
export const WORKSPACE_KIND = "engine-workspace";

/** The one line the model gets when the tool is offered. */
export const WORKSPACE_NOTE = "game_workspace shows a game project's workspace (scene, view, console, materials, animation, graphs, code) as a card the user taps; use it when they ask to see or browse a project, not to change it.";

/**
 * Which project a request means: the one named (name or folder, any case), else the one in use, else the only one.
 *
 * @param all - The projects found on this computer.
 * @param want - The name or folder the model gave ("" when none).
 * @param current - The project in use (folder or name), if any.
 * @returns The project, or the reason there is none (with the names to choose from).
 */
export function pickProject(all: GameProject[], want: string, current?: string): { project: GameProject } | { error: string } {
  if (!all.length) return { error: "No Unity, Unreal or Godot projects were found on this computer." };
  const w = want.trim().toLowerCase();
  const names = all.map((p) => `${p.name} (${p.kind})`).join(", ");
  if (w) {
    const hit = all.find((p) => p.name.toLowerCase() === w || p.path.toLowerCase() === w);
    return hit ? { project: hit } : { error: `No project named "${want.slice(0, 80)}". Projects: ${names}` };
  }
  const cur = current?.toLowerCase();
  const inUse = cur ? all.find((p) => p.path.toLowerCase() === cur || p.name.toLowerCase() === cur || cur.startsWith(p.path.toLowerCase())) : undefined;
  if (inUse) return { project: inUse };
  return all.length === 1 ? { project: all[0]! } : { error: `Which project? ${names}` };
}

/**
 * The tool.
 *
 * @param found - The projects found on this computer (the same list `game_find` searches).
 * @param current - The project in use in this chat or on the engine pages (its folder or name).
 * @returns `game_workspace` (read only).
 */
export function gameWorkspaceTool(found: () => Promise<GameProject[]>, current: () => string | undefined): AgentTool {
  return {
    risk: "read",
    spec: {
      name: "game_workspace",
      description: "Opens a game project's workspace (Unity, Unreal or Godot) in the chat as a card: its scene tree and values, the engine's picture, the console, materials, animation, node graphs and code, read from the project's files (also with the engine closed). Read only.",
      inputSchema: { type: "object", properties: { project: { type: "string", description: "A project name or folder (as listed), when there are several." } } },
    },
    async run(input) {
      const r = pickProject(await found(), typeof input.project === "string" ? input.project : "", current());
      if ("error" in r) return { output: r.error, isError: true };
      const { kind, name, path } = r.project;
      return { output: `The workspace of ${name} (${kind}) is shown to the user as a card.`, surface: { kind: WORKSPACE_KIND, data: { engine: kind, name, path } } };
    },
  };
}
