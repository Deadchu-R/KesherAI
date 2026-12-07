/**
 * PC Health's disk manager, part 4: snapshots of the drive index over time (WORK_LIST "Snapshots in SQLite").
 *
 * After every whole-drive scan the folder sizes of the top four levels are kept as one snapshot (`scans` + `dir_nodes`).
 * Comparing the newest snapshot with one from a few days before answers "which folders grow fastest?" and "what ate
 * 40 GB since Tuesday?" at once, without walking the drive again.
 *
 * Storage: SQLite through `node:sqlite` where the runtime has it (Node 22.13+). The desktop app's Electron 33 runs
 * Node 20, which does not, so there the same rows go to a small JSON file instead (fewer snapshots kept). Callers see
 * one {@link SnapshotStore} either way. Only names and sizes are kept, never contents; the file stays in KesherAI's
 * data folder on this computer.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import { loadIndex, type DiskIndex, type IndexNode } from "./disk-index.js";
import type { DiskEnv } from "./disk-rules.js";

/** One folder of a snapshot. */
export interface SnapRow {
  path: string;
  /** 0 for the drive root, 1 for its folders, up to {@link SNAP_DEPTH}. */
  depth: number;
  bytes: number;
  files: number;
}

/** One kept snapshot (without its rows). */
export interface SnapScan {
  id: number;
  /** When the scan finished (ms since the epoch). */
  at: number;
  root: string;
  bytes: number;
}

/** Where the snapshots are kept. */
export interface SnapshotStore {
  /** Which storage it is. */
  readonly kind: "sqlite" | "json";
  /** Keeps one snapshot; returns its id. */
  add(scan: Omit<SnapScan, "id">, rows: SnapRow[]): Promise<number>;
  /** The snapshots of one drive, oldest first. */
  scans(root: string): Promise<SnapScan[]>;
  /** The folders of one snapshot. */
  rows(id: number): Promise<SnapRow[]>;
  /** Keeps only the newest `keep` snapshots of each drive. */
  prune(keep: number): Promise<void>;
  close(): void;
}

/** How many folder levels below the root a snapshot keeps. */
export const SNAP_DEPTH = 4;
/** Snapshots kept per drive (SQLite; the JSON fallback keeps {@link KEEP_JSON}). */
export const KEEP_SQLITE = 90;
/** Snapshots kept per drive in the JSON fallback (it is read whole). */
export const KEEP_JSON = 20;

/**
 * The folders of an index down to `depth` levels, as snapshot rows. Only folders the index kept by name (8 MB and up)
 * are there; smaller ones were already folded into "the rest".
 *
 * @param idx - The drive index.
 * @param e - The places of this computer (path style).
 * @param depth - Levels below the root (default {@link SNAP_DEPTH}).
 */
export function snapshotRows(idx: DiskIndex, e: Pick<DiskEnv, "plat">, depth = SNAP_DEPTH): SnapRow[] {
  const s = e.plat === "win32" ? "\\" : "/";
  const join2 = (a: string, b: string) => (a.endsWith(s) ? a + b : a + s + b);
  const out: SnapRow[] = [];
  const stack: Array<{ n: IndexNode; path: string; d: number }> = [{ n: idx.tree, path: idx.root, d: 0 }];
  while (stack.length) {
    const { n, path, d } = stack.pop()!;
    out.push({ path, depth: d, bytes: n.b, files: n.c });
    if (d < depth) for (const k of n.k ?? []) stack.push({ n: k, path: join2(path, k.n), d: d + 1 });
  }
  return out;
}

/** A folder that grew between two snapshots. */
export interface GrowthItem {
  path: string;
  depth: number;
  /** Bytes added. */
  grew: number;
  /** Its size now. */
  bytes: number;
  /** It did not exist (or was too small to keep) in the older snapshot. */
  isNew: boolean;
}

/** The fastest growing folders and the two snapshots compared. */
export interface Growth {
  from: { id: number; at: number; bytes: number };
  to: { id: number; at: number; bytes: number };
  items: GrowthItem[];
}

/**
 * The folders that grew the most from `older` to `newer`. A parent is left out when one of its listed children explains
 * most of its growth (so "C:\Users" does not repeat what "…\AppData\Local\pip" already says).
 *
 * @param older - The rows of the older snapshot.
 * @param newer - The rows of the newer snapshot.
 * @param o.minBytes - Less growth than this is not listed (default 256 MB).
 * @param o.limit - At most this many (default 10).
 * @param o.caseless - Compare paths without case (Windows).
 */
