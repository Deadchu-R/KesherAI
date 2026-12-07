/**
 * The daemon's store (task r-20261205-269): a SQLite WAL database holding chat messages as per-part rows
 * (each message is split into text parts, one row per part) and media blobs addressed by the SHA-256 of
 * their content, so identical media is stored once.
 *
 * Like telemetry-db, `node:sqlite` (Node 22.13+) is used where the runtime has it, with a JSON-file fallback
 * for runtimes without it (the desktop app's Electron 33 runs Node 20) — the same pattern as disk-snapshots.
 */

import { createHash } from "node:crypto";
import { join } from "node:path";

/** One message part as {@link DaemonStore.listMessages} returns it. */
export interface MessagePartRow {
  id: number;
  /** The conversation (orchestrator run) the part belongs to. */
  conv: string;
  /** The message the part belongs to (several parts share one message id). */
  msg: number;
  /** Order of the part inside its message. */
  idx: number;
  /** `text` for plain text parts, or the blob's hash for media parts. */
  kind: string;
  /** The part's text, or null when it holds a blob reference. */
  text: string | null;
  /** The blob's SHA-256 for media parts, else null. */
  blob: string | null;
  /** When the part was written (ms since 1970). */
  at: number;
}

/** One stored blob as {@link DaemonStore.getBlob} returns it. */
export interface BlobRow {
  sha256: string;
  media: string;
  bytes: number;
  data: string;
  at: number;
}

/** The smallest piece of `node:sqlite` used here (so the type does not need the module at build time on Node 20). */
interface Db {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...params: unknown[]): unknown; all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown };
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS daemon_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conv TEXT NOT NULL,
    msg INTEGER NOT NULL,
    idx INTEGER NOT NULL,
    kind TEXT NOT NULL,
    text TEXT,
    blob TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS daemon_messages_conv ON daemon_messages(conv, msg, idx);
  CREATE TABLE IF NOT EXISTS daemon_blobs (
    sha256 TEXT PRIMARY KEY,
    media TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    data TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`;

/** The daemon store interface: SQLite WAL when `node:sqlite` exists, a JSON file otherwise. */
export interface DaemonStore {
  /** Which engine backs the store. */
  readonly engine: "sqlite" | "json";
  /** Appends one part to a conversation. */
  addPart(conv: string, msg: number, idx: number, kind: string, text: string | null, blob: string | null): void;
  /** Lists a conversation's parts, oldest first. */
  listMessages(conv: string, limit?: number): MessagePartRow[];
  /** Stores a blob by content; returns its SHA-256 (idempotent). */
  putBlob(media: string, data: string): string;
  /** Reads one blob by hash, or undefined. */
  getBlob(sha256: string): BlobRow | undefined;
  /** Runs `PRAGMA wal_checkpoint` (SQLite only; a no-op on JSON). */
  checkpoint(): void;
  /** Closes the store. */
  close(): void;
}

/** SHA-256 of a blob's content — the address a blob is stored and looked up by. */
export function blobHash(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The SQLite storage (`node:sqlite`, WAL mode). */
class SqliteStore implements DaemonStore {
  readonly engine = "sqlite" as const;
  private readonly db: Db;

  constructor(file: string) {
    this.db = new (require("node:sqlite") as { DatabaseSync: new (f: string) => Db }).DatabaseSync(file);
    this.db.exec(SCHEMA);
    try {
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
    } catch {
      // Some builds answer the pragma as a row; mode is still WAL by default when set.
    }
  }

  addPart(conv: string, msg: number, idx: number, kind: string, text: string | null, blob: string | null): void {
    this.db.prepare("INSERT INTO daemon_messages (conv, msg, idx, kind, text, blob, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(conv, msg, idx, kind, text, blob, Date.now());
  }

  listMessages(conv: string, limit = 1000): MessagePartRow[] {
    return this.db.prepare("SELECT id, conv, msg, idx, kind, text, blob, at FROM daemon_messages WHERE conv = ? ORDER BY id DESC LIMIT ?").all(conv, limit).reverse() as MessagePartRow[];
  }

  putBlob(media: string, data: string): string {
    const sha = blobHash(data);
    this.db.prepare("INSERT OR IGNORE INTO daemon_blobs (sha256, media, bytes, data, at) VALUES (?, ?, ?, ?, ?)").run(sha, media, Buffer.byteLength(data), data, Date.now());
    return sha;
  }

  getBlob(sha256: string): BlobRow | undefined {
    return this.db.prepare("SELECT sha256, media, bytes, data, at FROM daemon_blobs WHERE sha256 = ?").get(sha256) as BlobRow | undefined;
  }

  checkpoint(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(PASSIVE);");
    } catch {
      // Best effort.
    }
  }

  close(): void {
    try {
      (this.db as unknown as { close?(): void }).close?.();
    } catch {
      // Best effort.
    }
  }
}

/** One row of the JSON fallback file. */
interface JsonRow {
  conv: string;
  msg: number;
  idx: number;
  kind: string;
  text: string | null;
  blob: string | null;
  at: number;
}

/** JSON-file storage for runtimes without `node:sqlite` (the desktop app on Node 20). */
class JsonStore implements DaemonStore {
  readonly engine = "json" as const;
  private parts: JsonRow[] = [];
  private blobs = new Map<string, BlobRow>();

  constructor(private readonly file: string) {
    try {
      const parsed = JSON.parse(require("node:fs").readFileSync(file, "utf8")) as { parts?: JsonRow[]; blobs?: BlobRow[] };
      this.parts = parsed.parts ?? [];
      this.blobs = new Map((parsed.blobs ?? []).map((b) => [b.sha256, b]));
    } catch {
      // First run: the file does not exist yet.
    }
  }

  private save(): void {
    require("node:fs").writeFileSync(this.file, JSON.stringify({ parts: this.parts, blobs: [...this.blobs.values()] }));
  }

  addPart(conv: string, msg: number, idx: number, kind: string, text: string | null, blob: string | null): void {
    this.parts.push({ conv, msg, idx, kind, text, blob, at: Date.now() });
    if (this.parts.length > 50_000) this.parts = this.parts.slice(-40_000);
    this.save();
  }

  listMessages(conv: string, limit = 1000): MessagePartRow[] {
    return this.parts.filter((p) => p.conv === conv).slice(-limit).map((p, i) => ({ id: i, ...p }));
  }

  putBlob(media: string, data: string): string {
    const sha = blobHash(data);
    if (!this.blobs.has(sha)) {
      this.blobs.set(sha, { sha256: sha, media, bytes: Buffer.byteLength(data), data, at: Date.now() });
      this.save();
    }
    return sha;
  }

  getBlob(sha256: string): BlobRow | undefined {
    return this.blobs.get(sha256);
  }

  checkpoint(): void {
    this.save();
  }

  close(): void {
    this.save();
  }
}

/**
 * Opens the daemon store: SQLite WAL when the runtime has `node:sqlite`, otherwise a JSON file beside it.
 *
 * @param dataDir - The data folder holding the store's files (`:memory:` gives an in-memory SQLite).
 */
export function openDaemonStore(dataDir: string): DaemonStore {
  if (dataDir === ":memory:") {
    try {
      return new SqliteStore(":memory:");
    } catch {
      // Fall through to JSON (no file needed).
    }
  }
  try {
    return new SqliteStore(join(dataDir, "daemon.db"));
  } catch {
    return new JsonStore(join(dataDir, "daemon.json"));
  }
}
","id":"w1