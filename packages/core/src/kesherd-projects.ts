/** The search for game projects, by kesherd when it is on (docs/KESHERD.md, "The projects found"). */
import { homedir } from "node:os";
import { findGameProjects, type GameProject } from "./game-projects.js";
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/** What kesherd needs to walk the projects as {@link findGameProjects} does: what is known, and the user's folders. */
export function projectsHeader(extra: { unity?: string[]; unrealFile?: string; godot?: string[] }): Record<string, string> {
  return { "x-kesher-projects": JSON.stringify({ ...extra, home: homedir(), appData: process.env.APPDATA }) };
}

/**
 * {@link findGameProjects}, walked by kesherd when it gives an answer. For lists a page shows; a check of what may be
 * read or written calls the app's own search.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param extra - What KesherAI already knows.
 * @returns The projects, newest first.
 */
export async function findGameProjectsFor(s: Pick<KesherServices, "config" | "paths" | "kesherd">, extra: { unity?: string[]; unrealFile?: string; godot?: string[] }): Promise<GameProject[]> {
  const text = await askKesherdFor("/api/games/found", s, projectsHeader(extra));
  if (text !== undefined) {
    try {
      const { projects } = JSON.parse(text) as { projects?: GameProject[] };
      if (Array.isArray(projects)) return projects;
    } catch {
      /* not kesherd's form */
    }
  }
  return findGameProjects(extra);
}
