/**
 * The local SQLite engine for the desktop app: `better-sqlite3` (the C++ addon) with the prebuilt
 * `sqlite-vec` extension loaded into it, WAL mode on, and `vec_version()` checked at startup.
 *
 * The native files ride with the app as extraResources (package.json "build".extraResources:
 * `sqlite/`), so a packaged app never compiles anything and never touches npm at runtime. In the
 * repository (not packaged) the module resolves from the workspace's node_modules, as usual.
 *
 * Plan and why: docs/research/gemini/gemini-2026-12-01-research-topic-5-unified-local.md (task S:
 * bundle better-sqlite3 and prebuilt sqlite-vec across desktop platforms, WAL mode configured).
 */
import { join } from "node:path";
import { createRequire } from "node:module";

/** The platform's prebuilt sqlite-vec file name (as shipped by asg017/sqlite-vec releases). */
export function vecFile(platform: string): string {
  const name = platform === "win32" ? "vec0.dll" : platform === "darwin" ? "vec0.dylib" : "vec0.so";
  return join("sqlite", name);
}

/**
 * Where the prebuilt sqlite-vec binary must be: only inside the app's own resources (never a path
 * from the config, the network or the environment).
 *
 * @param resourcesPath - Electron's `process.resourcesPath` (or the repo root when unpackaged).
 * @param platform - `process.platform`.
 */
export function vecPath(resourcesPath: string, platform: string): string {
  return join(resourcesPath, vecFile(platform));
}

/** The smallest surface of better-sqlite3 used here (so the module typechecks without the package). */
export interface SqliteDatabase {
  pragma(source: string, options?: { simple?: boolean }): unknown;
  loadExtension(path: string, entryPoint?: string): void;
  exec(sql: string): void;
  prepare(sql: string): { get(...params: unknown[]): unknown };
  close(): void;
}

/** How the database and the extension loader are made (injectable, so tests can fake both). */
export interface SqliteDeps {
  /** Opens the database file (the real one calls better-sqlite3's default export). */
  open(file: string): SqliteDatabase;
  /** Loads a loadable extension into the database (the real one calls `db.loadExtension`). */
  loadExtension(db: SqliteDatabase, path: string): void;
}

export interface SqliteBundleResult {
  /** The open database, WAL mode set and the vec0 extension loaded. The caller owns closing it. */
  db: SqliteDatabase;
  /** `PRAGMA journal_mode` after setup: "wal" on success (kept, so callers can log it). */
  journalMode: string;
  /** The sqlite-vec version from `vec_version()`, e.g. "v0.6.3". */
  vecVersion: string;
}

/**
 * Opens a SQLite database with everything the local memory layer needs: WAL mode (concurrent reads
 * with one writer), `synchronous=NORMAL` (WAL's safe fast default), 256 MB mmap, and the prebuilt
 * sqlite-vec extension loaded and verified through `vec_version()` before the caller runs any SQL.
 *
 * @param file - The database file to open (e.g. `kesher-memory.db` in the data folder).
 * @param vecBinary - Full path of the platform's prebuilt sqlite-vec binary (see `vecPath`).
 * @param deps - Injectable open/loadExtension (the real better-sqlite3 wiring by default).
 * @throws When the file, the extension or the `vec_version()` check fails, so the caller can fall
 *   back (the rest of the app never depends on this database being there).
 */
export function openSqliteBundle(file: string, vecBinary: string, deps: SqliteDeps = realDeps()): SqliteBundleResult {
  const db = deps.open(file);
  try {
    deps.loadExtension(db, vecBinary);
    const journalMode = String(db.pragma("journal_mode = WAL", { simple: true }));
    if (journalMode !== "wal") throw new Error(`WAL mode not active (got ${journalMode})`);
    db.pragma("synchronous = NORMAL");
    db.pragma("mmap_size = 268435456");
    const vecVersion = String(db.prepare("SELECT vec_version()").get()?.["vec_version()"] ?? "");
    if (!vecVersion) throw new Error("vec_version() returned nothing: sqlite-vec did not load");
    return { db, journalMode, vecVersion };
  } catch (err) {
    db.close();
    throw err;
  }
}

/** The real wiring: better-sqlite3's default export opens; the database loads extensions itself. */
export function realDeps(): SqliteDeps {
  return {
    open: (file) => {
      // Lazy require via createRequire (this package is ESM): better-sqlite3 is a CJS addon, loaded
      // only when the local memory layer is actually opened, so the app starts without it too.
      const BetterSqlite3 = createRequire(import.meta.url)("better-sqlite3") as new (file: string) => SqliteDatabase;
      return new BetterSqlite3(file);
    },
    loadExtension: (db, path) => db.loadExtension(path),
  };
}
