import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { isPolicyPath } from "./command-parse.js";
import { isNetworkPath, leadsToNetwork } from "./network-path.js";

/**
 * Resolves a path the model gave against the workspace and refuses anything
 * outside it — including `..`, absolute paths elsewhere, and symlinks that
 * point out of the folder.
 *
 * @param root - Absolute workspace folder.
 * @param path - Path from the model, relative or absolute.
 * @returns The absolute path inside the workspace.
 * @throws Error if the path leaves the workspace.
 */
export async function resolveInWorkspace(root: string, path: string): Promise<string> {
  const realRoot = await realpath(root);
  let target = resolve(realRoot, path || ".");
  // Before anything looks at the path: a project on this computer never leads to another one (network-path.ts).
  if (!isNetworkPath(realRoot) && (isNetworkPath(path) || (await leadsToNetwork(target)))) throw new Error(`"${path}" leads to another computer, so it cannot be used.`);
  // An absolute path spelled another way than the folder's real path (a Windows short name like
  // RUNNER~1, a junction, a link): compare by the real path of its deepest part that exists.
  if (isAbsolute(path) && relative(realRoot, target).startsWith("..")) target = await realSpelling(target);
  assertInside(realRoot, target, path);
  // Follow symlinks of the deepest part that exists, then check again.
  let existing = target;
  for (;;) {
    try {
      const real = await realpath(existing);
      assertInside(realRoot, real, path);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      const parent = dirname(existing);
      if (parent === existing) break;
      existing = parent;
    }
  }
  // A link whose target does not exist yet ("dangling") has no real path, and writing through it
  // would create its target, possibly outside: check every link on the way by where it points.
  const parts = relative(realRoot, target).split(sep).filter(Boolean);
  let at = realRoot;
  for (const part of parts) {
    at = resolve(at, part);
    const st = await lstat(at).catch(() => undefined);
    if (!st) break;
    if (st.isSymbolicLink()) assertInside(realRoot, resolve(dirname(at), await readlink(at)), path);
  }
  // A link's target may itself go through links (`chain` -> `second` -> outside): follow them all to the end.
  const end = physicalPath(target);
  if (end === undefined) throw new Error(`"${path}" cannot be used.`);
  assertInside(realRoot, await realSpelling(end), path);
  return target;
}

/** More links than this on one path is a loop. */
const MAX_LINKS = 40;

/**
 * Where a path really leads: every link on the way followed, also one whose target does not exist yet, and `..` taken
 * after the link before it, as the system does.
 *
 * @param path - An absolute path.
 * @returns The path without links, or undefined when it cannot be followed (a link loop, no access).
 */
export function physicalPath(path: string): string | undefined {
  // Parts are split by hand, last first: `join` would fold a `..` before the link in front of it is followed.
  const partsOf = (p: string) => p.slice(parse(p).root.length).split(sep === "/" ? "/" : /[\\/]/).filter(Boolean).reverse();
  const todo = partsOf(path);
  let done = parse(path).root;
  let links = 0;
  while (todo.length) {
    const part = todo.pop()!;
    if (part === ".") continue;
    if (part === "..") {
      done = dirname(done);
      continue;
    }
    const at = join(done, part);
    let to: string;
    try {
      if (!lstatSync(at).isSymbolicLink()) {
        done = at;
        continue;
      }
      to = readlinkSync(at);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      done = at;
      continue;
    }
    if (++links > MAX_LINKS) return undefined;
    const root = parse(to).root;
    if (root) done = resolve(done, root);
    todo.push(...partsOf(to));
  }
  return done;
}

/**
 * Whether changing a file changes one of KesherAI's policy files: by the path as given, or by where its links lead (a
 * link `notes.txt` to AGENTS.md is AGENTS.md).
 *
 * @param path - The path as the model gave it.
 * @param roots - The folders (or files) the tool may use; a relative path is looked up in each.
 * @returns True if the change needs the policy-file question.
 */
