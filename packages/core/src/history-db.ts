/**
 * The PC's local history (task r-20261203-17): every chat, inbox task and research result is copied into one store
 * on this computer, so it survives when a task leaves the board, a chat is moved, or a research file is renamed, and
 * it can be read back (and searched) from one place: `GET /api/history` (routes/history.ts).
 *
 * Storage: a SQLite file (`history.db`) through `node:sqlite`, built into Node 22.13+ (no package). The desktop app's
 * Electron 33 runs Node 20, which has no `node:sqlite`; there the same store falls back to one JSON file per item under
 * `history/` (gzip above 64 KB, the library's own encoding). Both backends answer the same {@link HistoryStore}.
 *
 * What is kept: a chat's title and the text of its user and assistant messages (not tool outputs, pictures or
 * events, which stay in the library's own file); a task's title, goal, acceptance, summary, note and research report
 * with its status; a research report's Markdown. Incognito and test chats are never copied. Deleting a chat deletes
 * its history row too.
 *
 * Change feed (for the phone's own copy): every write gets the next change number (`seq`), and a deletion leaves a
 * small tombstone with its own number, so `GET /api/history/changes?since=N` sends only what changed after N.
 */

import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import type { Conversation, InboxTaskView } from "@kesher/shared";
import { encodeJson } from "./library.js";
import { words } from "./knowledge.js";
import { guestLabelOf } from "./shared-chat.js";

/** A searchable event excerpt and its original location in the chat. */
export type ChatSearchPassage = { text: string; seq: number; role: "user" | "assistant"; guest?: string; wordCount?: number };

/** Cuts the user and assistant events of a chat into the excerpts used for past-chat search. */
export function chatSearchPassages(c: Pick<Conversation, "events"> | undefined): ChatSearchPassage[] {
  const passages: ChatSearchPassage[] = [];
  for (const e of c?.events ?? []) {
    if ((e.type !== "user" && e.type !== "assistant") || !e.text.trim()) continue;
    const guest = e.type === "user" ? guestLabelOf(e.text) : undefined;
    const text = guest ? guest.text : e.text;
    for (let i = 0; i < text.length; i += 1200) {
      const part = text.slice(i, i + 1400);
      passages.push({ text: part, seq: e.seq, role: e.type, wordCount: words(part).length, ...(guest ? { guest: guest.name } : {}) });
    }
  }
  return passages;
}

type ChatStamp = { id: string; updatedAt: string };
type ChatCandidates = { byChat: Map<string, ChatSearchPassage[]>; count: number; wordCount: number };
type ChatIndexReader = { candidates(chats: ChatStamp[], terms: string[]): ChatCandidates | undefined };
interface ChatIndex extends ChatIndexReader {
  stamps(): Map<string, string>;
  replace(id: string, c?: Conversation): void;
}
const chatIndexes = new WeakMap<object, ChatIndexReader>();

/** Returns the past-chat index attached by history wiring to this library, when SQLite is available. */
export function chatSearchIndex(library: object): ChatIndexReader | undefined {
  return chatIndexes.get(library);
}

/** What a history row holds. */
export type HistoryKind = "chat" | "task" | "research";

/** The kinds, for checking a request. */
export const HISTORY_KINDS: readonly HistoryKind[] = ["chat", "task", "research"];

/** One item of history, as stored and as `get` returns it. */
export interface HistoryItem {
  kind: HistoryKind;
  /** The chat id, task id or research file name. */
  id: string;
  title: string;
  /** When the item itself last changed (ISO 8601). */
  updatedAt: string;
  /** The readable text (what search looks in). */
  text: string;
  /** A few small fields per kind (a task's status, a chat's kind and model…). */
  meta?: Record<string, unknown>;
}

/** One line of a history list: the item without its text, and a short passage. */
export interface HistorySummary {
  kind: HistoryKind;
  id: string;
  title: string;
  updatedAt: string;
  /** The start of the text, or the passage around the searched words. */
  snippet: string;
  meta?: Record<string, unknown>;
}

/** What a list asks for. */
export interface HistoryQuery {
  kind?: HistoryKind;
  /** Words to look for in the title and text (case-insensitive substring). */
  q?: string;
  /** Only items updated before this time (ISO 8601), for paging. */
  before?: string;
  /** At most this many (1–200, default 50). */
  limit?: number;
}

/** One entry of the change feed: an item written (with its text) or removed (a tombstone). */
export interface HistoryChange {
  /** The change number (grows with every write and deletion). */
  seq: number;
  kind: HistoryKind;
  id: string;
  /** The item is gone. */
  deleted?: true;
  /** The item with its text (absent for a deletion). */
  item?: HistoryItem;
}

/** What a change-feed read asks for. */
export interface HistoryChangesQuery {
  /** Only changes after this number (0 or absent: from the start). */
  since?: number;
  /** At most this many changes (1–500, default 200). */
  limit?: number;
  /** About this many bytes of text and titles at most (64 KB–4 MB, default 1 MB); one change is always sent. */
  maxBytes?: number;
}

