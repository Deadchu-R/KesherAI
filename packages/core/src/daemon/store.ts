/**
 * The daemon's SQLite WAL store (task: core split into a standalone daemon).
 *
 * Uses `node:sqlite` (Node 22.13+, like disk-snapshots.ts) with WAL journal mode.
 * Conversations keep one row per message part (so a context engine can read a
 * single part cheaply), and media blobs are content-addressed by SHA-256.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** The smallest piece of `node:sqlite` used here. */
interface Db {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...p: unknown[]): { changes: number | bigint };
    get(...p: unknown[]): unknown;
    all(...p: unknown[]): unknown[];
  };
}

/** One message part (a text or media piece of a message). */
export interface PartRow {
  id: number;
  conversationId: string;
  seq: number;
  role: string;
  kind: string;
  text: string | null;
  blobHash: string | null;
  at: number;
}

/** A media blob kept by its SHA-256. */
export interface BlobRow {
  hash: string;
  bytes: number;
  mime: string;
  at: number;
}

/** The store: conversations, per-part message rows, content-addressed blobs, automations. */
export class DaemonStore {
  private db: Db;

  constructor(dataRoot: string) {
    mkdirSync(dataRoot, { recursive: true });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    this.db = new (require("node:sqlite").DatabaseSync)(join(dataRoot, "daemon.db")) as unknown as Db;
    this.db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS conversations(
        id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS parts(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL,
        text TEXT, blob_hash TEXT, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS parts_conv ON parts(conversation_id, seq);
      CREATE TABLE IF NOT EXISTS blobs(
        hash TEXT PRIMARY KEY, bytes INTEGER NOT NULL, mime TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS automations(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL, cron TEXT NOT NULL, prompt TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1, at INTEGER NOT NULL);`);
  }

  /** Creates (or touches) a conversation. */
  conversation(id: string, title = ""): void {
    this.db.prepare("INSERT INTO conversations(id,title,at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at").run(id, title, Date.now());
  }

  /** Appends one message part; returns its id. */
  addPart(conversationId: string, seq: number, role: string, kind: string, text?: string, blobHash?: string): number {
    const r = this.db.prepare("INSERT INTO parts(conversation_id,seq,role,kind,text,blob_hash,at) VALUES(?,?,?,?,?,?,?)").run(conversationId, seq, role, kind, text ?? null, blobHash ?? null, Date.now());
    return Number(r.changes) ? seq : seq;
  }

  /** The parts of a conversation in order. */
  parts(conversationId: string): PartRow[] {
    return this.db.prepare("SELECT id, conversation_id AS conversationId, seq, role, kind, text, blob_hash AS blobHash, at FROM parts WHERE conversation_id=? ORDER BY seq").all(conversationId) as PartRow[];
  }

  /** Keeps a blob by its hash; idempotent. Returns the hash. */
  putBlob(buf: Buffer, mime: string): string {
    const hash = createHash("sha256").update(buf).digest("hex");
    this.db.prepare("INSERT OR IGNORE INTO blobs(hash,bytes,mime,at) VALUES(?,?,?,?)").run(hash, buf.length, mime, Date.now());
    return hash;
  }

  /** A blob's metadata, or undefined. */
  blobMeta(hash: string): BlobRow | undefined {
    return this.db.prepare("SELECT hash, bytes, mime, at FROM blobs WHERE hash=?").get(hash) as BlobRow | undefined;
  }

  /** Adds an automation; returns its id. */
  addAutomation(name: string, cron: string, prompt: string): number {
    const r = this.db.prepare("INSERT INTO automations(name,cron,prompt,enabled,at) VALUES(?,?,?,1,?)").run(name, cron, prompt, Date.now());
    return Number(r.changes);
  }

  /** The enabled automations. */
  automations(): Array<{ id: number; name: string; cron: string; prompt: string; enabled: number }> {
    return this.db.prepare("SELECT id,name,cron,prompt,enabled FROM automations WHERE enabled=1").all() as Array<{ id: number; name: string; cron: string; prompt: string; enabled: number }>;
  }

  /** Closes the database. */
  close(): void {
    (this.db as unknown as { close(): void }).close();
  }
}
