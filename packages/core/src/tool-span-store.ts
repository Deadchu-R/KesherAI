/**
 * ToolSpan SQLite replay store.
 *
 * Records multi-domain tool executions (engine, sound, image, video, 3D) with optional
 * visual artifacts and replays them as an ordered timeline. Uses `node:sqlite` when the
 * runtime supports it (Node 22.13+); falls back to a JSON file otherwise, matching the
 * pattern in {@link ./disk-snapshots.ts}.
 *
 * The store is append-only per session; `prune` drops whole events older than a threshold.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { replaceFile } from "./replace-file.js";
import type { ToolSpanEvent, ToolSpanInput, ToolSpanStore, ToolSpanTimeline } from "../../shared/src/tool-span.js";

let sqlite: typeof import("node:sqlite") | undefined;
try {
  // Node 22.13+ only; older runtimes keep this undefined and use the JSON fallback.
  sqlite = await import("node:sqlite");
} catch {
  sqlite = undefined;
}

/** One row in the events table. */
interface EventRow {
  seq: number;
  at: number;
  sessionId: string;
  domain: string;
  tool: string;
  summary: string;
  artifact: string | null;
  meta: string | null;
}

function rowToEvent(r: EventRow): ToolSpanEvent {
  const e: ToolSpanEvent = {
    seq: r.seq,
    at: r.at,
    sessionId: r.sessionId,
    domain: r.domain,
    tool: r.tool,
    summary: r.summary,
  };
  if (r.artifact) e.artifact = r.artifact;
  if (r.meta) {
    try {
      e.meta = JSON.parse(r.meta) as Record<string, unknown>;
    } catch {
      // Corrupt meta is dropped rather than breaking replay.
    }
  }
  return e;
}

/** SQLite-backed store. */
class SqlToolSpanStore implements ToolSpanStore {
  readonly kind = "sqlite" as const;
  private db: InstanceType<typeof import("node:sqlite").DatabaseSync>;
  private nextSeq = new Map<string, number>();

  constructor(path: string) {
    this.db = new sqlite!.DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tool_span_events (
        seq INTEGER NOT NULL,
        at INTEGER NOT NULL,
        sessionId TEXT NOT NULL,
        domain TEXT NOT NULL,
        tool TEXT NOT NULL,
        summary TEXT NOT NULL,
        artifact TEXT,
        meta TEXT,
        PRIMARY KEY (sessionId, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_tool_span_session ON tool_span_events(sessionId, seq);
    `);
  }

  async record(input: ToolSpanInput): Promise<number> {
    const last = this.nextSeq.get(input.sessionId) ?? this.lastSeqSync(input.sessionId);
    const seq = last + 1;
    this.nextSeq.set(input.sessionId, seq);
    const stmt = this.db.prepare(
      `INSERT INTO tool_span_events (seq, at, sessionId, domain, tool, summary, artifact, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    stmt.run(
      seq,
      Date.now(),
      input.sessionId,
      input.domain,
      input.tool,
      input.summary,
      input.artifact ?? null,
      input.meta ? JSON.stringify(input.meta) : null,
    );
    return seq;
  }

  async replay(sessionId: string): Promise<ToolSpanTimeline> {
    const stmt = this.db.prepare(
      `SELECT seq, at, sessionId, domain, tool, summary, artifact, meta
       FROM tool_span_events WHERE sessionId = ? ORDER BY seq ASC`,
    );
    const rows = stmt.all(sessionId) as unknown as EventRow[];
    return { sessionId, events: rows.map(rowToEvent) };
  }

  async prune(keepMs: number): Promise<void> {
    const cutoff = Date.now() - keepMs;
    this.db.prepare(`DELETE FROM tool_span_events WHERE at < ?`).run(cutoff);
  }

  close(): void {
    this.db.close();
  }

  private lastSeqSync(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT MAX(seq) AS m FROM tool_span_events WHERE sessionId = ?`)
      .get(sessionId) as { m: number | null } | undefined;
    return row?.m ?? 0;
  }
}

/** JSON fallback store for runtimes without node:sqlite. */
class JsonToolSpanStore implements ToolSpanStore {
  readonly kind = "json" as const;
  private events: ToolSpanEvent[] = [];
  private dirty = false;

  constructor(private path: string) {}

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as ToolSpanEvent[];
      if (Array.isArray(parsed)) this.events = parsed;
    } catch {
      this.events = [];
    }
  }

  async record(input: ToolSpanInput): Promise<number> {
    const last = this.events.filter((e) => e.sessionId === input.sessionId).reduce((m, e) => Math.max(m, e.seq), 0);
    const seq = last + 1;
    const ev: ToolSpanEvent = { ...input, seq, at: Date.now() };
    this.events.push(ev);
    this.dirty = true;
    await this.flush();
    return seq;
  }

  async replay(sessionId: string): Promise<ToolSpanTimeline> {
    const events = this.events
      .filter((e) => e.sessionId === sessionId)
      .sort((a, b) => a.seq - b.seq);
    return { sessionId, events };
  }

  async prune(keepMs: number): Promise<void> {
    const cutoff = Date.now() - keepMs;
    const before = this.events.length;
    this.events = this.events.filter((e) => e.at >= cutoff);
    if (this.events.length !== before) {
      this.dirty = true;
      await this.flush();
    }
  }

  close(): void {
    // Nothing to close; flush already writes on every mutation.
  }

  private async flush(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    await replaceFile(this.path, JSON.stringify(this.events, null, 2));
  }
}

/**
 * Opens a ToolSpan store at `dir/tool-span.db` (SQLite) or `dir/tool-span.json` (fallback).
 * Callers see one {@link ToolSpanStore} either way.
 */
export async function openToolSpanStore(dir: string): Promise<ToolSpanStore & { kind: "sqlite" | "json" }> {
  if (sqlite) {
    return new SqlToolSpanStore(join(dir, "tool-span.db"));
  }
  const store = new JsonToolSpanStore(join(dir, "tool-span.json"));
  await store.load();
  return store;
}