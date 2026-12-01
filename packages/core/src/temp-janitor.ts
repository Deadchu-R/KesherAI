/**
 * The temp janitor: deletes what KesherAI itself left in the system's temp folder (%TEMP% on Windows), 60 seconds
 * after start and then every hour. Added after drive C on the PC filled to 0 bytes (2026-12): every update had left
 * its installer there, failed steps had left pictures, frames and download folders, and the tests had left thousands of
 * `worker-XXXXXX` data folders (self-work-worker.test.ts made one per run and never deleted it; 166 GB of
 * "Temporary files" in Windows Storage).
 *
 * Only KesherAI's own names are touched (see {@link isKesherTempName} and {@link isLegacyTestName}): `kesher-…` files and
 * folders, KesherAI's own release installers, and the old test data folders. Other programs' files are never deleted,
 * whatever their age. Only the temp folder's top level is looked at, links are never followed, anything changed in the
 * last 2 hours (the item, or anything inside it) is left alone, and a folder that a running task registered with
 * {@link holdTemp} is never deleted. Long paths (Windows `\\?\` form), read-only files and locked files are handled:
 * a locked one is skipped and tried again by the next sweep.
 */
import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { runHeavy } from "./heavy-jobs.js";

const HOUR = 3600_000;
/** How old (since its last change) an item must be to go. */
export const JANITOR_MAX_AGE_MS = 2 * HOUR;
/** The first sweep after start (not to slow the start), then one every hour. */
const FIRST_MS = 60_000;

/** The detached update script's progress file (updates.ts statusFile): tiny, and read across restarts. */
const KEEP = /^kesher-update-[0-9a-f]{10}\.json$/i;

/** KesherAI's own temp names: everything it makes there starts with `kesher-`. */
const OWN_PREFIX = /^kesher-/i;

/** KesherAI's own release files (the auto-update used to download them loose into the temp folder). */
const OWN_INSTALLER = /^KesherAI[- ](Setup[- ])?\d+\.\d+\.\d+([-.][\w.-]*)?\.(exe|exe\.blockmap|dmg|zip|AppImage|deb)$/i;

/** The old tests' data folders (`worker-AmIstX`, `main-…`: 6 random characters) and their `.key` files. */
const LEGACY_TEST = /^(worker|main)-[A-Za-z0-9]{6}(\.key)?$/;

/** What a legacy test folder must contain to be taken for KesherAI's (another program's `main-xxxxxx` stays). */
const LEGACY_MARKER = "config.json";

/**
 * Whether a name in the temp folder is one KesherAI made (and may therefore delete).
 *
 * @param name - A file or folder name at the temp folder's top level (no path).
 * @returns True only for KesherAI's own names.
 */
export function isKesherTempName(name: string): boolean {
  if (!name || name.includes("/") || name.includes("\\") || KEEP.test(name)) return false;
  return OWN_PREFIX.test(name) || OWN_INSTALLER.test(name);
}

/**
 * Whether a name has the shape of the old tests' data folders (the caller still checks the folder's content).
 *
 * @param name - A name at the temp folder's top level.
 */
export function isLegacyTestName(name: string): boolean {
  return LEGACY_TEST.test(name);
}

/** Folders that running tasks own: never deleted while held. */
const held = new Set<string>();

/**
 * Registers a temp folder a running task works in, so no sweep deletes it (also when it is quiet for hours).
 *
 * @param path - The folder.
 * @returns The release function: call it (in a `finally`) when the task ends.
 */
export function holdTemp(path: string): () => void {
  held.add(path);
  return () => void held.delete(path);
}

/** Whether a held folder is this path or inside it. */
function isHeld(path: string): boolean {
  for (const h of held) if (h === path || h.startsWith(path + sep)) return true;
  return false;
}

/**
 * The Windows extended-length form of a path (`\\?\C:\…`), which has no 260 character limit; other paths are unchanged.
 *
 * @param path - An absolute path.
 */
export function longPath(path: string): string {
  if (path.startsWith("\\\\?\\")) return path;
  if (/^[A-Za-z]:[\\/]/.test(path)) return `\\\\?\\${path.replace(/\//g, "\\")}`;
  return path;
}

/** Lets the event loop run its other work (timers, requests) before the next batch of file-system calls. */
export const yieldLoop = (): Promise<void> => new Promise((r) => setImmediate(r));

/** How many top-level items a sweep deletes at once (a cap: tens of thousands of folders must not flood the disk). */
export const SWEEP_CONCURRENCY = 4;

