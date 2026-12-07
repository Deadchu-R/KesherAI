/**
 * One-click Repair: what "תקן" runs on this computer, with no model and no network.
 *
 * 1. Clears stale lockfiles — git's `index.lock` / `HEAD.lock`, Unity's `Temp/UnityLockfile`
 *    and orphaned SQLite sidecars (`*.db-journal` / `-wal` / `-shm` whose database is gone) —
 *    each only when it is older than {@link RepairOptions.maxAgeMs}.
 * 2. Validates every SQLite file in the data folder with `PRAGMA quick_check`; a healthy
 *    database's write-ahead log is folded back in (`wal_checkpoint`), never deleted.
 * 3. Reports the runtime folders KesherAI needs (every {@link DataPaths} entry): present,
 *    readable and, for folders, writable.
 *
 * A database that fails its check is reported and left untouched; a lockfile that cannot be
 * removed is reported as failed rather than silently ignored.
 */

import type { Dirent } from "node:fs";
import { access, constants, readdir, stat, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DataPaths } from "./config.js";

/** One lockfile Repair looked at. */
export interface LockCheck {
  /** The lockfile's full path. */
  path: string;
  /** Whether it was removed. */
  cleared: boolean;
  /** Whether removing it failed (a kept lockfile that was deliberately kept is not a failure). */
  failed: boolean;
  /** What happened, in both languages. */
  note: { he: string; en: string };
}

/** One SQLite file's validation result. */
export interface DbCheck {
  /** The database file's path. */
  file: string;
  /** Whether `PRAGMA quick_check` passed. */
  ok: boolean;
  /** The check's own words (`ok`, or SQLite's error). */
  detail: string;
  /** Whether a leftover write-ahead log was folded back into the database. */
  checkpointed: boolean;
}

/** One runtime folder's diagnostic row. */
export interface PathCheck {
  /** The folder's path. */
  path: string;
  /** Whether it exists and can be read (and written, when it is a folder). */
  ok: boolean;
  /** What was found, in both languages. */
  note: { he: string; en: string };
}

/** What Repair found and did — the whole report of one run. */
export interface RepairReport {
  /** When it ran (ms since the epoch). */
  at: number;
  /** Every lockfile found, cleared or kept. */
  locks: LockCheck[];
  /** Every SQLite file validated. */
  db: DbCheck[];
  /** Every runtime folder checked. */
  paths: PathCheck[];
  /** Whether nothing is left broken (databases healthy, folders present, no lockfile failed to clear). */
  ok: boolean;
  /** One line naming the three counts, in both languages. */
  summary: { he: string; en: string };
}

/** Inputs of {@link runRepair}. */
export interface RepairOptions {
  /** KesherAI's data folders — the root is walked and every entry is checked. */
  paths: DataPaths;
  /** Extra folders to scan for lockfiles (a repository's worktrees, a game project). */
  dirs?: string[];
  /** The clock, for tests; defaults to `Date.now()`. */
  now?: number;
  /** How old a lockfile must be before it counts as stale; one hour by default. */
  maxAgeMs?: number;
}

/** Folders never walked: too big to search and never hold a lockfile Repair cares about. */
const SKIP_DIRS = new Set(["node_modules", "models", "engines", "assets", ".git"]);
/** How deep below a root a file may be. */
const MAX_DEPTH = 4;
/** The lockfiles Repair may clear. */
const LOCK_RE = /^(?:index|HEAD)\.lock$|^UnityLockfile$|\.db-(?:journal|wal|shm)$/;
/** An SQLite sidecar's suffix, capturing which one it is. */
const SIDECAR_RE = /\.db-(journal|wal|shm)$/;

/**
 * Collects the files {@link runRepair} cares about — lockfiles and `*.db` — under a folder,
 * at most {@link MAX_DEPTH} levels down, skipping the heavy folders from {@link SKIP_DIRS}.
 * A folder that cannot be read is simply skipped.
 *
 * @param root - Folder to walk.
 * @param depth - The root's own depth (0).
 * @param out - Found paths, filled in place.
 */
async function walk(root: string, depth: number, out: string[]): Promise<void> {
  if (depth > MAX_DEPTH) return;
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(root, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) await walk(p, depth + 1, out);
    } else if (e.isFile() && (LOCK_RE.test(e.name) || e.name.endsWith(".db"))) {
      out.push(p);
    }
  }
}

/**
 * Whether a path exists at all.
 *
 * @param p - Path to test.
 * @returns Whether a file or folder is there.
 */
async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates one SQLite file: `PRAGMA quick_check`, then — when healthy and left with a
 * write-ahead log — folds that log back into the database instead of deleting it.
 *
 * @param file - Path of the `.db` file.
 * @returns The row for the report; a file that is not SQLite at all comes back `ok: false`.
 */
async function checkDb(file: string): Promise<DbCheck> {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file);
    const row = db.prepare("PRAGMA quick_check").all()[0] as Record<string, unknown> | undefined;
    const detail = String(Object.values(row ?? { quick_check: "empty" })[0] ?? "empty");
    const ok = detail === "ok";
    let checkpointed = false;
    if (ok && (await exists(`${file}-wal`))) {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      checkpointed = true;
    }
    return { file, ok, detail, checkpointed };
  } catch (err) {
    return { file, ok: false, detail: (err as Error).message, checkpointed: false };
  } finally {
    db?.close();
  }
}

