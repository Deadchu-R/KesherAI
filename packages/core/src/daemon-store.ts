/**
 * The daemon's store (core split, task r-20261205-269): a SQLite database in WAL mode holding the daemon's
 * conversations as one row per message part (text, tool call, image ref…), and media blobs saved by their content
 * address (sha256), so the same picture stored twice takes room once.
 *
 * `node:sqlite` (built into Node 22.13+) needs no package — the project does not add dependencies
 * (AGENTS.md), and the daemon is a standalone Node process, so the Node 20 desktop runtime is out of scope here.
 */

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** One message part as {@link DaemonStore.parts} returns it. */
export interface DaemonPart {
  id: number;
  /** The conversation it belongs to. */
  conversation: string;
  /** Position of the message in the conversation (0-based). */
  message: number;
  /** Position of the part inside its message (0-based). */
  part: number;
  /** `user`, `assistant`, `system` or a tool role. */
  role: string;
  /** `text`, `tool_call`, `tool_result`, `image_ref`, `json`. */
  kind: string;
  /** The part's content: text for `text`, JSON for the rest. */
  content: string;
  /** For media parts: the sha256 the blob is stored under. */
  blob?: string;
  /** When it was written (ms since 1970). */
  at: number;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation TEXT NOT NULL,
    message INTEGER NOT NULL,
    part INTEGER NOT NULL,
    role TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    blob TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS parts_conv ON parts (conversation, message, part);
  CREATE TABLE IF NOT EXISTS blobs (
    sha256 TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    at INTEGER NOT NULL
  );
`;

/** The smallest piece of `node:sqlite` used here (so the type does not need the module at build time). */
interface Db {
  exec(sql: string): void;
  prepare(sql: string): { run(...p: unknown[]): unknown; get(...p: unknown[]): unknown; all(...p: unknown[]): unknown[] };
  close(): void;
}

/**
 * The daemon's SQLite store (WAL mode): per-part message rows and content-addressed media blobs.
 */
export class DaemonStore {
  private readonly db: Db;

  /** @param file - Path of the database file (its folder is made when missing). */
  constructor(file: string) {
    mkdirSync(join(file, ".."), { recursive: true });
    this.db = new DatabaseSync(file) as unknown as Db;
    // WAL: readers do not block the writer, and a crash leaves the last checkpoint.
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA);
  }

  /** Appends one message part; returns its row id. */
  appendPart(p: { conversation: string; message: number; part: number; role: string; kind: string; content: string; blob?: string; at?: number }): number {
    const r = this.db.prepare("INSERT INTO parts (conversation, message, part, role, kind, content, blob, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(p.conversation, p.message, p.part, p.role, p.kind, p.content, p.blob ?? null, p.at ?? Date.now()) as { lastInsertRowid: number | bigint };
    return Number(r.lastInsertRowid);
  }

  /** Every part of a conversation, in order. */
  parts(conversation: string): DaemonPart[] {
    return this.db.prepare("SELECT id, conversation, message, part, role, kind, content, blob, at FROM parts WHERE conversation = ? ORDER BY message, part").all(conversation) as DaemonPart[];
  }

  /** Saves a media blob under its sha256 content address (idempotent); returns the address. */
  putBlob(data: Buffer, kind = "application/octet-stream"): string {
    const sha256 = createHash("sha256").update(data).digest("hex");
    this.db.prepare("INSERT OR IGNORE INTO blobs (sha256, kind, bytes, at) VALUES (?, ?, ?, ?)").run(sha256, kind, data.length, Date.now());
    return sha256;
  }

  /** A blob's metadata, or undefined when no blob is stored under the address. */
  blobInfo(sha256: string): { sha256: string; kind: string; bytes: number; at: number } | undefined {
    return this.db.prepare("SELECT sha256, kind, bytes, at FROM blobs WHERE sha256 = ?").get(sha256) as { sha256: string; kind: string; bytes: number; at: number } | undefined;
  }

  /** Deletes a conversation's parts (blobs stay — they may be shared). */
  deleteConversation(conversation: string): void {
    this.db.prepare("DELETE FROM parts WHERE conversation = ?").run(conversation);
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}
