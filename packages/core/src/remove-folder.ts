/**
 * Removes a folder tree for good (23.12: `git worktree remove` failed with "Filename too long" on deep
 * node_modules/.pnpm paths, also with long paths on, and left hundreds of half-removed task folders). Its own walk:
 * - long paths: on Windows every path is in its `\\?\` form;
 * - a link or junction is removed itself and never entered, so nothing outside the folder is touched;
 * - a file that stays busy does not stop the rest, and the failure is reported;
 * - `.git`, `.gitignore` and a Rust cache tag at the top go last, so a removal that was cut off is still recognised.
 */
import type { Dirent } from "node:fs";
import { chmod, lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join, parse, resolve, sep, toNamespacedPath } from "node:path";
import { comparablePath } from "./worktree-safety.js";

/** Waits between tries of one file or folder that is busy (a scanner or an open handle). */
const RETRY_MS = [100, 400, 1200];
const BUSY = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);
/** Kept until everything else at the top is gone. */
const LAST = new Set([".git", ".gitignore", "CACHEDIR.TAG"]);
/** File system calls at once: fast, without taking every thread from the rest of the server. */
const PARALLEL = 8;

/** What a removal did. */
export interface RemoveResult {
  gone: boolean;
  /** The first failure (and how many more), when it is not gone. */
  error?: string;
}

const code = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? "";

/**
 * Removes a file, a link or a folder tree.
 *
 * @param path - What to remove (never a drive or file system root).
 */
export async function removeTree(path: string): Promise<RemoveResult> {
  const full = resolve(path);
  if (parse(full).root === full) return { gone: false, error: `${full} is a drive or file system root` };
  const errors: string[] = [];
  let free = PARALLEL;
  const waiting: Array<() => void> = [];
  const limited = async <T>(job: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };

  /** One unlink or rmdir, tried again while busy; a missing target is done. `writable`: a read-only file may be changed. */
  const take = async (job: () => Promise<void>, p: string, writable: boolean, retry = true): Promise<void> => {
    for (let i = 0; ; i++) {
      try {
        return await limited(job);
      } catch (e) {
        if (code(e) === "ENOENT") return;
        const delay = retry ? RETRY_MS[i] : undefined;
        if (delay === undefined || !BUSY.has(code(e))) {
          errors.push(`${code(e) || (e as Error).message}: ${p}`);
          return;
        }
        // Only a real file: chmod follows a link to its target.
        if (writable) await chmod(p, 0o666).catch(() => undefined);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  };

  /** Whether a folder is really where its name says (a junction of a kind lstat does not report would not be). */
  const plain = async (p: string): Promise<boolean> => {
    try {
      const win = process.platform === "win32";
      return comparablePath(await realpath(p), win) === comparablePath(join(await realpath(dirname(p)), basename(p)), win);
    } catch {
      return false;
    }
  };

  const wipe = async (p: string, top: boolean): Promise<void> => {
    const st = await limited(() => lstat(p)).catch((e: unknown) => {
      if (code(e) !== "ENOENT") errors.push(`${code(e)}: ${p}`);
      return undefined;
    });
    if (!st) return;
    if (st.isSymbolicLink()) {
      // The link itself; a Windows junction that refuses unlink goes with rmdir, which also leaves its target.
      return take(() => unlink(p).catch((e: unknown) => (code(e) === "ENOENT" ? undefined : rmdir(p))), p, false);
    }
    if (!st.isDirectory()) return take(() => unlink(p), p, true);
    if (!(await plain(p))) return take(() => rmdir(p), p, false);
    const entries = await limited(() => readdir(p, { withFileTypes: true })).catch((e: unknown): Dirent[] => {
      errors.push(`${code(e)}: ${p}`);
      return [];
    });
    const before = errors.length;
    const later = (e: Dirent) => top && LAST.has(e.name);
    // Joined by hand: path.join would drop a trailing dot or space that the long form can still remove.
    await Promise.all(entries.filter((e) => !later(e)).map((e) => wipe(`${p}${sep}${e.name}`, false)));
    if (errors.length === before) for (const e of entries.filter(later)) await wipe(`${p}${sep}${e.name}`, false);
    // With a failure below, the folder cannot go: no waiting for it.
    await take(() => rmdir(p), p, false, errors.length === before);
  };

  await wipe(toNamespacedPath(full), true);
  const gone = await lstat(toNamespacedPath(full)).then(() => false, (e: unknown) => code(e) === "ENOENT");
  return gone ? { gone } : { gone, error: errors.length > 1 ? `${errors[0]} (and ${errors.length - 1} more)` : (errors[0] ?? "still there") };
}
