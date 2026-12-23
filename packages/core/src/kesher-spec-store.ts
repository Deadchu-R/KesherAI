/**
 * SQLite-backed store for `.kesher/specs/` and `.kesher/changes/` metadata.
 *
 * Persists spec/change records, dependency edges, input_required tokens and an 8-state task lifecycle in a single
 * WAL-mode database so state survives process restarts without loss. The schema is created on open and checked on
 * every write: a record whose shape does not match the current schema is refused before it touches the store
 * (schema-aware preflight).
 *
 * Storage: `node:sqlite` where the runtime has it (Node 22.13+); otherwise a JSON file (`kesher-specs.json`, written
 * atomically via temp file + rename) behind the same interface.
 */
import { readFile, writeFile } from "node:fs/promises";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/** One of eight durable lifecycle states a task may hold in the store. */
export type KesherTaskState =
  | "draft"
  | "queued"
  | "running"
  | "input_required"
  | "checks"
  | "done"
  | "failed"
  | "cancelled";

/** The eight states, listed in display order. */
export const KESHER_TASK_STATES: readonly KesherTaskState[] = [
  "draft",
  "queued",
  "running",
  "input_required",
  "checks",
  "done",
  "failed",
  "cancelled",
] as const;

/** A spec or change record's kind. */
export type KesherRecordKind = "spec" | "change";

/** Metadata kept per spec/change file. */
export interface KesherRecord {
  /** Stable id (the file stem under .kesher/specs/ or .kesher/changes/). */
  id: string;
  kind: KesherRecordKind;
  /** Human title (from the front-matter or filename). */
  title: string;
  /** Current lifecycle state. */
  state: KesherTaskState;
  /** When the record was first seen (ms since epoch). */
  createdAt: number;
  /** Last state transition (ms since epoch). */
  updatedAt: number;
  /** Optional task id that owns this record. */
  taskId?: string;
  /** Free-form metadata blob (JSON-encoded by the store). */
  meta?: string;
}

/** A directed dependency edge between two records. */
export interface KesherEdge {
  fromId: string;
  toId: string;
  /** Edge label (e.g. "blocks", "requires"). */
  kind: string;
}

/** An outstanding input_required token: what the task is waiting for and who asked. */
export interface KesherInputToken {
  id: string;
  taskId: string;
  /** Short description of the missing input. */
  prompt: string;
  /** Who requested it (agent name / tool). */
  requester: string;
  createdAt: number;
  resolvedAt?: number;
}

/** Shape required when inserting/updating a record (subset of {@link KesherRecord}). */
export interface KesherRecordInput {
  id: string;
  kind: KesherRecordKind;
  title: string;
  state: KesherTaskState;
  taskId?: string;
  meta?: unknown;
}

/** Preflight validation result. */
export interface PreflightResult {
  ok: boolean;
  errors: string[];
}

/** The store's public surface. */
export interface KesherSpecStore {
   readonly kind: "sqlite" | "json";
   /** Validate an input against the current schema without writing. */
   preflight(input: KesherRecordInput): PreflightResult;
   /** Insert or replace a record (after preflight). Throws on schema mismatch. */
   upsert(input: KesherRecordInput): Promise<void>;
   get(id: string): Promise<KesherRecord | undefined>;
   list(kind?: KesherRecordKind): Promise<KesherRecord[]>;
   setState(id: string, state: KesherTaskState): Promise<void>;
   addEdge(edge: KesherEdge): Promise<void>;
   removeEdge(fromId: string, toId: string, kind: string): Promise<void>;
   edgesOf(id: string): Promise<KesherEdge[]>;
   addInputToken(token: Omit<KesherInputToken, "createdAt"> & { createdAt?: number }): Promise<void>;
   resolveInputToken(id: string): Promise<void>;
   inputTokens(taskId?: string): Promise<KesherInputToken[]>;
   close(): void;
 }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kesher_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('spec','change')),
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft','queued','running','input_required','checks','done','failed','cancelled')),
  task_id TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS kesher_records_kind ON kesher_records (kind, state);
CREATE INDEX IF NOT EXISTS kesher_records_task ON kesher_records (task_id);

