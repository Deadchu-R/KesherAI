/**
 * SQLite-backed store for `.kesher/specs/` and `.kesher/changes/` metadata.
 *
 * Persists spec/change records, dependency edges, input_required tokens and an 8-state task lifecycle in a single
 * WAL-mode database so state survives process restarts without loss. The schema is created on open and checked on
 * every write: a record whose shape does not match the current schema is refused before it touches the store
 * (schema-aware preflight).
 *
 * Storage: `node:sqlite` where the runtime has it (Node 22.13+). The installed app (Electron 33, Node 20) has no
 * such module, so there the same store keeps one JSON file (`kesher-specs.json`), rewritten whole and swapped in.
 */

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
    run(...a: unknown[]): { changes: number | bigint };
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
    if (!Number(res.changes)) throw new Error(`record not found: ${id}`);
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

/** What the JSON file holds. */
interface JsonData {
  records: KesherRecord[];
  edges: KesherEdge[];
  tokens: KesherInputToken[];
}

/** The same store for a runtime without `node:sqlite`: everything in memory, the file rewritten on each change. */
class JsonSpecStore implements KesherSpecStore {
  readonly kind = "json" as const;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly data: JsonData,
  ) {}

  private save(): Promise<void> {
    // One write at a time, each with the newest data; a failed write rejects its own caller and not the next one.
    const next = this.writing.catch(() => undefined).then(async () => {
      const tmp = uniqueTmp(this.file);
      await writeFile(tmp, JSON.stringify(this.data), { mode: 0o600 });
      await replaceFile(tmp, this.file);
    });
    this.writing = next;
    return next;
  }

  preflight(input: KesherRecordInput): PreflightResult {
    const errors = validateInput(input);
    return { ok: errors.length === 0, errors };
  }

  async upsert(input: KesherRecordInput): Promise<void> {
    const check = this.preflight(input);
    if (!check.ok) throw new Error(`preflight failed: ${check.errors.join("; ")}`);
    const now = Date.now();
    const at = this.data.records.findIndex((r) => r.id === input.id);
    const record: KesherRecord = {
      id: input.id,
      kind: input.kind,
      title: input.title,
      state: input.state,
      createdAt: this.data.records[at]?.createdAt ?? now,
      updatedAt: now,
      taskId: input.taskId,
      meta: input.meta === undefined ? undefined : JSON.stringify(input.meta),
    };
    if (at >= 0) this.data.records[at] = record;
    else this.data.records.push(record);
    await this.save();
  }

  async get(id: string): Promise<KesherRecord | undefined> {
    const r = this.data.records.find((x) => x.id === id);
    return r && { ...r };
  }

  async list(kind?: KesherRecordKind): Promise<KesherRecord[]> {
    return this.data.records
      .filter((r) => !kind || r.kind === kind)
      .map((r) => ({ ...r }))
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  }

  async setState(id: string, state: KesherTaskState): Promise<void> {
    if (!(KESHER_TASK_STATES as readonly string[]).includes(state)) throw new Error(`invalid state: ${state}`);
    const r = this.data.records.find((x) => x.id === id);
    if (!r) throw new Error(`record not found: ${id}`);
    r.state = state;
    r.updatedAt = Date.now();
    await this.save();
  }

  async addEdge(edge: KesherEdge): Promise<void> {
    for (const id of [edge.fromId, edge.toId]) if (!this.data.records.some((r) => r.id === id)) throw new Error(`record not found: ${id}`);
    if (this.data.edges.some((e) => sameEdge(e, edge))) return;
    this.data.edges.push({ fromId: edge.fromId, toId: edge.toId, kind: edge.kind });
    await this.save();
  }

  async removeEdge(fromId: string, toId: string, kind: string): Promise<void> {
    this.data.edges = this.data.edges.filter((e) => !sameEdge(e, { fromId, toId, kind }));
    await this.save();
  }

  async edgesOf(id: string): Promise<KesherEdge[]> {
    return this.data.edges.filter((e) => e.fromId === id || e.toId === id).map((e) => ({ ...e }));
  }

  async addInputToken(token: Omit<KesherInputToken, "createdAt"> & { createdAt?: number }): Promise<void> {
    const old = this.data.tokens.find((t) => t.id === token.id);
    if (old) Object.assign(old, { prompt: token.prompt, requester: token.requester });
    else this.data.tokens.push({ id: token.id, taskId: token.taskId, prompt: token.prompt, requester: token.requester, createdAt: token.createdAt ?? Date.now() });
    await this.save();
  }

  async resolveInputToken(id: string): Promise<void> {
    const t = this.data.tokens.find((x) => x.id === id);
    if (!t || t.resolvedAt !== undefined) return;
    t.resolvedAt = Date.now();
    await this.save();
  }

  async inputTokens(taskId?: string): Promise<KesherInputToken[]> {
    return this.data.tokens
      .filter((t) => (taskId ? t.taskId === taskId : t.resolvedAt === undefined))
      .map((t) => ({ ...t }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  close(): void {
    // Every change is already being written.
  }
}

const sameEdge = (a: KesherEdge, b: KesherEdge): boolean => a.fromId === b.fromId && a.toId === b.toId && a.kind === b.kind;

async function openJson(file: string): Promise<KesherSpecStore> {
  let data: JsonData = { records: [], edges: [], tokens: [] };
  try {
    data = { ...data, ...(JSON.parse(await readFile(file, "utf8")) as Partial<JsonData>) };
  } catch (err) {
    // A damaged file is not silently replaced by an empty store.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  return new JsonSpecStore(file, data);
}

/**
 * Opens the specs/changes store: SQLite, or the JSON file on a runtime without `node:sqlite`. A store begun as JSON
 * stays JSON after the app moves to a newer runtime, so nothing is left behind.
 *
 * @param dataRoot - KesherAI's data folder (the file is `kesher-specs.db`, or `kesher-specs.json`).
 * @param loadSqlite - How `node:sqlite` is loaded (tests stand in for a runtime without it).
 */
export async function openKesherSpecStore(dataRoot: string, loadSqlite: () => Promise<unknown> = () => import("node:sqlite")): Promise<KesherSpecStore> {
  const file = join(dataRoot, "kesher-specs.db");
  const json = join(dataRoot, "kesher-specs.json");
  let mod: unknown;
  if (existsSync(file) || !existsSync(json)) mod = await loadSqlite().catch(() => undefined);
  if (!mod) return openJson(json);
  return new SqliteSpecStore(new (mod as { DatabaseSync: new (p: string) => Db }).DatabaseSync(file));
}