/**
 * Runs `fn` over `items`, at most `limit` at a time, keeping the results in the items' order. A yield between items
 * keeps the event loop free when it runs in the server's own process.
 *
 * @param items - What to go through.
 * @param limit - How many run at once.
 * @param fn - The work for one item.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
      await yieldLoop();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return out;
}

/** What one sweep did. */
export interface SweepResult {
  /** Names deleted. */
  removed: string[];
  /** Bytes freed by the deleted items. */
  bytes: number;
  /** Names that matched and were old, but could not be deleted (in use, locked): the next sweep tries again. */
  failed: string[];
}

/** The walk of one temp item. */
export interface Walk {
  /** The newest change time inside. */
  newest: number;
  /** The size of its files. */
  bytes: number;
}

/**
 * The newest change time and the size of a temp item, folders walked down (links are not followed). A very large tree
 * is cut off after `cap` entries; what was seen counts.
 *
 * @param path - The item.
 * @param own - Its own change time.
 * @param size - Its own size when it is a file.
 * @param cap - The most entries to look at.
 */
export async function walk(path: string, own: number, size: number, cap = 50_000): Promise<Walk> {
  const out: Walk = { newest: own, bytes: size };
  const stack = [path];
  let seen = 0;
  while (stack.length && seen < cap) {
    const dir = stack.pop()!;
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (++seen > cap) break;
      if (seen % 256 === 0) await yieldLoop();
      const full = join(dir, name);
      const st = await lstat(full).catch(() => undefined);
      if (!st) continue;
      if (st.mtimeMs > out.newest) out.newest = st.mtimeMs;
      if (st.isDirectory()) stack.push(full);
      else if (st.isFile()) out.bytes += st.size;
    }
  }
  return out;
}

/** Makes everything in a tree writable (Windows refuses to delete read-only files). */
async function makeWritable(path: string, cap = 50_000): Promise<void> {
  const stack = [path];
  let seen = 0;
  while (stack.length && seen < cap) {
    const p = stack.pop()!;
    const st = await lstat(p).catch(() => undefined);
    if (!st || st.isSymbolicLink()) continue;
    await chmod(p, st.isDirectory() ? 0o777 : 0o666).catch(() => undefined);
    if (!st.isDirectory()) continue;
    for (const n of await readdir(p).catch(() => [] as string[])) {
      stack.push(join(p, n));
      seen++;
    }
  }
}

/** How a sweep deletes (tests give their own). */
export type RemoveFn = (path: string) => Promise<void>;

/**
 * Deletes a file or folder tree: in the extended-length form on Windows (long paths), and after a read-only refusal
 * once more with everything made writable. A locked item (EBUSY) throws: the sweep skips it and the next one retries.
 *
 * @param path - What to delete.
 * @param o.plat - The platform (tests give their own).
 * @param o.rmFn - The delete (tests give their own).
 * @returns Nothing; throws when the item could not be deleted.
 */
export async function removeTree(path: string, o: { plat?: NodeJS.Platform; rmFn?: RemoveFn } = {}): Promise<void> {
  const target = (o.plat ?? platform()) === "win32" ? longPath(path) : path;
  const del = o.rmFn ?? ((p: string) => rm(p, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 }));
  try {
    await del(target);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== "EPERM" && code !== "EACCES") throw e;
    await makeWritable(target);
    await del(target);
  }
}

/** The running total, for PC Health. */
export interface JanitorStatus {
  /** When the last sweep ended (ISO), or undefined before the first. */
  lastAt?: string;
  /** Bytes the last sweep freed. */
  lastBytes: number;
  /** Bytes freed since this app started. */
  totalBytes: number;
  /** Items that could not be deleted in the last sweep (locked: tried again). */
  stuck: number;
}

const status: JanitorStatus = { lastBytes: 0, totalBytes: 0, stuck: 0 };

/** What the janitor has done so far (PC Health shows it). */
export function tempJanitorStatus(): JanitorStatus {
  return { ...status };
}

/**
 * Deletes KesherAI's own temp items not changed for `maxAgeMs` and not held by a running task.
 *
 * @param o.dir - The temp folder (default: the system's).
 * @param o.now - The time now (tests give their own).
 * @param o.maxAgeMs - How old an item must be (default 2 hours).
 * @param o.plat - The platform (tests give their own).
 * @param o.rmFn - The delete (tests give their own).
 * @param o.anyName - Delete any old item, not only KesherAI's own names (for KesherAI's own temp folder, `KesherAI-data/tmp`).
 * @returns What was deleted.
 */
