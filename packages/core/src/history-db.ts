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
 */

import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import type { Conversation, InboxTaskView } from "@kesher/shared";
import { encodeJson } from "./library.js";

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

/** The store both backends answer. */
export interface HistoryStore {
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
  /** Closes the file. */
  close(): void;
}

/** The biggest text kept for one item (a very long chat keeps its first 2 MB of text). */
export const MAX_HISTORY_TEXT = 2 * 1024 * 1024;
const SNIPPET = 160;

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

function clampLimit(n: number | undefined): number {
  return Math.min(200, Math.max(1, Math.floor(n ?? 50) || 50));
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
CREATE INDEX IF NOT EXISTS history_kind_updated ON history (kind, updated_at DESC);`;

type Row = { kind: HistoryKind; id: string; title: string; updated_at: string; text: string; meta: string | null };

function parseMeta(meta: string | null): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  try {
    return JSON.parse(meta) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The SQLite backend (`history.db`). */
export class SqliteHistoryStore implements HistoryStore {
  readonly backend = "sqlite" as const;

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
  }

  /** {@inheritDoc HistoryStore.put} */
  async put(item: HistoryItem): Promise<void> {
    this.db
      .prepare("INSERT OR REPLACE INTO history (kind, id, title, updated_at, saved_at, text, meta) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(item.kind, item.id, item.title, item.updatedAt, this.now(), item.text, item.meta ? JSON.stringify(item.meta) : null);
  }

  /** {@inheritDoc HistoryStore.remove} */
  async remove(kind: HistoryKind, id: string): Promise<void> {
    this.db.prepare("DELETE FROM history WHERE kind = ? AND id = ?").run(kind, id);
  }

  /** {@inheritDoc HistoryStore.get} */
  async get(kind: HistoryKind, id: string): Promise<HistoryItem | undefined> {
    const r = this.db.prepare("SELECT kind, id, title, updated_at, text, meta FROM history WHERE kind = ? AND id = ?").get(kind, id) as Row | undefined;
    return r ? { kind: r.kind, id: r.id, title: r.title, updatedAt: r.updated_at, text: r.text, meta: parseMeta(r.meta) } : undefined;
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
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')");
      args.push(like, like);
    }
    // The text is read only when searching (for the passage around the words); else only its start.
    const textCol = q ? "text" : `substr(text, 1, ${SNIPPET * 2}) AS text`;
    const sql = `SELECT kind, id, title, updated_at, ${textCol}, meta FROM history ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC LIMIT ${clampLimit(query.limit)}`;
    const rows = this.db.prepare(sql).all(...args) as Row[];
    return rows.map((r) => ({ kind: r.kind, id: r.id, title: r.title, updatedAt: r.updated_at, snippet: snippetOf(r.text, q), meta: parseMeta(r.meta) }));
  }

  /** {@inheritDoc HistoryStore.stamps} */
  async stamps(kind: HistoryKind): Promise<Map<string, string>> {
    const rows = this.db.prepare("SELECT id, updated_at FROM history WHERE kind = ?").all(kind) as Array<{ id: string; updated_at: string }>;
    return new Map(rows.map((r) => [r.id, r.updated_at]));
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

/** The Node 20 backend: one JSON file per item under `<dir>/<kind>/`, with a small index kept in memory. */
export class FileHistoryStore implements HistoryStore {
  readonly backend = "files" as const;
  private readonly index = new Map<string, HistorySummary & { search: string }>();
  private loaded?: Promise<void>;

  /** @param dir - The folder (`<data>/history`). */
  constructor(private readonly dir: string) {}

  private path(kind: HistoryKind, id: string): string {
    return join(this.dir, kind, fileNameOf(id));
  }

  private static async read(path: string): Promise<HistoryItem | undefined> {
    try {
      const buf = await readFile(path);
      const text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
      const item = JSON.parse(text) as HistoryItem;
      return isHistoryKind(item?.kind) && typeof item.id === "string" ? item : undefined;
    } catch {
      return undefined;
    }
  }

  private remember(item: HistoryItem): void {
    // The index keeps the title and the first 4 KB of text for search; a full search reads nothing from disk.
    this.index.set(`${item.kind}/${item.id}`, {
      kind: item.kind,
      id: item.id,
      title: item.title,
      updatedAt: item.updatedAt,
      snippet: snippetOf(item.text),
      meta: item.meta,
      search: `${item.title}\n${item.text.slice(0, 4096)}`.toLowerCase(),
    });
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      for (const kind of HISTORY_KINDS) {
        const files = await readdir(join(this.dir, kind)).catch(() => [] as string[]);
        for (const f of files) {
          if (!f.endsWith(".json")) continue;
          const item = await FileHistoryStore.read(join(this.dir, kind, f));
          if (item) this.remember(item);
        }
      }
    })();
    return this.loaded;
  }

  /** {@inheritDoc HistoryStore.put} */
  async put(item: HistoryItem): Promise<void> {
    await this.load();
    await mkdir(join(this.dir, item.kind), { recursive: true });
    await writeFile(this.path(item.kind, item.id), await encodeJson(item));
    this.remember(item);
  }

  /** {@inheritDoc HistoryStore.remove} */
  async remove(kind: HistoryKind, id: string): Promise<void> {
    await this.load();
    this.index.delete(`${kind}/${id}`);
    await rm(this.path(kind, id), { force: true });
  }

  /** {@inheritDoc HistoryStore.get} */
  async get(kind: HistoryKind, id: string): Promise<HistoryItem | undefined> {
    await this.load();
    return this.index.has(`${kind}/${id}`) ? FileHistoryStore.read(this.path(kind, id)) : undefined;
  }

  /** {@inheritDoc HistoryStore.list} */
  async list(query: HistoryQuery = {}): Promise<HistorySummary[]> {
    await this.load();
    const q = query.q?.trim().toLowerCase();
    const found = [...this.index.values()].filter(
      (s) => (!query.kind || s.kind === query.kind) && (!query.before || s.updatedAt < query.before) && (!q || s.search.includes(q)),
    );
    found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return found.slice(0, clampLimit(query.limit)).map(({ search, ...s }) => ({ ...s, snippet: q ? snippetOf(search, q) : s.snippet }));
  }

  /** {@inheritDoc HistoryStore.stamps} */
  async stamps(kind: HistoryKind): Promise<Map<string, string>> {
    await this.load();
    return new Map([...this.index.values()].filter((s) => s.kind === kind).map((s) => [s.id, s.updatedAt]));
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

  const copyChat = async (id: string): Promise<void> => {
    const c = await src.library?.getConversation(id);
    const item = c && chatHistoryItem(c);
    // An incognito or test chat (or one turned incognito later) is not kept.
    if (item) await store.put(item);
    else await store.remove("chat", id);
  };
  const flushChat = (id: string): Promise<void> => {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
    return copyChat(id).catch((e) => log(`history: chat ${id}: ${String(e)}`));
  };
  const copyTasks = async (): Promise<void> => {
    for (const t of (await src.inbox?.list()) ?? []) {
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
          clearTimeout(waiting.get(c.id));
          waiting.delete(c.id);
          void store.remove("chat", c.id).catch((e) => log(`history: remove ${c.id}: ${String(e)}`));
          return;
        }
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
        for (const it of src.library.items()) {
          if (it.kind === "conversations" && have.get(it.id) !== it.updatedAt) await flushChat(it.id);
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