CREATE TABLE IF NOT EXISTS kesher_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, kind),
  FOREIGN KEY (from_id) REFERENCES kesher_records(id) ON DELETE CASCADE,
  FOREIGN KEY (to_id) REFERENCES kesher_records(id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS kesher_input_tokens (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  requester TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS kesher_input_tokens_task ON kesher_input_tokens (task_id, resolved_at);
`;

/** Minimal subset of node:sqlite's DatabaseSync used here. */
interface Db {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...a: unknown[]): { lastInsertRowid: number | bigint };
    all(...a: unknown[]): unknown[];
    get(...a: unknown[]): unknown | undefined;
  };
  close(): void;
}

function validateInput(input: KesherRecordInput): string[] {
  const errs: string[] = [];
  if (!input.id || typeof input.id !== "string") errs.push("id must be a non-empty string");
  if (input.kind !== "spec" && input.kind !== "change") errs.push(`invalid kind: ${String(input.kind)}`);
  if (!input.title || typeof input.title !== "string") errs.push("title must be a non-empty string");
  if (!(KESHER_TASK_STATES as readonly string[]).includes(input.state)) {
    errs.push(`invalid state: ${String(input.state)}`);
  }
  if (input.taskId !== undefined && typeof input.taskId !== "string") errs.push("taskId must be a string when set");
  if (input.meta !== undefined) {
    try {
      JSON.stringify(input.meta);
    } catch {
      errs.push("meta must be JSON-serializable");
    }
  }
  return errs;
}

class SqliteSpecStore implements KesherSpecStore {
  readonly kind = "sqlite" as const;
  constructor(private readonly db: Db) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(SCHEMA);
  }

  preflight(input: KesherRecordInput): PreflightResult {
    const errors = validateInput(input);
    return { ok: errors.length === 0, errors };
  }

  async upsert(input: KesherRecordInput): Promise<void> {
    const check = this.preflight(input);
    if (!check.ok) throw new Error(`preflight failed: ${check.errors.join("; ")}`);
    const now = Date.now();
    const meta = input.meta === undefined ? null : JSON.stringify(input.meta);
    this.db.exec("BEGIN");
    try {
      const existing = this.db.prepare("SELECT created_at FROM kesher_records WHERE id = ?").get(input.id) as
        | { created_at: number | bigint }
        | undefined;
      const created = existing ? Number(existing.created_at) : now;
      this.db
        .prepare(
          "INSERT INTO kesher_records (id, kind, title, state, task_id, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title, state=excluded.state, task_id=excluded.task_id, meta=excluded.meta, updated_at=excluded.updated_at",
        )
        .run(input.id, input.kind, input.title, input.state, input.taskId ?? null, meta, created, now);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async get(id: string): Promise<KesherRecord | undefined> {
    const row = this.db.prepare("SELECT * FROM kesher_records WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  async list(kind?: KesherRecordKind): Promise<KesherRecord[]> {
    const sql = kind
      ? "SELECT * FROM kesher_records WHERE kind = ? ORDER BY updated_at DESC, id"
      : "SELECT * FROM kesher_records ORDER BY updated_at DESC, id";
    const rows = kind
      ? (this.db.prepare(sql).all(kind) as Array<Record<string, unknown>>)
      : (this.db.prepare(sql).all() as Array<Record<string, unknown>>);
    return rows.map(rowToRecord);
  }

  async setState(id: string, state: KesherTaskState): Promise<void> {
    if (!(KESHER_TASK_STATES as readonly string[]).includes(state)) {
      throw new Error(`invalid state: ${state}`);
    }
    const res = this.db.prepare("UPDATE kesher_records SET state = ?, updated_at = ? WHERE id = ?").run(state, Date.now(), id);
    if ((res.lastInsertRowid as number) === 0) {
      // lastInsertRowid is 0 for updates; check changes via get instead.
      const exists = this.db.prepare("SELECT 1 FROM kesher_records WHERE id = ?").get(id);
      if (!exists) throw new Error(`record not found: ${id}`);
    }
  }

  async addEdge(edge: KesherEdge): Promise<void> {
    this.db.prepare("INSERT OR IGNORE INTO kesher_edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(edge.fromId, edge.toId, edge.kind);
  }

  async removeEdge(fromId: string, toId: string, kind: string): Promise<void> {
    this.db.prepare("DELETE FROM kesher_edges WHERE from_id = ? AND to_id = ? AND kind = ?").run(fromId, toId, kind);
  }

  async edgesOf(id: string): Promise<KesherEdge[]> {
    const rows = this.db
      .prepare("SELECT from_id, to_id, kind FROM kesher_edges WHERE from_id = ? OR to_id = ?")
      .all(id, id) as Array<{ from_id: string; to_id: string; kind: string }>;
    return rows.map((r) => ({ fromId: r.from_id, toId: r.to_id, kind: r.kind }));
  }

  async addInputToken(token: Omit<KesherInputToken, "createdAt"> & { createdAt?: number }): Promise<void> {
    const created = token.createdAt ?? Date.now();
    this.db
      .prepare(
        "INSERT INTO kesher_input_tokens (id, task_id, prompt, requester, created_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET prompt=excluded.prompt, requester=excluded.requester",
      )
      .run(token.id, token.taskId, token.prompt, token.requester, created);
  }

  async resolveInputToken(id: string): Promise<void> {
    this.db.prepare("UPDATE kesher_input_tokens SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL").run(Date.now(), id);
  }

  async inputTokens(taskId?: string): Promise<KesherInputToken[]> {
    const sql = taskId
      ? "SELECT * FROM kesher_input_tokens WHERE task_id = ? ORDER BY created_at"
      : "SELECT * FROM kesher_input_tokens WHERE resolved_at IS NULL ORDER BY created_at";
    const rows = taskId
      ? (this.db.prepare(sql).all(taskId) as Array<Record<string, unknown>>)
      : (this.db.prepare(sql).all() as Array<Record<string, unknown>>);
    return rows.map(rowToToken);
  }

  close(): void {
    this.db.close();
  }
}

/** The JSON file's shape. */
interface JsonFile {
  records: KesherRecord[];
  edges: KesherEdge[];
  tokens: KesherInputToken[];
}

/** JSON-file storage for runtimes without `node:sqlite`. */
class JsonSpecStore implements KesherSpecStore {
  readonly kind = "json" as const;
  private data: JsonFile | undefined;
  /** Serializes mutations so two writes never interleave their load/save. */
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string) {}

  private async load(): Promise<JsonFile> {
    if (this.data) return this.data;
    const empty = (): JsonFile => ({ records: [], edges: [], tokens: [] });
    try {
      const d = JSON.parse(await readFile(this.file, "utf8")) as Partial<JsonFile>;
      this.data =
        Array.isArray(d?.records) && Array.isArray(d?.edges) && Array.isArray(d?.tokens)
          ? { records: d.records, edges: d.edges, tokens: d.tokens }
          : empty();
    } catch {
      this.data = empty();
    }
    return this.data;
  }

  private async save(): Promise<void> {
    // Write beside it, then swap: a crash mid-write never leaves a broken file.
    const tmp = uniqueTmp(this.file);
    await writeFile(tmp, JSON.stringify(this.data), "utf8");
    await replaceFile(tmp, this.file);
  }

  /** Runs one load-change-save step after the earlier ones. */
  private mutate<T>(fn: (d: JsonFile) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const d = await this.load();
      const out = fn(d);
      await this.save();
      return out;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  preflight(input: KesherRecordInput): PreflightResult {
    const errors = validateInput(input);
    return { ok: errors.length === 0, errors };
  }

  async upsert(input: KesherRecordInput): Promise<void> {
    const check = this.preflight(input);
    if (!check.ok) throw new Error(`preflight failed: ${check.errors.join("; ")}`);
    const now = Date.now();
    const meta = input.meta === undefined ? undefined : JSON.stringify(input.meta);
    await this.mutate((d) => {
      const i = d.records.findIndex((r) => r.id === input.id);
      const rec: KesherRecord = {
        id: input.id,
        kind: input.kind,
        title: input.title,
        state: input.state,
        createdAt: i >= 0 ? d.records[i]!.createdAt : now,
        updatedAt: now,
        taskId: input.taskId,
        meta,
      };
      if (i >= 0) d.records[i] = rec;
      else d.records.push(rec);
    });
  }

  async get(id: string): Promise<KesherRecord | undefined> {
    const r = (await this.load()).records.find((x) => x.id === id);
    return r ? { ...r } : undefined;
  }

  async list(kind?: KesherRecordKind): Promise<KesherRecord[]> {
    return (await this.load()).records
      .filter((r) => !kind || r.kind === kind)
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((r) => ({ ...r }));
  }

  async setState(id: string, state: KesherTaskState): Promise<void> {
    if (!(KESHER_TASK_STATES as readonly string[]).includes(state)) throw new Error(`invalid state: ${state}`);
    await this.mutate((d) => {
      const r = d.records.find((x) => x.id === id);
      if (!r) throw new Error(`record not found: ${id}`);
      r.state = state;
      r.updatedAt = Date.now();
    });
  }

  async addEdge(edge: KesherEdge): Promise<void> {
    await this.mutate((d) => {
      for (const end of [edge.fromId, edge.toId]) {
        if (!d.records.some((r) => r.id === end)) throw new Error(`record not found: ${end}`);
      }
      if (d.edges.some((e) => e.fromId === edge.fromId && e.toId === edge.toId && e.kind === edge.kind)) return;
      d.edges.push({ fromId: edge.fromId, toId: edge.toId, kind: edge.kind });
    });
  }

  async removeEdge(fromId: string, toId: string, kind: string): Promise<void> {
    await this.mutate((d) => {
      d.edges = d.edges.filter((e) => !(e.fromId === fromId && e.toId === toId && e.kind === kind));
    });
  }

  async edgesOf(id: string): Promise<KesherEdge[]> {
    return (await this.load()).edges.filter((e) => e.fromId === id || e.toId === id).map((e) => ({ ...e }));
  }

  async addInputToken(token: Omit<KesherInputToken, "createdAt"> & { createdAt?: number }): Promise<void> {
    await this.mutate((d) => {
      const old = d.tokens.find((t) => t.id === token.id);
      if (old) {
        old.prompt = token.prompt;
        old.requester = token.requester;
      } else {
        d.tokens.push({
          id: token.id,
          taskId: token.taskId,
          prompt: token.prompt,
          requester: token.requester,
          createdAt: token.createdAt ?? Date.now(),
        });
      }
    });
  }

  async resolveInputToken(id: string): Promise<void> {
    await this.mutate((d) => {
      const t = d.tokens.find((x) => x.id === id);
      if (t && t.resolvedAt === undefined) t.resolvedAt = Date.now();
    });
  }

  async inputTokens(taskId?: string): Promise<KesherInputToken[]> {
    return (await this.load()).tokens
      .filter((t) => (taskId ? t.taskId === taskId : t.resolvedAt === undefined))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((t) => ({ ...t }));
  }

  close(): void {
    // Every change is already on disk; nothing to release.
  }
}

function rowToRecord(row: Record<string, unknown>): KesherRecord {
  return {
    id: String(row.id),
    kind: row.kind as KesherRecordKind,
    title: String(row.title),
    state: row.state as KesherTaskState,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    taskId: row.task_id == null ? undefined : String(row.task_id),
    meta: row.meta == null ? undefined : String(row.meta),
  };
}

function rowToToken(row: Record<string, unknown>): KesherInputToken {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    prompt: String(row.prompt),
    requester: String(row.requester),
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at == null ? undefined : Number(row.resolved_at),
  };
}

/**
 * Opens the specs/changes store: SQLite when `node:sqlite` loads, else the JSON-file fallback.
 *
 * @param dataRoot - KesherAI's data folder (the file is `kesher-specs.db` or `kesher-specs.json` inside it).
 * @param o.forceJson - Force JSON storage even when `node:sqlite` is present.
 */
export async function openKesherSpecStore(dataRoot: string, o: { forceJson?: boolean } = {}): Promise<KesherSpecStore> {
  const { join } = await import("node:path");
  if (!o.forceJson) {
    try {
      const db = await import("node:sqlite").then((m) =>
        new (m as unknown as { DatabaseSync: new (p: string) => Db }).DatabaseSync(join(dataRoot, "kesher-specs.db"))
      );
      return new SqliteSpecStore(db);
    } catch {
      // node:sqlite missing or throws → caller falls back to JSON below.
    }
  }
  return new JsonSpecStore(join(dataRoot, "kesher-specs.json"));
}