/**
 * KesherAI daemon store: SQLite WAL with per-part message rows and content-addressed media blobs.
 *
 * Why this shape:
 * - Per-part rows let one assistant turn carry text, tool calls and tool results as separate addressable pieces
 *   (the UI, ACP and MCP all need to reference a single part without re-streaming the whole message).
 * - Media blobs are keyed by sha256 so the same picture/audio/video is stored once even when many messages reuse it,
 *   and an external backup/sync can dedupe across machines by hash alone.
 * - WAL mode keeps writers (agent loop, automations) from blocking readers (REST, WebSocket fans) on the same file.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface MessagePartRow {
  id: number;
  chatId: string;
  messageId: string;
  role: "user" | "assistant" | "system" | "tool";
  kind: "text" | "tool-call" | "tool-result" | "media";
  content?: string | null;
  blobHash?: string | null;
  meta?: string | null;
  createdAt: number;
}

export interface BlobRow {
  hash: string;
  mime: string;
  size: number;
  path: string;
  createdAt: number;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant','system','tool')),
  kind TEXT NOT NULL CHECK(kind IN ('text','tool-call','tool-result','media')),
  content TEXT,
  blob_hash TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(blob_hash) REFERENCES blobs(hash)
);

CREATE INDEX IF NOT EXISTS messages_chat_created ON messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS messages_message ON messages(message_id);

CREATE TABLE IF NOT EXISTS blobs (
  hash TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

export interface StoreDeps {
  db: DatabaseSync;
  /** Where media blobs live on disk; the store only records the relative path under this root. */
  blobRoot: string;
}

export class DaemonStore {
  private readonly db: DatabaseSync;
  readonly blobRoot: string;

  constructor(deps: StoreDeps) {
    this.db = deps.db;
    this.blobRoot = deps.blobRoot;
    this.db.exec(SCHEMA);
  }

  addMessage(part: Omit<MessagePartRow, "id" | "createdAt">): MessagePartRow {
    const stmt = this.db.prepare(
      "INSERT INTO messages (chat_id, message_id, role, kind, content, blob_hash, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const now = Date.now();
    const info = stmt.run(
      part.chatId,
      part.messageId,
      part.role,
      part.kind,
      part.content ?? null,
      part.blobHash ?? null,
      part.meta ?? null,
      now,
    );
    return {
      id: Number(info.lastInsertRowid),
      chatId: part.chatId,
      messageId: part.messageId,
      role: part.role,
      kind: part.kind,
      content: part.content ?? null,
      blobHash: part.blobHash ?? null,
      meta: part.meta ?? null,
      createdAt: now,
    };
  }

  listMessages(chatId: string, limit = 100, before?: number): MessagePartRow[] {
    const sql = before
      ? "SELECT id, chat_id AS chatId, message_id AS messageId, role, kind, content, blob_hash AS blobHash, meta, created_at AS createdAt FROM messages WHERE chat_id = ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT ?"
      : "SELECT id, chat_id AS chatId, message_id AS messageId, role, kind, content, blob_hash AS blobHash, meta, created_at AS createdAt FROM messages WHERE chat_id = ? ORDER BY created_at DESC, id DESC LIMIT ?";
    const rows = before
      ? this.db.prepare(sql).all(chatId, before, limit)
      : this.db.prepare(sql).all(chatId, limit);
    return (rows as MessagePartRow[]).reverse();
  }

  registerBlob(blob: Omit<BlobRow, "createdAt">): BlobRow {
    const stmt = this.db.prepare("INSERT OR IGNORE INTO blobs (hash, mime, size, path, created_at) VALUES (?, ?, ?, ?, ?)");
    const now = Date.now();
    stmt.run(blob.hash, blob.mime, blob.size, blob.path, now);
    return { ...blob, createdAt: now };
  }

  getBlob(hash: string): BlobRow | undefined {
    const row = this.db
      .prepare("SELECT hash, mime, size, path, created_at AS createdAt FROM blobs WHERE hash = ?")
      .get(hash) as BlobRow | undefined;
    return row;
  }

  static hashBytes(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
  }
}