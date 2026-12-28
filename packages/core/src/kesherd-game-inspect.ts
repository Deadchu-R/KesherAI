/**
 * One file of the inspector read by kesherd when it is on (docs/KESHERD.md, K67; the route is
 * apps/kesherd/crates/kesher-core/src/port/game_inspect.rs), else here. The same objects either way.
 */
import { readFile } from "node:fs/promises";
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import { readGodotInspector, readUnityInspector, type InspectorObject } from "./game-inspector.js";

/** The most objects sent to the page. */
const MAX_OBJECTS = 3000;

/** A file's objects, and whether there were more than are kept. */
export interface InspectorRead {
  objects: InspectorObject[];
  truncated: boolean;
}

/**
 * Reads a file the caller has already checked (inside the project, an inspectable kind, not a link, not too big).
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param project - The project folder.
 * @param engine - The project's engine.
 * @param file - The file's full path and the one relative to the project.
 * @param ask - How kesherd is asked (a test's).
 * @returns The first objects of the file.
 * @throws When the file cannot be read or is not the engine's text form.
 */
export async function readInspectorFile(s: KesherdServices, project: string, engine: "unity" | "godot", file: { abs: string; rel: string }, ask: typeof askKesherdFor = askKesherdFor): Promise<InspectorRead> {
  const answer = await ask(`/api/games/inspect?engine=${engine}&path=${encodeURIComponent(file.rel)}`, s, { "x-kesher-folder": project }, undefined, 10_000);
  if (answer !== undefined) {
    const read = JSON.parse(answer) as { objects: InspectorObject[]; truncated?: boolean };
    return { objects: read.objects, truncated: !!read.truncated };
  }
  const text = await readFile(file.abs, "utf8");
  const objects = engine === "unity" ? readUnityInspector(text) : readGodotInspector(text);
  return { objects: objects.slice(0, MAX_OBJECTS), truncated: objects.length > MAX_OBJECTS };
}
