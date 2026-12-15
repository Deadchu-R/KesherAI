/**
 * SQLite store for mini-apps: one row per app, plus every manifest version the app ever had. Saving a new manifest
 * adds a version and makes it current; a rollback only moves the "current" pointer back, so no version is lost.
 * Every manifest goes through the strict `parseMiniAppManifest` before it touches the database.
 *
 * Storage: `node:sqlite` (`mini-apps.db` in KesherAI's data folder), WAL mode, like `kesher-spec-store.ts`. The
 * desktop app's Electron runs Node 20, which has no `node:sqlite`: there the same data is in `mini-apps.json`.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** One app in the JSON file. */
interface JsonApp {
  id: string;
  currentVersion: number;
  createdAt: number;
  updatedAt: number;
  versions: MiniAppVersion[];
}

/**
 * JSON-file storage for runtimes without `node:sqlite`. Every call reads the file and every change writes it whole (a
 * temp file, then a rename), so the page's routes and the chat tool can each hold their own store.
 */
class JsonMiniAppStore implements MiniAppStore {
  constructor(private readonly file: string) {}

  /** The apps in the file. A missing file is an empty list; a damaged one throws, so it is never written over. */
  private load(): JsonApp[] {
    if (!existsSync(this.file)) return [];
    const d = JSON.parse(readFileSync(this.file, "utf8")) as { apps?: unknown };
    if (!Array.isArray(d?.apps)) throw new Error("mini-apps.json is damaged");
    return d.apps as JsonApp[];
  }

  private save(apps: JsonApp[]): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ v: 1, apps }), "utf8");
      renameSync(tmp, this.file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  private toRecord(a: JsonApp): MiniAppRecord {
    return {
      id: a.id,
      currentVersion: a.currentVersion,
      latestVersion: a.versions.at(-1)!.version,
      manifest: a.versions.find((v) => v.version === a.currentVersion)!.manifest,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    };
  }

  /** Changes one existing app and saves. */
  private change(id: string, fn: (a: JsonApp) => void): MiniAppRecord {
    const apps = this.load();
    const a = apps.find((x) => x.id === id);
    if (!a) throw new Error(`mini-app not found: ${id}`);
    fn(a);
    this.save(apps);
    return this.toRecord(a);
  }

  create(manifest: unknown): MiniAppRecord {
    const m = cleanManifest(manifest);
    const apps = this.load();
    if (apps.some((a) => a.id === m.id)) throw new Error(`mini-app already exists: ${m.id}`);
    const now = Date.now();
    const a: JsonApp = { id: m.id, currentVersion: 1, createdAt: now, updatedAt: now, versions: [{ version: 1, manifest: m, createdAt: now }] };
    this.save([...apps, a]);
    return this.toRecord(a);
  }

  list(): MiniAppRecord[] {
    return this.load()
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1))
      .map((a) => this.toRecord(a));
  }

  get(id: string): MiniAppRecord | undefined {
    const a = this.load().find((x) => x.id === id);
    return a && this.toRecord(a);
  }

  versions(id: string): MiniAppVersion[] {
    return this.load().find((a) => a.id === id)?.versions ?? [];
  }

  newVersion(manifest: unknown): MiniAppRecord {
    const m = cleanManifest(manifest);
    return this.change(m.id, (a) => {
      const now = Date.now();
      const version = a.versions.at(-1)!.version + 1;
      a.versions.push({ version, manifest: m, createdAt: now });
      a.currentVersion = version;
      a.updatedAt = now;
    });
  }

  rollback(id: string, version: number): MiniAppRecord {
    if (!Number.isSafeInteger(version) || version < 1) throw new Error(`bad version: ${version}`);
    return this.change(id, (a) => {
      if (!a.versions.some((v) => v.version === version)) throw new Error(`mini-app ${id} has no version ${version}`);
      a.currentVersion = version;
      a.updatedAt = Date.now();
    });
  }

  remove(id: string): boolean {
    const apps = this.load();
    const left = apps.filter((a) => a.id !== id);
    if (left.length === apps.length) return false;
    this.save(left);
    return true;
  }

  close(): void {}
}

/**
 * Opens the mini-apps store: SQLite when the runtime has `node:sqlite`, otherwise the JSON file. A JSON file that is
 * already there stays in use, so a newer runtime never hides the apps saved before it.
 *
 * @param dataRoot - KesherAI's data folder (the file is `mini-apps.db` or `mini-apps.json` inside it).
 * @param o.forceJson - Use the JSON file even where SQLite is there (tests).
 */
export async function openMiniAppStore(dataRoot: string, o: { forceJson?: boolean } = {}): Promise<MiniAppStore> {
  // Loaded on demand: a static import would stop the server from starting on Node 20.
  const mod = o.forceJson ? undefined : await import("node:sqlite").catch(() => undefined);
  const json = join(dataRoot, "mini-apps.json");
  if (!mod || existsSync(json)) return new JsonMiniAppStore(json);
  return new SqliteMiniAppStore(new (mod as unknown as { DatabaseSync: new (p: string) => Db }).DatabaseSync(join(dataRoot, "mini-apps.db")));
}