export async function sweepTemp(o: { dir?: string; now?: number; maxAgeMs?: number; plat?: NodeJS.Platform; rmFn?: RemoveFn; anyName?: boolean } = {}): Promise<SweepResult> {
  const dir = o.dir ?? tmpdir();
  const now = o.now ?? Date.now();
  const maxAge = o.maxAgeMs ?? JANITOR_MAX_AGE_MS;
  const out: SweepResult = { removed: [], bytes: 0, failed: [] };
  const del = { ...(o.plat ? { plat: o.plat } : {}), ...(o.rmFn ? { rmFn: o.rmFn } : {}) };
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => {
    const legacy = isLegacyTestName(name);
    return !KEEP.test(name) && (legacy || !!o.anyName || isKesherTempName(name));
  });
  // A test's `.key` file goes once its folder is gone, so the keys are looked at after everything else.
  names.sort((x, y) => Number(x.endsWith(".key")) - Number(y.endsWith(".key")));
  // A few items at a time (never all at once), and the outcome of each kept in order.
  const sweepOne = async (name: string): Promise<{ name: string; bytes?: number; failed?: true } | undefined> => {
    const path = join(dir, name);
    if (isHeld(path)) return undefined;
    const st = await lstat(path).catch(() => undefined);
    // Links are never followed or deleted: a link named kesher-… could point anywhere.
    if (!st || st.isSymbolicLink() || !(st.isFile() || st.isDirectory())) return undefined;
    if (isLegacyTestName(name)) {
      // A test's data folder holds config.json; its .key file is deleted once the folder is gone.
      if (name.endsWith(".key") ? existsSync(path.slice(0, -4)) : !st.isDirectory() || !existsSync(join(path, LEGACY_MARKER))) return undefined;
    }
    const w = await walk(path, st.mtimeMs, st.isFile() ? st.size : 0);
    if (now - w.newest < maxAge) return undefined;
    try {
      await removeTree(path, del);
      return { name, bytes: w.bytes };
    } catch {
      return { name, failed: true };
    }
  };
  const split = names.findIndex((n) => n.endsWith(".key"));
  const first = split < 0 ? names : names.slice(0, split);
  const keys = split < 0 ? [] : names.slice(split);
  const results = [...(await mapLimit(first, SWEEP_CONCURRENCY, sweepOne)), ...(await mapLimit(keys, SWEEP_CONCURRENCY, sweepOne))];
  for (const r of results) {
    if (!r) continue;
    if (r.failed) out.failed.push(r.name);
    else {
      out.removed.push(r.name);
      out.bytes += r.bytes ?? 0;
    }
  }
  return out;
}

let running = false;

/**
 * One janitor run: a sweep that also updates {@link tempJanitorStatus} and reports what it freed. A run that starts
 * while another goes on does nothing.
 *
 * @param log - Where a sweep that deleted something is reported.
 * @param o - Options of {@link sweepTemp}.
 * @param urgent - The drive is out of room: this run goes before the other heavy jobs waiting in the queue.
 */
export async function runTempJanitor(log: (line: string) => void, o: Parameters<typeof sweepTemp>[0] = {}, urgent = false): Promise<SweepResult | undefined> {
  if (running) return undefined;
  running = true;
  try {
    // Off the main thread (heavy-jobs.ts); a run with its own delete or platform (tests) stays in this process.
    const r = o.rmFn || o.plat ? await sweepTemp(o) : await runHeavy({ kind: "sweepTemp", ...(o.dir ? { dir: o.dir } : {}), ...(o.now !== undefined ? { now: o.now } : {}), ...(o.maxAgeMs !== undefined ? { maxAgeMs: o.maxAgeMs } : {}), ...(o.anyName ? { anyName: true } : {}) }, { urgent });
    status.lastAt = new Date().toISOString();
    status.lastBytes = r.bytes;
    status.totalBytes += r.bytes;
    status.stuck = r.failed.length;
    if (r.removed.length || r.failed.length) log(`[temp] deleted ${r.removed.length} old KesherAI temp item(s), freed ${(r.bytes / 1048576).toFixed(0)} MB${r.failed.length ? `; ${r.failed.length} in use (tried again next hour)` : ""}`);
    return r;
  } catch {
    return undefined;
  } finally {
    running = false;
  }
}

/**
 * Starts the janitor: a sweep 60 seconds after start, then every hour.
 *
 * @param log - Where a sweep that deleted something is reported.
 * @param dir - The temp folder (default: the system's).
 * @returns Stops the timers.
 */
export function startTempJanitor(log: (line: string) => void, dir?: string): () => void {
  const sweep = () => void runTempJanitor(log, dir ? { dir } : {});
  const first = setTimeout(sweep, FIRST_MS);
  const every = setInterval(sweep, HOUR);
  first.unref?.();
  every.unref?.();
  return () => (clearTimeout(first), clearInterval(every));
}
