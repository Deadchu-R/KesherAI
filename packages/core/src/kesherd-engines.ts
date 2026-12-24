/**
 * The engines installed here, found by kesherd (docs/KESHERD.md, "Game engines"): it looks where the app looks and
 * takes no path. Anything it cannot use is undefined, and the app looks itself.
 */
import type { GodotInstall } from "./godot-bridge.js";
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import type { UnrealEngine } from "./unreal-install.js";

/** A look at every drive can take longer than a page's read. */
const LOOK_MS = 20_000;

async function list(s: KesherdServices, engine: "godot" | "unreal"): Promise<Array<Record<string, unknown>> | undefined> {
  const text = await askKesherdFor(`/v1/game-engines?engine=${engine}`, s, undefined, undefined, LOOK_MS);
  if (text === undefined) return undefined;
  try {
    const rows = (JSON.parse(text) as Record<string, unknown>)[engine];
    return Array.isArray(rows) && rows.every((r) => !!r && typeof r.path === "string" && typeof r.version === "string") ? rows : undefined;
  } catch {
    return undefined;
  }
}

/**
 * {@link import("./godot-bridge.js").GodotBridge.findGodot}, asked of kesherd.
 *
 * @param s - The services.
 * @returns The editors; undefined when the app must look itself.
 */
export async function godotEditorsInKesherd(s: KesherdServices): Promise<GodotInstall[] | undefined> {
  return (await list(s, "godot")) as GodotInstall[] | undefined;
}

/**
 * {@link import("./unreal-install.js").findEngines}, asked of kesherd.
 *
 * @param s - The services.
 * @returns The engines; undefined when the app must look itself (always off Windows, where there are none to ask for).
 */
export async function unrealEnginesInKesherd(s: KesherdServices): Promise<UnrealEngine[] | undefined> {
  if (process.platform !== "win32") return undefined;
  return (await list(s, "unreal")) as UnrealEngine[] | undefined;
}