/**
 * Removes one stale lockfile, reporting honestly when it cannot be removed.
 *
 * @param p - The lockfile.
 * @param he - The Hebrew reason it was stale.
 * @param en - The English reason it was stale.
 * @returns The row for the report.
 */
async function clearLock(p: string, he: string, en: string): Promise<LockCheck> {
  try {
    await unlink(p);
    return { path: p, cleared: true, failed: false, note: { he, en } };
  } catch (err) {
    return { path: p, cleared: false, failed: true, note: { he: `לא ניקה: ${(err as Error).message}`, en: `not cleared: ${(err as Error).message}` } };
  }
}

/**
 * Goes over the lockfiles found and clears the stale ones: an SQLite sidecar whose database
 * is gone is always junk, while git's and Unity's locks must simply be older than
 * `maxAgeMs` — a fresh one means some process is still working.
 *
 * @param locks - The lockfiles found (from {@link walk}, filtered by {@link LOCK_RE}).
 * @param db - The databases already validated, so a sidecar of a healthy database is never deleted.
 * @param now - The clock (ms).
 * @param maxAgeMs - How old counts as stale.
 * @returns One row per lockfile, in path order.
 */
async function clearLocks(locks: string[], db: DbCheck[], now: number, maxAgeMs: number): Promise<LockCheck[]> {
  const healthy = new Set(db.filter((d) => d.ok).map((d) => d.file));
  const out: LockCheck[] = [];
  for (const p of [...locks].sort()) {
    const side = SIDECAR_RE.test(basename(p));
    if (side) {
      const base = p.replace(SIDECAR_RE, ".db");
      if (await exists(base)) {
        out.push({
          path: p,
          cleared: false,
          failed: false,
          note: healthy.has(base)
            ? { he: "שייך למסד נתונים תקין — נבדק, לא נמחק", en: "belongs to a healthy database — checked, not deleted" }
            : { he: "שייך למסד נתונים — לא נמחק", en: "belongs to a database — not deleted" },
        });
        continue;
      }
      out.push(await clearLock(p, "תוצר בצד של מסד נתונים שכבר לא קיים", "a sidecar of a database that is gone"));
      continue;
    }
    const age = now - (await stat(p).then((s) => s.mtimeMs, () => now));
    if (age < maxAgeMs) {
      out.push({ path: p, cleared: false, failed: false, note: { he: "חדש מדי כדי להסיר", en: "too new to remove" } });
      continue;
    }
    const hours = Math.max(1, Math.round(age / 3_600_000));
    out.push(await clearLock(p, `נשאר אחרי ${hours} שע׳ — נוקה`, `left behind ${hours} h ago — cleared`));
  }
  return out;
}

/**
 * Checks every runtime folder: present, readable, and writable when it is a folder.
 *
 * @param paths - KesherAI's data folders ({@link DataPaths}).
 * @returns One row per entry, in the interface's own order.
 */
async function checkPaths(paths: DataPaths): Promise<PathCheck[]> {
  const out: PathCheck[] = [];
  for (const [kind, p] of Object.entries(paths)) {
    try {
      const st = await stat(p);
      await access(p, st.isDirectory() ? constants.R_OK | constants.W_OK : constants.R_OK);
      out.push({ path: p, ok: true, note: { he: `קיים ונגיש · ${kind}`, en: `present and accessible · ${kind}` } });
    } catch {
      out.push({ path: p, ok: false, note: { he: `חסר או לא נגיש · ${kind}`, en: `missing or unreadable · ${kind}` } });
    }
  }
  return out;
}

/**
 * Runs the whole Repair: clears stale lockfiles, validates the local SQLite files and
 * reports the runtime folders.
 *
 * @param o - {@link RepairOptions} — the data folders, and optionally extra folders to scan.
 * @returns The full {@link RepairReport}.
 */
export async function runRepair(o: RepairOptions): Promise<RepairReport> {
  const now = o.now ?? Date.now();
  const maxAgeMs = o.maxAgeMs ?? 60 * 60 * 1000;
  const files: string[] = [];
  for (const root of [o.paths.root, ...(o.dirs ?? [])]) await walk(root, 0, files);

  const db = await Promise.all(files.filter((f) => f.endsWith(".db")).sort().map(checkDb));
  const locks = await clearLocks(files.filter((f) => LOCK_RE.test(basename(f))), db, now, maxAgeMs);
  const paths = await checkPaths(o.paths);
  const ok = db.every((d) => d.ok) && paths.every((p) => p.ok) && locks.every((l) => !l.failed);
  const cleared = locks.filter((l) => l.cleared).length;
  const healthy = db.filter((d) => d.ok).length;
  const present = paths.filter((p) => p.ok).length;
  return {
    at: now,
    locks,
    db,
    paths,
    ok,
    summary: {
      he: `${cleared} קבצי נעילה נוקו · ${healthy}/${db.length} מסדי נתונים תקינים · ${present}/${paths.length} תיקיות תקינות`,
      en: `${cleared} lockfiles cleared · ${healthy}/${db.length} databases healthy · ${present}/${paths.length} folders present`,
    },
  };
}
