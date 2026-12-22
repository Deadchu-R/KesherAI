/**
 * Persist directory size snapshots in SQLite and compute historical folder growth deltas.
 * Each scan writes folder aggregates (name, bytes, timestamp) to a local SQLite database.
 * Growth deltas compare the latest two snapshots to highlight folders with the largest byte increase.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dir_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_at TEXT NOT NULL,
  folder TEXT NOT NULL,
  bytes INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dir_snapshots_scan_at ON dir_snapshots (scan_at);
CREATE INDEX IF NOT EXISTS idx_dir_snapshots_folder ON dir_snapshots (folder);
`;

/** One folder's size at a point in time. */
export interface DirSnapshotRow {
  scanAt: string;
  folder: string;
  bytes: number;
}

/** A folder's growth between two scans. */
export interface FolderGrowth {
  folder: string;
  beforeBytes: number;
  afterBytes: number;
  deltaBytes: number;
}

/** The result of comparing the two latest scans. */
export interface GrowthDeltas {
  /** The two scan timestamps being compared. */
  scans: [string, string];
  /** Folders sorted by largest positive delta (growth). */
  folders: FolderGrowth[];
}

/**
 * Opens (or creates) the SQLite database for directory snapshots under the given data folder.
 *
 * @param dataDir - Where to store the .db file.
 */
export function openSnapshotDb(dataDir: string): DatabaseSync {
  const dbPath = join(dataDir, "storage-snapshots.db");
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  return db;
}

/**
 * Writes one scan's folder aggregates into the snapshot database.
 *
 * @param db - The opened SQLite database.
 * @param scanAt - ISO timestamp of the scan.
 * @param folders - Array of { name, bytes }.
 */
export function persistSnapshot(db: DatabaseSync, scanAt: string, folders: Array<{ name: string; bytes: number }>): void {
  const stmt = db.prepare("INSERT INTO dir_snapshots (scan_at, folder, bytes) VALUES (?, ?, ?)");
  for (const f of folders) {
    stmt.run(scanAt, f.name, f.bytes);
  }
}

/**
 * Returns the two most recent distinct scan timestamps, newest first.
 *
 * @param db - The opened SQLite database.
 */
export function latestTwoScans(db: DatabaseSync): [string, string] | undefined {
  const scans = db.prepare("SELECT DISTINCT scan_at FROM dir_snapshots ORDER BY scan_at DESC LIMIT 2").all() as Array<{ scan_at: string }>;
   if (scans.length < 2) return undefined;
   return [scans[0]!.scan_at, scans[1]!.scan_at];
}

/**
 * Computes growth deltas between the two latest scans: for each folder present in both,
 * the byte difference (after - before), sorted by largest positive delta.
 *
 * @param db - The opened SQLite database.
 */
export function computeGrowthDeltas(db: DatabaseSync): GrowthDeltas | undefined {
  const scans = latestTwoScans(db);
  if (!scans) return undefined;
  const [afterScan, beforeScan] = scans;

  const rows = db.prepare(
    `SELECT a.folder, b.bytes AS before_bytes, a.bytes AS after_bytes
     FROM dir_snapshots a
     INNER JOIN dir_snapshots b ON a.folder = b.folder
     WHERE a.scan_at = ? AND b.scan_at = ?`,
  ).all(afterScan, beforeScan) as Array<{ folder: string; before_bytes: number; after_bytes: number }>;

  const folders: FolderGrowth[] = rows.map((r) => ({
    folder: r.folder,
    beforeBytes: r.before_bytes,
    afterBytes: r.after_bytes,
    deltaBytes: r.after_bytes - r.before_bytes,
  }));

  folders.sort((a, b) => b.deltaBytes - a.deltaBytes);

  return { scans: [beforeScan, afterScan], folders };
}