/**
 * Paths that leave this computer. On Windows, touching `\\host\share` (also written `//host/share`) signs in to that
 * host with the user's account, so a path that came from somewhere else must be checked before anything looks at it.
 */
import { lstat, readlink } from "node:fs/promises";
import { dirname, join, parse, resolve } from "node:path";

/** More links than this on one path is a loop. */
const MAX_LINKS = 40;

/**
 * Whether a path, as written, is a network (UNC) or device path: two slashes of either kind then a name, or the
 * NT `\??\` form.
 *
 * @param path - The path as given.
 */
export function isNetworkPath(path: string): boolean {
  const p = path.trim();
  return /^[\\/]{2,}[^\\/\s]/.test(p) || /^[\\/]\?\?[\\/]/.test(p);
}

/** A link target in the long form that still means a local disk (`\\?\C:\…`, a mounted volume). */
const LOCAL_LONG = /^\\\\\?\\([a-z]:|Volume\{)/i;

/**
 * Whether following a path would reach a network or device path, by the path itself or by a link on the way. Reads
 * each link's target without following it, so nothing is asked of another computer. A link loop counts as yes.
 *
 * @param path - The path; a relative one is read from the current folder.
 */
export async function leadsToNetwork(path: string): Promise<boolean> {
  if (isNetworkPath(path)) return true;
  // The parts still to walk, last first.
  const partsOf = (p: string) => p.slice(parse(p).root.length).split(process.platform === "win32" ? /[\\/]/ : "/").filter(Boolean).reverse();
  const full = resolve(path);
  const todo = partsOf(full);
  let done = parse(full).root;
  let links = 0;
  while (todo.length) {
    const part = todo.pop()!;
    if (part === ".") continue;
    if (part === "..") {
      done = dirname(done);
      continue;
    }
    const at = join(done, part);
    const to = await lstat(at).then((s) => (s.isSymbolicLink() ? readlink(at) : undefined)).catch(() => undefined);
    if (to === undefined) {
      done = at;
      continue;
    }
    if (++links > MAX_LINKS || (isNetworkPath(to) && !LOCAL_LONG.test(to))) return true;
    const root = parse(to).root;
    if (root) done = resolve(done, root);
    todo.push(...partsOf(to));
  }
  return false;
}
