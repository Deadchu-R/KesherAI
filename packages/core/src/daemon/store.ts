/**
 * The daemon's SQLite WAL store (task r-20261205-269): conversations with per-part
 * message rows and content-addressed media blobs, opened with WAL journal mode.
 * Uses `node:sqlite` (Node 22.13+), following the pattern of
 * `packages/core/src/telemetry-db.ts`; a `:memory:` path serves tests.
 */

import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

/** One part of a message: text, or a reference to a media blob. */
export interface MessagePart {
  /** Part type: `text` or `media`. */
  kind: "text" | "media";
  /** For text parts, the text; for media parts, the blob's content hash. */
  content: string;
  /** Optional MIME type (media parts). */
  mime?: string;
}

/** One message: a role and an ordered list of parts. */
export interface DaemonMessage {
  id: number;
  /** The conversation it belongs to. */
  conversationId: string;
  /** The message role: `user`, `assistant`, `system` or `tool`. */
  role: string;
  /** Ordered parts of the message. */
  parts: MessagePart[];
  /** When it was stored (ms since 1970). */
  at: number;
}

/** The conversations table. */
const CONVERSATIONS_SCHEMA = `CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
)`;

/** One row per message part, so a big message never sits in one cell. */
const MESSAGES_SCHEMA = `CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  role TEXT NOT NULL,
  at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  mime TEXT
)`;

/** Content-addressed media blobs: the hash is the address. */
const BLOBS_SCHEMA = `CREATE TABLE IF NOT EXISTS media_blobs (
  hash TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
)`;

/**
 * SHA-256 of bytes: the content address of a blob.
 *
 * @param data - The blob's bytes.
 * @returns The hex digest used as the blob's address.
 */
export function blobHash(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The daemon store: SQLite in WAL mode, conversations / message parts / media blobs. */
export class DaemonStore {
  private readonly db: DatabaseSync;

  /**
   * Opens (or creates) the database, enables WAL, and makes sure the tables exist.
   *
   * @param file - The SQLite file's path (`:memory:` for tests).
   * @param now - The clock; injectable for tests.
   */
  private readonly now: () => number;

  /**
   * Opens (or creates) the database, enables WAL, and makes sure the tables exist.
   *
   * @param file - The SQLite file's path (`:memory:` for tests).
   * @param now - The clock; injectable for tests.
   */
  constructor(file: string, now: () => number = Date.now) {
    this.now = now;
    this.db = new DatabaseSync(file);
    try {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA foreign_keys = ON");
    } catch {
      // `:memory:` and some runtimes: WAL may not apply; best effort.
    }
    this.db.exec(CONVERSATIONS_SCHEMA);
    this.db.exec(MESSAGES_SCHEMA);
    this.db.exec(BLOBS_SCHEMA);
  }

  /**
   * Creates a conversation (or returns the existing one's id).
   *
   * @param id - The conversation's id.
   * @param title - An optional title.
   * @returns The conversation id.
   */
  createConversation(id: string, title = ""): string {
    this.db.prepare("INSERT OR IGNORE INTO conversations (id, title, created_at) VALUES (?, ?, ?)").run(id, title, this.now());
    return id;
  }

  /**
   * Stores one message with its parts.
   *
   * @param conversationId - The conversation's id (created when missing).
   * @param role - The message role.
   * @param parts - The ordered parts.
   * @returns The stored message.
   */
  appendMessage(conversationId: string, role: string, parts: MessagePart[]): DaemonMessage {
    this.createConversation(conversationId);
    const at = this.now();
    for (let seq = 0; seq < parts.length; seq++) {
      const p = parts[seq]!;
      this.db
        .prepare("INSERT INTO messages (conversation_id, role, at, seq, kind, content, mime) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(conversationId, role, at, seq, p.kind, p.content, p.mime ?? null);
    }
    return { id: 0, conversationId, role, parts, at };
  }

  /**
   * Lists a conversation's messages, parts assembled in order.
   *
   * @param conversationId - The conversation's id.
   * @returns The messages, oldest first, with their parts.
   */
  messages(conversationId: string): DaemonMessage[] {
    const rows = this.db
      .prepare("SELECT id, conversation_id, role, at, seq, kind, content, mime FROM messages WHERE conversation_id = ? ORDER BY id, seq")
      .all(conversationId) as Array<{ id: number; conversation_id: string; role: string; at: number; seq: number; kind: string; content: string; mime: string | null }>;
    const byId = new Map<number, DaemonMessage>();
    for (const r of rows) {
      let m = byId.get(r.id);
      if (!m) {
        m = { id: r.id, conversationId: r.conversation_id, role: r.role, parts: [], at: r.at };
        byId.set(r.id, m);
      }
      m.parts.push({ kind: r.kind as MessagePart["kind"], content: r.content, ...(r.mime ? { mime: r.mime } : {}) });
    }
    return [...byId.values()];
  }

  /**
   * Stores bytes as a content-addressed blob (idempotent: the same bytes share one row).
   *
   * @param data - The blob's bytes (or a text string).
   * @param mime - The MIME type.
   * @returns The blob's content hash (its address).
   */
  putBlob(data: Uint8Array | string, mime: string): string {
    const hash = blobHash(data);
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    this.db
      .prepare("INSERT OR IGNORE INTO media_blobs (hash, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(hash, mime, buf.length, buf, this.now());
    return hash;
  }

  /**
   * Reads a blob by its content hash.
   *
   * @param hash - The blob's hash (from {@link putBlob}).
   * @returns Its bytes and MIME type, or undefined when absent.
   */
  getBlob(hash: string): { data: Uint8Array; mime: string } | undefined {
    const r = this.db.prepare("SELECT data, mime FROM media_blobs WHERE hash = ?").get(hash) as { data: Uint8Array; mime: string } | undefined;
    return r ? { data: new Uint8Array(r.data), mime: r.mime } : undefined;
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}