export function growthBetween(older: SnapRow[], newer: SnapRow[], o: { minBytes?: number; limit?: number; caseless?: boolean } = {}): GrowthItem[] {
  const key = (p: string) => (o.caseless ? p.toLowerCase() : p);
  const was = new Map(older.map((r) => [key(r.path), r.bytes]));
  const min = o.minBytes ?? 256 * 1024 ** 2;
  const grew = newer
    .map((r): GrowthItem => ({ path: r.path, depth: r.depth, grew: r.bytes - (was.get(key(r.path)) ?? 0), bytes: r.bytes, isNew: !was.has(key(r.path)) }))
    .filter((g) => g.grew >= min && g.depth > 0);
  // Deepest first: a child is decided before its parent looks at it.
  grew.sort((a, b) => b.depth - a.depth);
  const kept: GrowthItem[] = [];
  for (const g of grew) {
    const k = key(g.path);
    const explained = kept.some((c) => key(c.path).startsWith(k) && /[\\/]/.test(c.path.charAt(g.path.length)) && c.grew >= g.grew * 0.8);
    if (!explained) kept.push(g);
  }
  return kept.sort((a, b) => b.grew - a.grew).slice(0, o.limit ?? 10);
}

/**
 * The fastest growing folders of one drive: the newest snapshot against the newest one at least `days` older (or the
 * oldest there is, when none is that old).
 *
 * @param store - The snapshots.
 * @param root - The drive.
 * @param days - How far back to compare (default 7).
 * @param o - Passed to {@link growthBetween}.
 * @returns The comparison, or `undefined` with fewer than two snapshots.
 */
export async function fastestGrowing(store: SnapshotStore, root: string, days = 7, o: { minBytes?: number; limit?: number; caseless?: boolean } = {}): Promise<Growth | undefined> {
  const list = await store.scans(root);
  if (list.length < 2) return undefined;
  const to = list[list.length - 1]!;
  const before = list.slice(0, -1);
  const from = [...before].reverse().find((s) => s.at <= to.at - days * 86_400_000) ?? before[0]!;
  const [a, b] = await Promise.all([store.rows(from.id), store.rows(to.id)]);
  const pick = (s: SnapScan) => ({ id: s.id, at: s.at, bytes: s.bytes });
  return { from: pick(from), to: pick(to), items: growthBetween(a, b, o) };
}

/**
 * Keeps one snapshot of an index (called after each scan).
 *
 * @param store - The snapshots.
 * @param idx - The index just made.
 * @param e - The places of this computer.
 * @returns The new snapshot's id.
 */
