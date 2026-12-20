import { isAbsolute, relative, resolve } from "node:path";

/** The registry of outside projects: name to the project's working folder (a git repository on this PC). */
export type ProjectRegistry = Record<string, string>;

/** What a task says when its outside project has no usable folder (it stops here and never falls back to KesherAI). */
export const PROJECT_STOP = "needs Roee: project folder";

/** The most projects the registry keeps. */
export const MAX_PROJECTS = 50;

/** A project name: letters, digits, space, dot, dash, underscore (the same rule as the connector's query check). */
export const PROJECT_NAME = /^\w[\w .-]{0,59}$/;

/** True when `a` is the same folder as `b` or inside it. */
function within(a: string, b: string): boolean {
  const rel = relative(resolve(b), resolve(a));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Whether a folder touches KesherAI's own repository: it is that folder, inside it, or a parent of it.
 *
 * @param folder - A project's folder.
 * @param kesherRepo - KesherAI's repository folder (the inbox's project).
 */
export function touchesKesher(folder: string, kesherRepo: string | undefined): boolean {
  if (!kesherRepo) return false;
  return within(folder, kesherRepo) || within(kesherRepo, folder);
}

/**
 * Checks a registry entry before it is saved.
 *
 * @returns The cleaned entry, or the reason it is refused.
 */
export function checkProject(name: string, folder: string, kesherRepo: string | undefined): { ok: true; name: string; folder: string } | { ok: false; why: string } {
  const n = name.trim();
  const f = folder.trim();
  if (!PROJECT_NAME.test(n)) return { ok: false, why: "The project name is one short word or phrase (letters, digits, space, dot, dash)." };
  if (!f || !isAbsolute(f) || f.includes("..")) return { ok: false, why: "The project folder must be a full path on this PC." };
  if (touchesKesher(f, kesherRepo)) return { ok: false, why: "An outside project's folder may not be KesherAI's own repository (or inside it)." };
  return { ok: true, name: n, folder: resolve(f) };
}

/**
 * The folder an outside project's task runs in.
 *
 * @param name - The task's project name.
 * @param registry - The registry.
 * @param kesherRepo - KesherAI's own repository, which is never a valid answer.
 * @param isRepo - Whether a folder is a git repository (injected for tests).
 * @returns The folder, or `why` = {@link PROJECT_STOP} with the detail: the task stops, it never runs in KesherAI.
 */
export function projectFolder(name: string, registry: ProjectRegistry, kesherRepo: string | undefined, isRepo: (folder: string) => boolean): { ok: true; folder: string } | { ok: false; why: string } {
  const folder = Object.prototype.hasOwnProperty.call(registry, name) ? registry[name] : undefined;
  if (!folder) return { ok: false, why: `${PROJECT_STOP} ("${name}" is not in the project list)` };
  if (touchesKesher(folder, kesherRepo)) return { ok: false, why: `${PROJECT_STOP} ("${name}" points into KesherAI's own repository)` };
  if (!isRepo(folder)) return { ok: false, why: `${PROJECT_STOP} ("${name}": the folder is missing or is not a git project)` };
  return { ok: true, folder };
}

/**
 * Whether a path a task of an outside project wants to read or write is KesherAI's own file.
 *
 * @param path - An absolute path, or one relative to the task's folder.
 * @param taskFolder - The task's working folder.
 * @param kesherRepo - KesherAI's repository.
 */
export function kesherFileTouched(path: string, taskFolder: string, kesherRepo: string | undefined): boolean {
  if (!kesherRepo) return false;
  return within(resolve(taskFolder, path), kesherRepo);
}

/** The registry as lines for the connector and the app. */
export function projectsText(registry: ProjectRegistry): string {
  const names = Object.keys(registry);
  if (!names.length) return "No outside projects yet. Add one with its name and working folder; a task then names the project instead of a path.";
  return names.map((n) => `${n}  ${registry[n]}`).join("\n");
}
