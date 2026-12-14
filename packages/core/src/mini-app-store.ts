/**
 * SQLite store for mini-apps: one row per app, plus every manifest version the app ever had. Saving a new manifest
 * adds a version and makes it current; a rollback only moves the "current" pointer back, so no version is lost.
 * Every manifest goes through the strict `parseMiniAppManifest` before it touches the database.
 *
 * Storage: `node:sqlite` (`mini-apps.db` in KesherAI's data folder), WAL mode, like `kesher-spec-store.ts`.
 */
import { parseMiniAppManifest, type MiniAppManifest } from "@kesher/shared";

/** One stored app, with its current manifest. */
export interface MiniAppRecord {
  id: string;
  /** The version in use now. */
  currentVersion: number;
  /** The newest version saved (can be above `currentVersion` after a rollback). */
  latestVersion: number;
  manifest: MiniAppManifest;
  createdAt: number;
  updatedAt: number;
}

/** One saved version of an app. */
export interface MiniAppVersion {
  version: number;
  manifest: MiniAppManifest;
  createdAt: number;
}

/** The store's public surface. All methods throw on bad input or a missing app. */
export interface MiniAppStore {
  /** Adds a new app at version 1. Throws when the id already exists. */
  create(manifest: unknown): MiniAppRecord;
  /** Every app, newest change first. */
  list(): MiniAppRecord[];
  /** One app (its current manifest), or undefined. */
  get(id: string): MiniAppRecord | undefined;
  /** Every saved version of an app, oldest first. */
  versions(id: string): MiniAppVersion[];
  /** Saves a new version of an existing app and makes it current. */
  newVersion(manifest: unknown): MiniAppRecord;
  /** Makes an earlier saved version current again. */
  rollback(id: string, version: number): MiniAppRecord;
  /** Uninstalls an app with all its versions. Returns false when it was not there. */
  remove(id: string): boolean;
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mini_apps (
  id TEXT PRIMARY KEY,
  current_version INTEGER NOT NULL CHECK (current_version >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mini_app_versions (
  app_id TEXT NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  manifest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, version)
) WITHOUT ROWID;
`;

/** Minimal subset of node:sqlite's DatabaseSync used here. */
interface Db {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...a: unknown[]): unknown;
    all(...a: unknown[]): unknown[];
    get(...a: unknown[]): unknown | undefined;
  };
  close(): void;
}

type AppRow = { id: string; current_version: number | bigint; created_at: number | bigint; updated_at: number | bigint };

/** Parses or throws one readable error with every reason. */
function cleanManifest(x: unknown): MiniAppManifest {
  const r = parseMiniAppManifest(x);
  if (!r.ok) throw new Error(`bad mini-app manifest: ${r.errors.join("; ")}`);
  return r.manifest;
}

class SqliteMiniAppStore implements MiniAppStore {
  constructor(private readonly db: Db) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(SCHEMA);
  }

  /** Runs `fn` in one transaction. */
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private latest(id: string): number {
    const row = this.db.prepare("SELECT MAX(version) AS v FROM mini_app_versions WHERE app_id = ?").get(id) as { v: number | bigint | null };
    return row.v == null ? 0 : Number(row.v);
  }

  private toRecord(row: AppRow): MiniAppRecord {
    const current = Number(row.current_version);
    const v = this.db.prepare("SELECT manifest FROM mini_app_versions WHERE app_id = ? AND version = ?").get(row.id, current) as { manifest: string };
    return {
      id: row.id,
      currentVersion: current,
      latestVersion: this.latest(row.id),
      manifest: JSON.parse(v.manifest) as MiniAppManifest,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private row(id: string): AppRow | undefined {
    return this.db.prepare("SELECT * FROM mini_apps WHERE id = ?").get(id) as AppRow | undefined;
  }

  private mustGet(id: string): MiniAppRecord {
    const row = this.row(id);
    if (!row) throw new Error(`mini-app not found: ${id}`);
    return this.toRecord(row);
  }

  create(manifest: unknown): MiniAppRecord {
    const m = cleanManifest(manifest);
    return this.tx(() => {
      if (this.row(m.id)) throw new Error(`mini-app already exists: ${m.id}`);
      const now = Date.now();
      this.db.prepare("INSERT INTO mini_apps (id, current_version, created_at, updated_at) VALUES (?, 1, ?, ?)").run(m.id, now, now);
      this.db.prepare("INSERT INTO mini_app_versions (app_id, version, manifest, created_at) VALUES (?, 1, ?, ?)").run(m.id, JSON.stringify(m), now);
      return this.mustGet(m.id);
    });
  }

  list(): MiniAppRecord[] {
    const rows = this.db.prepare("SELECT * FROM mini_apps ORDER BY updated_at DESC, id").all() as AppRow[];
    return rows.map((r) => this.toRecord(r));
  }

  get(id: string): MiniAppRecord | undefined {
    const row = this.row(id);
    return row ? this.toRecord(row) : undefined;
  }

  versions(id: string): MiniAppVersion[] {
    const rows = this.db
      .prepare("SELECT version, manifest, created_at FROM mini_app_versions WHERE app_id = ? ORDER BY version")
      .all(id) as Array<{ version: number | bigint; manifest: string; created_at: number | bigint }>;
    return rows.map((r) => ({ version: Number(r.version), manifest: JSON.parse(r.manifest) as MiniAppManifest, createdAt: Number(r.created_at) }));
  }

  newVersion(manifest: unknown): MiniAppRecord {
    const m = cleanManifest(manifest);
    return this.tx(() => {
      if (!this.row(m.id)) throw new Error(`mini-app not found: ${m.id}`);
      const next = this.latest(m.id) + 1;
      const now = Date.now();
      this.db.prepare("INSERT INTO mini_app_versions (app_id, version, manifest, created_at) VALUES (?, ?, ?, ?)").run(m.id, next, JSON.stringify(m), now);
      this.db.prepare("UPDATE mini_apps SET current_version = ?, updated_at = ? WHERE id = ?").run(next, now, m.id);
      return this.mustGet(m.id);
    });
  }

  rollback(id: string, version: number): MiniAppRecord {
    if (!Number.isSafeInteger(version) || version < 1) throw new Error(`bad version: ${version}`);
    return this.tx(() => {
      if (!this.row(id)) throw new Error(`mini-app not found: ${id}`);
      const has = this.db.prepare("SELECT 1 FROM mini_app_versions WHERE app_id = ? AND version = ?").get(id, version);
      if (!has) throw new Error(`mini-app ${id} has no version ${version}`);
      this.db.prepare("UPDATE mini_apps SET current_version = ?, updated_at = ? WHERE id = ?").run(version, Date.now(), id);
      return this.mustGet(id);
    });
  }

  remove(id: string): boolean {
    return this.tx(() => {
      if (!this.row(id)) return false;
      this.db.prepare("DELETE FROM mini_app_versions WHERE app_id = ?").run(id);
      this.db.prepare("DELETE FROM mini_apps WHERE id = ?").run(id);
      return true;
    });
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Opens the mini-apps store.
 *
 * @param dataRoot - KesherAI's data folder (the file is `mini-apps.db` inside it).
 * @throws When `node:sqlite` is unavailable.
 */
export async function openMiniAppStore(dataRoot: string): Promise<MiniAppStore> {
  const { join } = await import("node:path");
  const mod = await import("node:sqlite");
  const db = new (mod as unknown as { DatabaseSync: new (p: string) => Db }).DatabaseSync(join(dataRoot, "mini-apps.db"));
  return new SqliteMiniAppStore(db);
}