export async function recordSnapshot(store: SnapshotStore, idx: DiskIndex, e: Pick<DiskEnv, "plat">): Promise<number> {
  const id = await store.add({ at: Date.parse(idx.at) || Date.now(), root: idx.root, bytes: idx.tree.b }, snapshotRows(idx, e));
  await store.prune(store.kind === "sqlite" ? KEEP_SQLITE : KEEP_JSON);
  return id;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS scans (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, root TEXT NOT NULL, bytes INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dir_nodes (scan_id INTEGER NOT NULL, path TEXT NOT NULL, depth INTEGER NOT NULL, bytes INTEGER NOT NULL, files INTEGER NOT NULL, PRIMARY KEY (scan_id, path)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS scans_root ON scans (root, at);
`;

/** The smallest piece of `node:sqlite` used here (so the type does not need the module at build time on Node 20). */
interface Db {
  exec(sql: string): void;
  prepare(sql: string): { run(...a: unknown[]): { lastInsertRowid: number | bigint }; all(...a: unknown[]): unknown[] };
  close(): void;
}

/** SQLite storage (`node:sqlite`). */
class SqliteStore implements SnapshotStore {
  readonly kind = "sqlite" as const;
  constructor(private readonly db: Db) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec(SCHEMA);
  }
  async add(scan: Omit<SnapScan, "id">, rows: SnapRow[]): Promise<number> {
    this.db.exec("BEGIN");
    try {
      const id = Number(this.db.prepare("INSERT INTO scans (at, root, bytes) VALUES (?, ?, ?)").run(scan.at, scan.root, scan.bytes).lastInsertRowid);
      const ins = this.db.prepare("INSERT OR REPLACE INTO dir_nodes (scan_id, path, depth, bytes, files) VALUES (?, ?, ?, ?, ?)");
      for (const r of rows) ins.run(id, r.path, r.depth, r.bytes, r.files);
      this.db.exec("COMMIT");
      return id;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  async scans(root: string): Promise<SnapScan[]> {
    return (this.db.prepare("SELECT id, at, root, bytes FROM scans WHERE root = ? ORDER BY at, id").all(root) as SnapScan[]).map((s) => ({ id: Number(s.id), at: Number(s.at), root: s.root, bytes: Number(s.bytes) }));
  }
  async rows(id: number): Promise<SnapRow[]> {
    return (this.db.prepare("SELECT path, depth, bytes, files FROM dir_nodes WHERE scan_id = ?").all(id) as SnapRow[]).map((r) => ({ path: r.path, depth: Number(r.depth), bytes: Number(r.bytes), files: Number(r.files) }));
  }
  async prune(keep: number): Promise<void> {
    const old = this.db.prepare("SELECT id FROM scans s WHERE (SELECT COUNT(*) FROM scans t WHERE t.root = s.root AND (t.at > s.at OR (t.at = s.at AND t.id > s.id))) >= ?").all(keep) as Array<{ id: number }>;
    for (const { id } of old) {
      this.db.prepare("DELETE FROM dir_nodes WHERE scan_id = ?").run(id);
      this.db.prepare("DELETE FROM scans WHERE id = ?").run(id);
    }
  }
  close(): void {
    this.db.close();
  }
}

/** The JSON file's shape: rows as `[path, depth, bytes, files]` to keep it small. */
interface JsonFile {
  next: number;
  scans: Array<SnapScan & { rows: Array<[string, number, number, number]> }>;
}

/** JSON-file storage for runtimes without `node:sqlite` (the desktop app on Node 20). */
class JsonStore implements SnapshotStore {
  readonly kind = "json" as const;
  private data: JsonFile | undefined;
  constructor(private readonly file: string) {}
  private async load(): Promise<JsonFile> {
    if (this.data) return this.data;
    try {
      const d = JSON.parse(await readFile(this.file, "utf8")) as JsonFile;
      this.data = Array.isArray(d?.scans) ? d : { next: 1, scans: [] };
    } catch {
      this.data = { next: 1, scans: [] };
    }
    return this.data;
  }
  private async save(): Promise<void> {
    // Write beside it, then swap: a crash mid-write never leaves a broken file.
    const tmp = uniqueTmp(this.file);
    await writeFile(tmp, JSON.stringify(this.data), "utf8");
    await replaceFile(tmp, this.file);
  }
  async add(scan: Omit<SnapScan, "id">, rows: SnapRow[]): Promise<number> {
    const d = await this.load();
    const id = d.next++;
    d.scans.push({ ...scan, id, rows: rows.map((r) => [r.path, r.depth, r.bytes, r.files]) });
    await this.save();
    return id;
  }
  async scans(root: string): Promise<SnapScan[]> {
    return (await this.load()).scans.filter((s) => s.root === root).map(({ id, at, root: r, bytes }) => ({ id, at, root: r, bytes })).sort((a, b) => a.at - b.at || a.id - b.id);
  }
  async rows(id: number): Promise<SnapRow[]> {
    return ((await this.load()).scans.find((s) => s.id === id)?.rows ?? []).map(([path, depth, bytes, files]) => ({ path, depth, bytes, files }));
  }
  async prune(keep: number): Promise<void> {
    const d = await this.load();
    const roots = new Set(d.scans.map((s) => s.root));
    const drop = new Set<number>();
    for (const r of roots) {
      const list = d.scans.filter((s) => s.root === r).sort((a, b) => b.at - a.at || b.id - a.id);
      for (const s of list.slice(keep)) drop.add(s.id);
    }
    if (!drop.size) return;
    d.scans = d.scans.filter((s) => !drop.has(s.id));
    await this.save();
  }
  close(): void {}
}

/**
 * Opens the snapshots: SQLite when the runtime has `node:sqlite`, otherwise the JSON file.
 *
 * @param dataRoot - KesherAI's data folder (the files are `disk-snapshots.db` / `disk-snapshots.json` in it).
 * @param o.forceJson - Use the JSON file even where SQLite is there (tests).
 */
export async function openSnapshots(dataRoot: string, o: { forceJson?: boolean } = {}): Promise<SnapshotStore> {
  if (!o.forceJson) {
    // Loaded on demand: a static import would stop the server from starting on Node 20 (see telemetry-db.ts).
    const db = await import("node:sqlite").then((m) => new m.DatabaseSync(join(dataRoot, "disk-snapshots.db")) as unknown as Db).catch(() => undefined);
    if (db) return new SqliteStore(db);
  }
  return new JsonStore(join(dataRoot, "disk-snapshots.json"));
}

/**
 * The fastest growing folders of the indexed drive for a one-off reader (the chat's `disk_recommend`): opens the
 * snapshots, compares, closes.
 *
 * @param dataRoot - KesherAI's data folder.
 * @param days - How far back (default 7).
 * @returns The comparison, or `undefined` without an index or with fewer than two snapshots.
 */
export async function diskGrowth(dataRoot: string, days = 7): Promise<Growth | undefined> {
  const idx = await loadIndex(dataRoot);
  if (!idx) return undefined;
  const store = await openSnapshots(dataRoot);
  try {
    return await fastestGrowing(store, idx.root, days, { caseless: process.platform === "win32" });
  } finally {
    store.close();
  }
}