/** One page of the change feed. */
export interface HistoryChangesPage {
  changes: HistoryChange[];
  /** The cursor for the next read (the last change's number, or `since` when there was none). */
  next: number;
  /** More changes wait after `next`. */
  more: boolean;
  /**
   * The newest change number on this computer. A copy whose cursor is bigger than this was made from another (or a
   * recreated) history and starts again from 0.
   */
  last: number;
}

/** The store both backends answer. */
export interface HistoryStore {
  /** The optional event passage index maintained alongside the history feed. */
  readonly chatIndex?: ChatIndex;
  /** `sqlite` (history.db) or `files` (the Node 20 fallback). */
  readonly backend: "sqlite" | "files";
  /**
   * Adds or replaces an item.
   *
   * @param item - The item.
   */
  put(item: HistoryItem): Promise<void>;
  /**
   * Removes an item (nothing when absent).
   *
   * @param kind - Its kind.
   * @param id - Its id.
   */
  remove(kind: HistoryKind, id: string): Promise<void>;
  /**
   * One item with its text.
   *
   * @param kind - Its kind.
   * @param id - Its id.
   */
  get(kind: HistoryKind, id: string): Promise<HistoryItem | undefined>;
  /**
   * Items newest first, without their text.
   *
   * @param query - Kind, words, paging.
   */
  list(query?: HistoryQuery): Promise<HistorySummary[]>;
  /**
   * The `updatedAt` of every stored item of a kind, by id (to skip unchanged items at start-up).
   *
   * @param kind - The kind.
   */
  stamps(kind: HistoryKind): Promise<Map<string, string>>;
  /**
   * The changes after a change number, oldest first, in a bounded page.
   *
   * @param query - The cursor and the page's size.
   */
  changes(query?: HistoryChangesQuery): Promise<HistoryChangesPage>;
  /** Closes the file. */
  close(): void;
}

/** The biggest text kept for one item (a very long chat keeps its first 2 MB of text). */
export const MAX_HISTORY_TEXT = 2 * 1024 * 1024;
const SNIPPET = 160;
/** A search of the SQLite history runs this long, then lets the server answer other requests. */
const SEARCH_SLICE_MS = 10;

/**
 * Whether a string is a valid history kind.
 *
 * @param v - Anything from a request.
 */
export function isHistoryKind(v: unknown): v is HistoryKind {
  return typeof v === "string" && (HISTORY_KINDS as readonly string[]).includes(v);
}

/**
 * The passage of a text around the first place the words appear, or its start when there are none or no match.
 *
 * @param text - The item's text.
 * @param q - The searched words.
 */
export function snippetOf(text: string, q?: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = q ? flat.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return flat.slice(0, SNIPPET);
  const start = Math.max(0, at - 50);
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + SNIPPET)}`;
}

/**
 * A copy of a string that owns its characters. V8 keeps a `slice` as a view into the string it came from, so a short
 * snippet kept in memory would keep the whole text of its item alive.
 */
function ownCopy(s: string): string {
  return JSON.parse(JSON.stringify(s)) as string;
}

function clampLimit(n: number | undefined): number {
  return Math.min(200, Math.max(1, Math.floor(n ?? 50) || 50));
}

/** The head of a change before its text is read: its number, key, whether it is a deletion and its size. */
interface ChangeHead {
  seq: number;
  kind: HistoryKind;
  id: string;
  deleted: boolean;
  size: number;
}

/**
 * Which changes go into one page: oldest first, at most `limit`, and stopping before the byte cap (one always goes).
 *
 * @param heads - The changes after the cursor, oldest first (one more than the limit is enough to know `more`).
 * @param query - The page's size.
 */
function pickPage(heads: ChangeHead[], query: HistoryChangesQuery): { picked: ChangeHead[]; more: boolean } {
  const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? 200) || 200));
  const cap = Math.min(4 * 1024 * 1024, Math.max(64 * 1024, Math.floor(query.maxBytes ?? 1024 * 1024) || 1024 * 1024));
  const picked: ChangeHead[] = [];
  let bytes = 0;
  for (const h of heads) {
    if (picked.length >= limit || (picked.length > 0 && bytes + h.size > cap)) return { picked, more: true };
    picked.push(h);
    bytes += h.size + 64;
  }
  return { picked, more: false };
}

/** The cursor from a request: a whole number ≥ 0. */
function sinceOf(query: HistoryChangesQuery): number {
  const n = Math.floor(query.since ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * A chat as a history item: its title and the text of its user and assistant messages. Incognito and test chats
 * give `undefined` (never copied).
 *
 * @param c - The saved conversation.
 */
export function chatHistoryItem(c: Conversation): HistoryItem | undefined {
  if (c.incognito || c.test) return undefined;
  const lines: string[] = [];
  for (const m of c.messages ?? []) {
    if ((m.role !== "user" && m.role !== "assistant") || !m.content?.trim()) continue;
    lines.push(`${m.role === "user" ? "User" : "Assistant"}: ${m.content.trim()}`);
  }
  return {
    kind: "chat",
    id: c.id,
    title: c.title || "",
    updatedAt: c.updatedAt,
    text: lines.join("\n\n").slice(0, MAX_HISTORY_TEXT),
    meta: { chatKind: c.kind, modelId: c.modelId, projectId: c.projectId, createdAt: c.createdAt, messages: lines.length },
  };
}

/**
 * The time a task last changed: the latest of its start, end, last failure and when it was added (ms → ISO).
 *
 * @param t - The task.
 */
export function taskUpdatedAt(t: Pick<InboxTaskView, "addedAt" | "startedAt" | "endedAt" | "lastFail">): string {
  const at = Math.max(t.addedAt ?? 0, t.startedAt ?? 0, t.endedAt ?? 0, t.lastFail?.at ?? 0);
  return new Date(at).toISOString();
}

/**
 * An inbox task as a history item: what was asked, what came back (summary, note, research report) and its status.
 * The diff and the step log are left out (they stay on the task's branch and in the inbox).
 *
 * @param t - The task as the inbox lists it.
 */
export function taskHistoryItem(t: InboxTaskView): HistoryItem {
  const parts = [t.goal, t.acceptance && `Acceptance: ${t.acceptance}`, t.summary && `Summary: ${t.summary}`, t.note && `Note: ${t.note}`, t.researchReport];
  return {
    kind: "task",
    id: t.id,
    title: t.title,
    updatedAt: taskUpdatedAt(t),
    text: parts.filter((p): p is string => !!p && !!p.trim()).join("\n\n").slice(0, MAX_HISTORY_TEXT),
    meta: { status: t.status, taskKind: t.kind ?? "code", runBy: t.runBy, branch: t.branch, from: t.from, risk: t.risk, pushed: t.pushed, headSha: t.headSha, category: t.category },
  };
}

/**
 * A research report (a Markdown file of the research library) as a history item; the title is its first `# ` line.
 *
 * @param name - The file name without `.md`.
 * @param text - The report.
 * @param updatedAt - When it was written (ISO 8601).
 */