export function leadsToPolicyPath(path: string, roots: readonly string[]): boolean {
  if (isPolicyPath(path)) return true;
  const realRoots = roots.map((r) => physicalPath(resolve(r)) ?? resolve(r));
  return (isAbsolute(path) ? [""] : roots).some((base) => {
    const end = physicalPath(resolve(base, path));
    if (end === undefined) return false;
    // Inside a folder, only the part below it counts: a project kept under `.kesher/` is not all policy files.
    const below = realRoots.map((r) => relative(r, end)).filter((rel) => rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
    return below.length ? below.some(isPolicyPath) : isPolicyPath(end);
  });
}

/** The path with its existing part replaced by that part's real path (the rest kept as given). */
async function realSpelling(p: string): Promise<string> {
  let existing = p;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await realpath(existing), ...rest.reverse());
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return p;
      rest.push(existing.slice(parent.length).replace(/^[\\/]+/, ""));
      existing = parent;
    }
  }
}

function assertInside(root: string, target: string, original: string): void {
  const rel = relative(root, target);
  if (rel === "") return;
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new Error(`"${original}" is outside the project folder. Only files inside ${root} can be used.`);
  }
}

/**
 * Shows a path relative to the workspace, with forward slashes, for messages.
 *
 * @param root - Workspace folder.
 * @param absolute - Absolute path inside it.
 * @returns e.g. `src/app.ts`.
 */
export function displayPath(root: string, absolute: string): string {
  let rel = relative(root, absolute);
  // Tool paths are resolved from the folder's real path; the root may be spelled another way
  // (a Windows short name like RUNNER~1, a junction or a link): compare with its real path too.
  if (rel.startsWith("..") || isAbsolute(rel)) {
    try {
      rel = relative(realpathSync.native(root), absolute);
    } catch {
      // the folder is gone: show the full path
    }
  }
  // Files in a granted folder outside the project are shown with their full path.
  if (rel.startsWith("..") || isAbsolute(rel)) return absolute;
  return rel.split(sep).join("/") || ".";
}

/** Folders that are never listed or searched: they are huge and rarely relevant. */
export const IGNORED_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", ".venv", "venv", "__pycache__",
  ".cache", "target", "Library", "Temp", "Binaries", "Intermediate", "DerivedDataCache", "Saved",
]);

/**
 * Turns a glob into a regular expression. Supports `**`, `*`, `?` and
 * `{a,b}`; matching is case-insensitive so it behaves the same on Windows.
 *
 * @param glob - e.g. `src/**\/*.ts`.
 * @returns A regex matching forward-slash relative paths.
 */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += glob[i + 2] === "/" ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") re += "(?:";
    else if (c === "}") re += ")";
    else if (c === ",") re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/**
 * Resolves a path for a file tool: inside the workspace, or inside one of
 * the folders (or files) the user granted access to in this conversation.
 *
 * @param workspace - Absolute workspace folder, if any.
 * @param extraRoots - Granted folders or files.
 * @param path - Path from the model.
 * @returns The absolute path.
 * @throws Error if the path is in none of them.
 */
export async function resolveForTool(workspace: string | undefined, extraRoots: readonly string[], path: string): Promise<string> {
  let firstError: Error | undefined;
  // A relative path whose first folder is in a folder the user gave (e.g. "Assets/Scripts/Player.cs" with a
  // Unity project open in the chat) and not in the workspace means that folder: otherwise the file tools
  // would write a copy in the chat's own folder while the project keeps the old file.
  if (!isAbsolute(path) && extraRoots.length) {
    const first = path.replace(/\\/g, "/").replace(/^\.\//, "").split("/")[0] ?? "";
    if (first && first !== ".." && !(workspace && existsSync(join(workspace, first)))) {
      for (const root of extraRoots) {
        if (!existsSync(join(root, first))) continue;
        try {
          return await resolveInWorkspace(root, path);
        } catch {
          // try the next one
        }
      }
    }
  }
  if (workspace) {
    try {
      return await resolveInWorkspace(workspace, path);
    } catch (err) {
      firstError = err as Error;
    }
  }
  if (isAbsolute(path)) {
    for (const root of extraRoots) {
      try {
        return await resolveInWorkspace(root, path);
      } catch {
        // try the next one
      }
    }
  }
  const granted = extraRoots.length ? ` Folders you were given: ${extraRoots.join(", ")}.` : "";
  throw new Error(`${firstError?.message ?? `"${path}" is outside the folders you can use.`}${granted} To use another folder, call request_access.`);
}
