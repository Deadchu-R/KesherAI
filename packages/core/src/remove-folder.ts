/**
 * Removes a folder tree for good (23.12: `git worktree remove` failed with "Filename too long" on deep
 * node_modules/.pnpm paths, also with long paths on, and left hundreds of half-removed task folders). Its own walk:
 * - long paths: on Windows every path is in its `\\?\` form;
 * - a link or junction is removed itself and never entered, so nothing outside the folder is touched;
 * - a file that stays busy does not stop the rest, and the failure is reported;
 * - `.git`, `.gitignore` and a Rust cache tag at the top go last, so a removal that was cut off is still recognised.
 *
 * Gentle on the drive (23.12: heavy folder deletion, then the NVMe drive with the task folders stopped answering and
 * Windows blue-screened): one folder at a time, few file operations at once, a rest after each batch and each folder,
 * and all removals stop for a while when the drive returns I/O errors or stops answering ({@link driveStopped}).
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
/** Errors that mean the drive itself is failing (`UNKNOWN`: a Windows error libuv has no name for, a CRC error among them). */
const DRIVE_ERRORS = new Set(["EIO", "ENXIO", "ENODEV", "ETIMEDOUT", "EROFS", "UNKNOWN"]);

/** How hard removals work the drive. Tests change these, and stand in for `unlink` and `sleep`. */
export const GENTLE = {
  /** File system calls at once. */
  parallel: 2,
  /** Files and folders removed between two rests, and how long the rest is. */
  batch: 200,
  batchPauseMs: 100,
  /** The rest between two folder removals. */
  folderPauseMs: 500,
  /** One call that takes this long means the drive has stopped answering (normal is milliseconds). */
  opTimeoutMs: 60_000,
  /** How long removals stay stopped after drive trouble; the sweep comes back every few hours. */
  cooldownMs: 30 * 60_000,
  unlink: (p: string): Promise<void> => unlink(p),
  sleep: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)),
};

let stoppedUntil = 0;
let stopReason = "";
/** Calls that timed out and have still not returned: each holds a thread, so nothing new starts meanwhile. */
let hung = 0;
/** Ends when the removal before this one, and the rest after it, are over. */
let turn: Promise<unknown> = Promise.resolve();

/** Why removals are stopped now, after drive trouble; undefined when they may run. */
export function driveStopped(): string | undefined {
  return hung > 0 || Date.now() < stoppedUntil ? stopReason : undefined;
}

/** Forgets earlier drive trouble (tests). */
export function clearDriveStop(): void {
  stoppedUntil = 0;
  hung = 0;
}

function stopRemovals(why: string): void {
  if (!driveStopped()) console.warn(`[worktrees] drive trouble, removals stop for now: ${why}`);
  stopReason = `removals are stopped after drive trouble (${why}); a later sweep tries again`;
  stoppedUntil = Date.now() + GENTLE.cooldownMs;
}

/** One file system call, watched: an I/O error or no answer stops the removals. */
async function watched<T>(job: () => Promise<T>, p: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let late = false;
  const running = job();
  const timeout = new Promise<never>((_, no) => {
    timer = setTimeout(() => {
      late = true;
      hung++;
      const back = () => void (hung = Math.max(0, hung - 1));
      running.then(back, back);
      no(Object.assign(new Error(`no answer from the drive: ${p}`), { code: "ETIMEDOUT" }));
    }, GENTLE.opTimeoutMs);
  });
  try {
    return await Promise.race([running, timeout]);
  } catch (e) {
    if (DRIVE_ERRORS.has(code(e))) stopRemovals(late ? `no answer for ${p}` : `${code(e)}: ${p}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** What a removal did. */
export interface RemoveResult {
  gone: boolean;
  /** The first failure (and how many more), when it is not gone. */
  error?: string;
}

const code = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? "";

/**
 * Removes a file, a link or a folder tree. Removals take turns, one at a time; after drive trouble they are refused
 * for a while ({@link driveStopped}).
 *
 * @param path - What to remove (never a drive or file system root).
 */
export function removeTree(path: string): Promise<RemoveResult> {
  const done = turn.then(() => removeNow(path));
  turn = done.then(() => GENTLE.sleep(GENTLE.folderPauseMs)).catch(() => undefined);
  return done;
}

async function removeNow(path: string): Promise<RemoveResult> {
  const stopped = driveStopped();
  if (stopped) return { gone: false, error: stopped };
  const full = resolve(path);
  if (parse(full).root === full) return { gone: false, error: `${full} is a drive or file system root` };
  const errors: string[] = [];
  let free = GENTLE.parallel;
  const waiting: Array<() => void> = [];
  let removed = 0;
  let rest: Promise<void> | undefined;
  const limited = async <T>(job: () => Promise<T>, p: string): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      await rest;
      const why = driveStopped();
      if (why) throw new Error(why);
      return await watched(job, p);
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
        await limited(job, p);
        if (++removed % GENTLE.batch === 0) rest = GENTLE.sleep(GENTLE.batchPauseMs);
        return;
      } catch (e) {
        if (code(e) === "ENOENT") return;
        const delay = retry ? RETRY_MS[i] : undefined;
        if (delay === undefined || !BUSY.has(code(e))) {
          errors.push(`${code(e) || (e as Error).message}: ${p}`);
          return;
        }
        // Only a real file: chmod follows a link to its target.
        if (writable) await chmod(p, 0o666).catch(() => undefined);
        await GENTLE.sleep(delay);
      }
    }
  };

  /** Whether a folder is really where its name says (a junction of a kind lstat does not report would not be). */
  const plain = async (p: string): Promise<boolean> => {
    try {
      const win = process.platform === "win32";
      const [at, parent] = [await limited(() => realpath(p), p), await limited(() => realpath(dirname(p)), p)];
      return comparablePath(at, win) === comparablePath(join(parent, basename(p)), win);
    } catch {
      return false;
    }
  };

  const wipe = async (p: string, top: boolean): Promise<void> => {
    const st = await limited(() => lstat(p), p).catch((e: unknown) => {
      if (code(e) !== "ENOENT") errors.push(`${code(e)}: ${p}`);
      return undefined;
    });
    if (!st) return;
    if (st.isSymbolicLink()) {
      // The link itself; a Windows junction that refuses unlink goes with rmdir, which also leaves its target.
      return take(() => GENTLE.unlink(p).catch((e: unknown) => (code(e) === "ENOENT" ? undefined : rmdir(p))), p, false);
    }
    if (!st.isDirectory()) return take(() => GENTLE.unlink(p), p, true);
    if (!(await plain(p))) return take(() => rmdir(p), p, false);
    const entries = await limited(() => readdir(p, { withFileTypes: true }), p).catch((e: unknown): Dirent[] => {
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
  // A drive in trouble is not asked again.
  const trouble = driveStopped();
  if (trouble) return { gone: false, error: trouble };
  const gone = await lstat(toNamespacedPath(full)).then(() => false, (e: unknown) => code(e) === "ENOENT");
  return gone ? { gone } : { gone, error: errors.length > 1 ? `${errors[0]} (and ${errors.length - 1} more)` : (errors[0] ?? "still there") };
}