export function researchHistoryItem(name: string, text: string, updatedAt: string): HistoryItem {
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? name;
  return { kind: "research", id: name, title, updatedAt, text: text.slice(0, MAX_HISTORY_TEXT) };
}

/**
 * The fields of a task that, when they change, mean its history row should be written again.
 *
 * @param t - The task.
 */
export function taskFingerprint(t: InboxTaskView): string {
  return JSON.stringify([t.status, t.title, t.endedAt, t.startedAt, t.summary, t.note, t.researchReport?.length, t.pushed, t.headSha, t.lastFail?.at]);
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS history (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  meta TEXT,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS history_updated ON history (updated_at DESC);
CREATE INDEX IF NOT EXISTS history_kind_updated ON history (kind, updated_at DESC);
CREATE TABLE IF NOT EXISTS history_deleted (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS history_deleted_seq ON history_deleted (seq);`;

type Row = { kind: HistoryKind; id: string; title: string; updated_at: string; text: string; meta: string | null };

function parseMeta(meta: string | null): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  try {
    return JSON.parse(meta) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Versioned separately from the history feed so rebuilding search leaves its change numbers intact. */
const CHAT_SEARCH_TABLES = ["chat_search_v1", "chat_passage_v1", "chat_term_v1"];

class SqliteChatIndex implements ChatIndex {
  constructor(private readonly db: DatabaseSync) {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN (?, ?, ?)").all(...CHAT_SEARCH_TABLES);
    db.exec("BEGIN");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chat_search_v1 (
          id TEXT PRIMARY KEY, stamp TEXT NOT NULL, count INTEGER NOT NULL, words INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS chat_passage_v1 (
          id TEXT NOT NULL, position INTEGER NOT NULL, passage TEXT NOT NULL,
          PRIMARY KEY (id, position)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS chat_term_v1 (
          id TEXT NOT NULL, position INTEGER NOT NULL, term TEXT NOT NULL,
          PRIMARY KEY (id, position, term)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS chat_term_lookup_v1 ON chat_term_v1 (term);
      `);
      // A recreated table cannot certify that the old index covers any chat.
      if (tables.length !== CHAT_SEARCH_TABLES.length) db.exec("DELETE FROM chat_search_v1");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  stamps(): Map<string, string> {
    const rows = this.db.prepare("SELECT id, stamp FROM chat_search_v1").all() as Array<{ id: string; stamp: string }>;
    return new Map(rows.map((r) => [r.id, r.stamp]));
  }

  replace(id: string, c?: Conversation): void {
    const passages = c ? chatSearchPassages(c) : [];
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM chat_search_v1 WHERE id = ?").run(id);
      this.db.prepare("DELETE FROM chat_passage_v1 WHERE id = ?").run(id);
      this.db.prepare("DELETE FROM chat_term_v1 WHERE id = ?").run(id);
      if (c) {
        const save = this.db.prepare("INSERT INTO chat_passage_v1 VALUES (?, ?, ?)");
        const add = this.db.prepare("INSERT INTO chat_term_v1 SELECT ?, ?, value FROM json_each(?)");
        let wordCount = 0;
        for (const [position, passage] of passages.entries()) {
          save.run(id, position, JSON.stringify(passage));
          add.run(id, position, JSON.stringify([...new Set(words(passage.text))]));
          wordCount += passage.wordCount ?? 0;
        }
        this.db.prepare("INSERT INTO chat_search_v1 VALUES (?, ?, ?, ?)").run(id, c.updatedAt, passages.length, wordCount);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  candidates(chats: ChatStamp[], terms: string[]): ChatCandidates | undefined {
    try {
      const ids = JSON.stringify(chats.map((c) => c.id));
      const headers = this.db.prepare("SELECT * FROM chat_search_v1 WHERE id IN (SELECT value FROM json_each(?))")
        .all(ids) as Array<{ id: string; stamp: string; count: number; words: number }>;
      if (headers.some((r) => !Number.isSafeInteger(r.count) || r.count < 0
        || !Number.isSafeInteger(r.words) || r.words < 0)) return undefined;
      const stamps = new Map(headers.map((r) => [r.id, r.stamp]));
      if (chats.some((c) => stamps.get(c.id) !== c.updatedAt)) return undefined;
      // First find the matching passage positions, then load each passage once even if several terms hit it.
      const rows = this.db.prepare(`
        SELECT p.id, p.passage FROM (
          SELECT DISTINCT id, position FROM chat_term_v1
          WHERE term IN (SELECT value FROM json_each(?)) AND id IN (SELECT value FROM json_each(?))
        ) AS m LEFT JOIN chat_passage_v1 AS p ON p.id = m.id AND p.position = m.position
        ORDER BY p.id, p.position
      `).all(JSON.stringify(terms), ids) as Array<{ id: string; passage: string | null }>;
      const byChat = new Map<string, ChatSearchPassage[]>();
      for (const row of rows) {
        if (row.passage === null) return undefined;
        const p = JSON.parse(row.passage) as ChatSearchPassage;
        if (typeof p.text !== "string" || !Number.isSafeInteger(p.seq) || !Number.isSafeInteger(p.wordCount)
          || (p.role !== "user" && p.role !== "assistant") || (p.guest !== undefined && typeof p.guest !== "string")) return undefined;
        const found = byChat.get(row.id);
        if (found) found.push(p);
        else byChat.set(row.id, [p]);
      }
      return {
        byChat,
        count: headers.reduce((n, r) => n + r.count, 0),
        wordCount: headers.reduce((n, r) => n + r.words, 0),
      };
    } catch {
      return undefined;
    }
  }
}

/** The SQLite backend (`history.db`). */
export class SqliteHistoryStore implements HistoryStore {
  readonly backend = "sqlite" as const;
  /** Past-chat search is optional even when the history table is usable. */
  readonly chatIndex?: ChatIndex;
  /** The last change number given. */
  private seq = 0;

  /**
   * Uses an open database and makes sure the `history` table exists (WAL, so a reader never waits for a write).
   *
   * @param db - The database (`new DatabaseSync(file)`).
   * @param now - The clock; injectable for tests.
   */
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now,
  ) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
    } catch {
      // `:memory:` and some file systems keep their own journal mode.
    }
    db.exec(SCHEMA);
    // A history.db from before the change feed gets its `seq` column, and its rows numbers in the order they changed.
    const cols = db.prepare("PRAGMA table_info(history)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "seq")) db.exec("ALTER TABLE history ADD COLUMN seq INTEGER");
    db.exec("CREATE INDEX IF NOT EXISTS history_seq ON history (seq)");
    const top = db.prepare("SELECT max(s) AS s FROM (SELECT max(seq) AS s FROM history UNION ALL SELECT max(seq) FROM history_deleted)").get() as { s: number | null } | undefined;
    this.seq = Number(top?.s ?? 0);
    const legacy = db.prepare("SELECT kind, id FROM history WHERE seq IS NULL ORDER BY updated_at, kind, id").all() as Array<{ kind: string; id: string }>;
    if (legacy.length) {
      const set = db.prepare("UPDATE history SET seq = ? WHERE kind = ? AND id = ?");
      db.exec("BEGIN");
      try {
        for (const r of legacy) set.run(++this.seq, r.kind, r.id);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
    try {
      this.chatIndex = new SqliteChatIndex(db);
    } catch {
      // History remains usable if the optional search index cannot be opened.
    }
  }

  /** {@inheritDoc HistoryStore.put} */
  async put(item: HistoryItem): Promise<void> {
    this.db
      .prepare("INSERT OR REPLACE INTO history (kind, id, title, updated_at, saved_at, text, meta, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(item.kind, item.id, item.title, item.updatedAt, this.now(), item.text, item.meta ? JSON.stringify(item.meta) : null, ++this.seq);
    this.db.prepare("DELETE FROM history_deleted WHERE kind = ? AND id = ?").run(item.kind, item.id);
  }

  /** {@inheritDoc HistoryStore.remove} */
  async remove(kind: HistoryKind, id: string): Promise<void> {
    const gone = this.db.prepare("DELETE FROM history WHERE kind = ? AND id = ?").run(kind, id);
    // Only a row that was there leaves a tombstone (an incognito chat's saves remove nothing, again and again).
    if (Number(gone.changes) > 0) this.db.prepare("INSERT OR REPLACE INTO history_deleted (kind, id, seq) VALUES (?, ?, ?)").run(kind, id, ++this.seq);
  }

  /** {@inheritDoc HistoryStore.get} */
  async get(kind: HistoryKind, id: string): Promise<HistoryItem | undefined> {
    const r = this.db.prepare("SELECT kind, id, title, updated_at, text, meta FROM history WHERE kind = ? AND id = ?").get(kind, id) as Row | undefined;
    return r ? { kind: r.kind, id: r.id, title: r.title, updatedAt: r.updated_at, text: r.text, meta: parseMeta(r.meta) } : undefined;
  }

  /**
   * The newest rows that have the words. `node:sqlite` is synchronous and a row's text may be 2 MB, so the rows are
   * looked at one by one, newest first, and the server gets a turn every {@link SEARCH_SLICE_MS}.
   */
  private async search(q: string, filter: string, args: string[], limit: number): Promise<Row[]> {
    const keys = this.db.prepare(`SELECT kind, id FROM history ${filter} ORDER BY updated_at DESC`).all(...args) as Array<{ kind: string; id: string }>;
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const match = this.db.prepare(
      "SELECT kind, id, title, updated_at, text, meta FROM history WHERE kind = ? AND id = ? AND (title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')",
    );
    const found: Row[] = [];
    let since = performance.now();
    for (const key of keys) {
      const row = match.get(key.kind, key.id, like, like) as Row | undefined;
      if (row && found.push(row) >= limit) break;
      if (performance.now() - since >= SEARCH_SLICE_MS) {
        await new Promise<void>((done) => setImmediate(done));
        since = performance.now();
      }
    }
    return found;
  }

  /** {@inheritDoc HistoryStore.list} */
  async list(query: HistoryQuery = {}): Promise<HistorySummary[]> {
    const where: string[] = [];
    const args: string[] = [];
    if (query.kind) {
      where.push("kind = ?");
      args.push(query.kind);
    }
    if (query.before) {
      where.push("updated_at < ?");
      args.push(query.before);
    }
    const q = query.q?.trim();
    const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
    let rows: Row[];
    if (q) rows = await this.search(q, filter, args, clampLimit(query.limit));
    else {
      // Only the start of the text is read.
      const sql = `SELECT kind, id, title, updated_at, substr(text, 1, ${SNIPPET * 2}) AS text, meta FROM history ${filter} ORDER BY updated_at DESC LIMIT ${clampLimit(query.limit)}`;
      rows = this.db.prepare(sql).all(...args) as Row[];
    }
    return rows.map((r) => ({ kind: r.kind, id: r.id, title: r.title, updatedAt: r.updated_at, snippet: snippetOf(r.text, q), meta: parseMeta(r.meta) }));
  }

  /** {@inheritDoc HistoryStore.stamps} */
  async stamps(kind: HistoryKind): Promise<Map<string, string>> {
    const rows = this.db.prepare("SELECT id, updated_at FROM history WHERE kind = ?").all(kind) as Array<{ id: string; updated_at: string }>;
    return new Map(rows.map((r) => [r.id, r.updated_at]));
  }

  /** {@inheritDoc HistoryStore.changes} */
  async changes(query: HistoryChangesQuery = {}): Promise<HistoryChangesPage> {
    const since = sinceOf(query);
    const rows = this.db
      .prepare(
        `SELECT seq, kind, id, deleted, size FROM (
           SELECT seq, kind, id, 0 AS deleted, length(text) + length(title) + length(coalesce(meta, '')) AS size FROM history WHERE seq > ?
           UNION ALL SELECT seq, kind, id, 1 AS deleted, 0 AS size FROM history_deleted WHERE seq > ?
         ) ORDER BY seq LIMIT 501`,
      )
      .all(since, since) as Array<{ seq: number; kind: HistoryKind; id: string; deleted: number; size: number }>;
    const { picked, more } = pickPage(rows.map((r) => ({ seq: Number(r.seq), kind: r.kind, id: r.id, deleted: !!r.deleted, size: Number(r.size) })), query);
    const changes: HistoryChange[] = [];
    for (const h of picked) {
      if (h.deleted) changes.push({ seq: h.seq, kind: h.kind, id: h.id, deleted: true });
      else {
        const item = await this.get(h.kind, h.id);
        if (item) changes.push({ seq: h.seq, kind: h.kind, id: h.id, item });
      }
    }
    return { changes, next: picked.at(-1)?.seq ?? since, more, last: this.seq };
  }

  /** {@inheritDoc HistoryStore.close} */
  close(): void {
    try {
      this.db.close();
    } catch {
      // Already closed.
    }
  }
}

/** A file name for an id: letters, digits, `.`, `_` and `-` kept, anything else hex-escaped (no path can be built). */
function fileNameOf(id: string): string {
  return `${id.replace(/[^\w.-]|^\./g, (c) => `%${c.charCodeAt(0).toString(16)}`)}.json`;
}

/** A stored item file: the item and its change number. */
type StoredItem = HistoryItem & { seq?: number };

/**
 * The Node 20 backend: one JSON file per item under `<dir>/<kind>/` (with its change number), the tombstones of removed
 * items in `<dir>/deleted.json`, and a small index kept in memory.
 */
export class FileHistoryStore implements HistoryStore {
  readonly backend = "files" as const;
  private readonly index = new Map<string, HistorySummary & { search: string; seq: number; size: number }>();
  private readonly tombstones = new Map<string, { kind: HistoryKind; id: string; seq: number }>();
  private seq = 0;
  private saving: Promise<void> = Promise.resolve();
  private loaded?: Promise<void>;

  /** @param dir - The folder (`<data>/history`). */
  constructor(private readonly dir: string) {}

  private path(kind: HistoryKind, id: string): string {
    return join(this.dir, kind, fileNameOf(id));
  }

  private static async read(path: string): Promise<{ item: HistoryItem; seq?: number } | undefined> {
    try {
      const buf = await readFile(path);
      const text = buf[0] === 0x1f && buf[1] === 0x8b ? (await promisify(gunzip)(buf)).toString("utf8") : buf.toString("utf8");
      const { seq, ...item } = JSON.parse(text) as StoredItem;
      return isHistoryKind(item?.kind) && typeof item.id === "string" ? { item, seq: typeof seq === "number" ? seq : undefined } : undefined;
    } catch {
      return undefined;
    }
  }

  private async write(item: HistoryItem, seq: number): Promise<void> {
    await mkdir(join(this.dir, item.kind), { recursive: true });
    await writeFile(this.path(item.kind, item.id), await encodeJson({ ...item, seq } satisfies StoredItem));
  }

  /** Writes deleted.json (one write at a time, the newest state last). */
  private saveTombstones(): Promise<void> {
    this.saving = this.saving.then(async () => {
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, "deleted.json"), JSON.stringify([...this.tombstones.values()]));
    });
    return this.saving;
  }

  private remember(item: HistoryItem, seq: number): void {
    // The index keeps the title and the first 4 KB of text for search; a full search reads nothing from disk.
    this.index.set(`${item.kind}/${item.id}`, {
      kind: item.kind,
      id: item.id,
      title: item.title,
      updatedAt: item.updatedAt,
      snippet: ownCopy(snippetOf(item.text)),
      meta: item.meta,
      search: ownCopy(`${item.title}\n${item.text.slice(0, 4096)}`.toLowerCase()),
      seq,
      size: item.text.length + item.title.length + (item.meta ? JSON.stringify(item.meta).length : 0),
    });
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      const dead = await readFile(join(this.dir, "deleted.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => []);
      for (const t of Array.isArray(dead) ? (dead as Array<{ kind: unknown; id: unknown; seq: unknown }>) : []) {
        if (isHistoryKind(t?.kind) && typeof t.id === "string" && typeof t.seq === "number") {
          this.tombstones.set(`${t.kind}/${t.id}`, { kind: t.kind, id: t.id, seq: t.seq });
          this.seq = Math.max(this.seq, t.seq);
        }
      }
      const legacy: HistoryItem[] = [];
      for (const kind of HISTORY_KINDS) {
        const files = await readdir(join(this.dir, kind)).catch(() => [] as string[]);
        for (const f of files) {
          if (!f.endsWith(".json")) continue;
          const got = await FileHistoryStore.read(join(this.dir, kind, f));
          if (!got) continue;
          if (got.seq === undefined) legacy.push(got.item);
          else {
            this.remember(got.item, got.seq);
            this.seq = Math.max(this.seq, got.seq);
          }
        }
      }
      // Items from before the change feed get numbers in the order they changed, written once into their files.
      legacy.sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
      for (const item of legacy) {
        const seq = ++this.seq;
        this.remember(item, seq);
        await this.write(item, seq).catch(() => undefined);
      }
    })();
    return this.loaded;
  }

  /** {@inheritDoc HistoryStore.put} */
  async put(item: HistoryItem): Promise<void> {
    await this.load();
    const seq = ++this.seq;
    await this.write(item, seq);
    this.remember(item, seq);
    if (this.tombstones.delete(`${item.kind}/${item.id}`)) await this.saveTombstones();
  }

  /** {@inheritDoc HistoryStore.remove} */
  async remove(kind: HistoryKind, id: string): Promise<void> {
    await this.load();
    const key = `${kind}/${id}`;
    if (!this.index.delete(key)) return;
    this.tombstones.set(key, { kind, id, seq: ++this.seq });
    await rm(this.path(kind, id), { force: true });
    await this.saveTombstones();
  }

  /** {@inheritDoc HistoryStore.get} */
  async get(kind: HistoryKind, id: string): Promise<HistoryItem | undefined> {
    await this.load();
    return this.index.has(`${kind}/${id}`) ? (await FileHistoryStore.read(this.path(kind, id)))?.item : undefined;
  }

  /** {@inheritDoc HistoryStore.list} */
  async list(query: HistoryQuery = {}): Promise<HistorySummary[]> {
    await this.load();
    const q = query.q?.trim().toLowerCase();
    const found = [...this.index.values()].filter(
      (s) => (!query.kind || s.kind === query.kind) && (!query.before || s.updatedAt < query.before) && (!q || s.search.includes(q)),
    );
    found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return found.slice(0, clampLimit(query.limit)).map(({ search, seq: _seq, size: _size, ...s }) => ({ ...s, snippet: q ? snippetOf(search, q) : s.snippet }));
  }

  /** {@inheritDoc HistoryStore.stamps} */
  async stamps(kind: HistoryKind): Promise<Map<string, string>> {
    await this.load();
    return new Map([...this.index.values()].filter((s) => s.kind === kind).map((s) => [s.id, s.updatedAt]));
  }

  /** {@inheritDoc HistoryStore.changes} */
  async changes(query: HistoryChangesQuery = {}): Promise<HistoryChangesPage> {
    await this.load();
    const since = sinceOf(query);
    const heads: ChangeHead[] = [];
    for (const s of this.index.values()) if (s.seq > since) heads.push({ seq: s.seq, kind: s.kind, id: s.id, deleted: false, size: s.size });
    for (const t of this.tombstones.values()) if (t.seq > since) heads.push({ ...t, deleted: true, size: 0 });
    heads.sort((a, b) => a.seq - b.seq);
    const { picked, more } = pickPage(heads.slice(0, 501), query);
    const changes: HistoryChange[] = [];
    for (const h of picked) {
      if (h.deleted) changes.push({ seq: h.seq, kind: h.kind, id: h.id, deleted: true });
      else {
        // Removed while this page was read: its tombstone comes in a later page.
        const item = await this.get(h.kind, h.id);
        if (item) changes.push({ seq: h.seq, kind: h.kind, id: h.id, item });
      }
    }
    return { changes, next: picked.at(-1)?.seq ?? since, more, last: this.seq };
  }

  /** {@inheritDoc HistoryStore.close} */
  close(): void {
    // Nothing held open.
  }
}

/**
 * Opens the PC's history: `history.db` with `node:sqlite` when the runtime has it, else the `history/` folder.
 *
 * @param root - KesherAI's data folder.
 * @param sqlite - Loads `node:sqlite` (injectable, so tests can take the fallback).
 */
export async function openHistoryStore(root: string, sqlite: () => Promise<{ DatabaseSync: typeof DatabaseSync }> = () => import("node:sqlite")): Promise<HistoryStore> {
  try {
    const mod = await sqlite();
    return new SqliteHistoryStore(new mod.DatabaseSync(join(root, "history.db")));
  } catch {
    return new FileHistoryStore(join(root, "history"));
  }
}

/** Where the history copies from (the parts of Library, TaskInbox and the research folder it reads). */
export interface HistorySources {
  /** The library's change events and reads (Library). */
  library?: {
    onChange(l: (c: { kind: "projects" | "conversations"; id: string; deleted: boolean }) => void): () => void;
    items(): Array<{ kind: "projects" | "conversations"; id: string; updatedAt: string }>;
    getConversation(id: string): Promise<Conversation | undefined>;
  };
  /** The task inbox (TaskInbox). */
  inbox?: { onChange(cb: () => void): () => void; list(): Promise<InboxTaskView[]> };
  /** The research library's folder (its `*.md` reports). */
  researchDir?: () => Promise<string | undefined>;
  /**
   * How long a chat's saves (and the task inbox's saves) are gathered before they are copied (ms; a running answer and
   * a busy inbox save often). Default 5 s.
   */
  chatDelayMs?: number;
  /** Logs a failed copy (never thrown). */
  log?: (line: string) => void;
}

/** What {@link wireHistory} returns. */
export interface HistoryWiring {
  /** Copies what is not in the store yet (or changed): every chat, task and research report. */
  backfill(): Promise<void>;
  /** Copies one research report now (after the inbox wrote it). */
  research(name: string, text: string): Promise<void>;
  /** Writes the chats still waiting and stops listening. */
  stop(): Promise<void>;
}

/**
 * Keeps the history store in step with the library, the task inbox and the research folder: a saved chat is copied
 * a few seconds after its last save, a deleted one is removed, a task is copied when its status or results change.
 *
 * @param store - The history store.
 * @param src - Where to copy from.
 * @returns Backfill, a research hook and stop.
 */
export function wireHistory(store: HistoryStore, src: HistorySources): HistoryWiring {
  const log = src.log ?? (() => undefined);
  const delay = src.chatDelayMs ?? 5000;
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const seenTasks = new Map<string, string>();
  const offs: Array<() => void> = [];
  const index = store.chatIndex;
  const copying = new Map<string, symbol>();
  const reader: ChatIndexReader = {
    candidates: (chats, terms) => chats.some((c) => copying.has(c.id)) ? undefined : index?.candidates(chats, terms),
  };
  if (index && src.library) chatIndexes.set(src.library, reader);

  const copyChat = async (id: string, copyHistory: boolean): Promise<void> => {
    const version = Symbol();
    if (index) copying.set(id, version);
    const c = await src.library?.getConversation(id);
    if (index && copying.get(id) !== version) return;
    const item = c && chatHistoryItem(c);
    // An incognito or test chat (or one turned incognito later) is not kept.
    if (copyHistory) {
      if (item) await store.put(item);
      else await store.remove("chat", id);
    }
    if (index && copying.get(id) === version) {
      index.replace(id, item ? c : undefined);
      copying.delete(id);
    }
  };
  const flushChat = (id: string, copyHistory = true): Promise<void> => {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
    return copyChat(id, copyHistory).catch((e) => log(`history: chat ${id}: ${String(e)}`));
  };
  const copyTasks = async (): Promise<void> => {
    const tasks = (await src.inbox?.list()) ?? [];
    // Ids of tasks that are gone are forgotten, so the map does not grow for the life of the server.
    const ids = new Set(tasks.map((t) => t.id));
    for (const id of seenTasks.keys()) if (!ids.has(id)) seenTasks.delete(id);
    for (const t of tasks) {
      const fp = taskFingerprint(t);
      if (seenTasks.get(t.id) === fp) continue;
      seenTasks.set(t.id, fp);
      await store.put(taskHistoryItem(t)).catch((e) => log(`history: task ${t.id}: ${String(e)}`));
    }
  };

  if (src.library) {
    offs.push(
      src.library.onChange((c) => {
        if (c.kind !== "conversations") return;
        if (c.deleted) {
          copying.delete(c.id);
          clearTimeout(waiting.get(c.id));
          waiting.delete(c.id);
          try {
            index?.replace(c.id);
          } catch (e) {
            log(`history: remove chat from search ${c.id}: ${String(e)}`);
          }
          void store.remove("chat", c.id).catch((e) => log(`history: remove ${c.id}: ${String(e)}`));
          return;
        }
        if (index) copying.set(c.id, Symbol());
        clearTimeout(waiting.get(c.id));
        const timer = setTimeout(() => void flushChat(c.id), delay);
        timer.unref?.();
        waiting.set(c.id, timer);
      }),
    );
  }
  // The inbox saves dozens of times a minute: its changes are gathered, and one pass runs at a time (a change during a
  // pass runs one more after it), instead of a full pass over every task per save.
  let taskTimer: ReturnType<typeof setTimeout> | undefined;
  let taskPass: Promise<void> | undefined;
  let taskAgain = false;
  const runTasks = (): void => {
    taskTimer = undefined;
    if (taskPass) {
      taskAgain = true;
      return;
    }
    taskPass = copyTasks()
      .catch((e) => log(`history: tasks: ${String(e)}`))
      .finally(() => {
        taskPass = undefined;
        if (taskAgain) {
          taskAgain = false;
          scheduleTasks();
        }
      });
  };
  const scheduleTasks = (): void => {
    if (taskTimer) return;
    taskTimer = setTimeout(runTasks, delay);
    taskTimer.unref?.();
  };
  if (src.inbox) offs.push(src.inbox.onChange(scheduleTasks));

  return {
    async backfill() {
      if (src.library) {
        const have = await store.stamps("chat");
        let indexed: Map<string, string> | undefined;
        try {
          indexed = index?.stamps();
        } catch (e) {
          log(`history: chat search index: ${String(e)}`);
        }
        for (const it of src.library.items()) {
          if (it.kind !== "conversations" || (index && waiting.has(it.id))) continue;
          const stale = have.get(it.id) !== it.updatedAt;
          if (stale || (indexed && indexed.get(it.id) !== it.updatedAt)) await flushChat(it.id, stale);
        }
      }
      await copyTasks().catch((e) => log(`history: tasks: ${String(e)}`));
      const dir = await src.researchDir?.().catch(() => undefined);
      if (dir) {
        const have = await store.stamps("research");
        for (const f of await readdir(dir).catch(() => [] as string[])) {
          if (!f.endsWith(".md")) continue;
          const name = f.slice(0, -3);
          if (have.has(name)) continue;
          const text = await readFile(join(dir, f), "utf8").catch(() => undefined);
          const at = await stat(join(dir, f)).then((s) => s.mtime.toISOString(), () => new Date().toISOString());
          if (text !== undefined) await store.put(researchHistoryItem(name, text, at)).catch((e) => log(`history: research ${name}: ${String(e)}`));
        }
      }
    },
    async research(name, text) {
      await store.put(researchHistoryItem(name, text, new Date().toISOString())).catch((e) => log(`history: research ${name}: ${String(e)}`));
    },
    async stop() {
      for (const off of offs) off();
      if (src.library && chatIndexes.get(src.library) === reader) chatIndexes.delete(src.library);
      if (taskTimer) {
        clearTimeout(taskTimer);
        taskTimer = undefined;
        taskAgain = false;
        await taskPass;
        await copyTasks().catch((e) => log(`history: tasks: ${String(e)}`));
      }
      await taskPass;
      await Promise.all([...waiting.keys()].map((id) => flushChat(id)));
    },
  };
}
