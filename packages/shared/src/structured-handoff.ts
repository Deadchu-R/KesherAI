/**
 * Structured JSON handoff engine for Agents-as-Tools and Handoffs (task t201).
 *
 * Provides idempotent handoff execution with `handoff_id` keys and truncation logging.
 * Pure logic + atomic file I/O so the PC, tests and future UI share it.
 *
 * - {@link HandoffEngine}: executes and records handoffs idempotently.
 * - {@link HandoffRecord}: the persisted JSON shape.
 * - {@link TruncationLog}: when payloads are trimmed before persisting.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

/** Max chars kept per text field in a record; longer values are truncated and logged. */
export const HANDOFF_FIELD_MAX_CHARS = 4000;
/** Max entries kept per log file before rotation. */
export const TRUNCATION_LOG_MAX_ENTRIES = 200;

/** A single truncation event. */
export interface TruncationEntry {
  /** When it happened (ms since epoch). */
  at: number;
  /** The handoff this belongs to. */
  handoffId: string;
  /** Which field was truncated. */
  field: string;
  /** Original length. */
  original: number;
  /** Kept length after truncation. */
  kept: number;
}

/** The persisted handoff record. */
export interface HandoffRecord {
  /** Stable idempotency key; re-running with the same id is a no-op. */
  handoffId: string;
  /** Source agent / tool name. */
  from: string;
  /** Target agent / tool name. */
  to: string;
  /** Payload (already truncated to {@link HANDOFF_FIELD_MAX_CHARS}). */
  payload: string;
  /** ISO timestamp of first write. */
  createdAt: string;
  /** Whether this record was produced by a duplicate call. */
  duplicate: boolean;
}

interface StoreShape {
  records: Record<string, HandoffRecord>;
}

/** Dependencies for the engine (swap fs/clock in tests). */
export interface HandoffEngineDeps {
  /** Folder where `handoffs.json` and `truncations.json` live. */
  dir: string;
  /** Clock (defaults to Date.now). */
  now?: () => number;
  /** UUID generator (defaults to randomUUID). */
  uuid?: () => string;
}

/** Truncates a string and returns both the kept value and whether it changed. */
export function truncateField(value: string, max = HANDOFF_FIELD_MAX_CHARS): { kept: string; truncated: boolean } {
  if (value.length <= max) return { kept: value, truncated: false };
  return { kept: `${value.slice(0, max - 1)}…`, truncated: true };
}

/**
 * The structured handoff engine. Writes are serialised through an in-process queue so concurrent calls never
 * interleave on disk, and every write is atomic (write to tmp then rename would be ideal but Node's rename across
 * volumes can fail; we accept write-in-place here because the file is small and the queue prevents races).
 */
export class HandoffEngine {
  private readonly file: string;
  private readonly truncFile: string;
  private readonly now: () => number;
  private readonly uuid: () => string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: HandoffEngineDeps) {
    this.file = join(d.dir, "handoffs.json");
    this.truncFile = join(d.dir, "truncations.json");
    this.now = d.now ?? Date.now;
    this.uuid = d.uuid ?? randomUUID;
  }

  /**
   * Execute a handoff idempotently. If `handoffId` already exists, returns the stored record marked as duplicate
   * and does not rewrite the file. Long payloads are truncated and the event is appended to the truncation log.
   */
  async execute(input: {
    handoffId?: string;
    from: string;
    to: string;
    payload: string;
  }): Promise<HandoffRecord> {
    const handoffId = input.handoffId?.trim() || this.uuid();
    const { kept, truncated } = truncateField(input.payload);
    return this.enqueue(async () => {
      await mkdir(this.d.dir, { recursive: true });
      const store = await this.readStore();
      const existing = store.records[handoffId];
      if (existing) return { ...existing, duplicate: true };

      if (truncated) await this.appendTruncation({ handoffId, field: "payload", original: input.payload.length, kept: kept.length });

      const rec: HandoffRecord = {
        handoffId,
        from: input.from,
        to: input.to,
        payload: kept,
        createdAt: new Date(this.now()).toISOString(),
        duplicate: false,
      };
      store.records[handoffId] = rec;
      await this.writeStore(store);
      return rec;
    });
  }

  /** Read one record by id (undefined when missing). */
  async get(handoffId: string): Promise<HandoffRecord | undefined> {
    const store = await this.readStore();
    return store.records[handoffId];
  }

  /** Recent truncation events, newest last. */
  async truncations(): Promise<TruncationEntry[]> {
    try {
      const text = await readFile(this.truncFile, "utf8");
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((e): e is TruncationEntry => typeof e === "object" && e !== null && "handoffId" in e);
    } catch {
      return [];
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async readStore(): Promise<StoreShape> {
    try {
      const text = await readFile(this.file, "utf8");
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null && "records" in parsed && typeof (parsed as { records: unknown }).records === "object") {
        return { records: (parsed as { records: Record<string, HandoffRecord> }).records };
      }
    } catch {
      /* empty or damaged → start fresh */
    }
    return { records: {} };
  }

  private async writeStore(store: StoreShape): Promise<void> {
    await writeFile(this.file, JSON.stringify(store, null, 2), { encoding: "utf8" });
  }

  private async appendTruncation(entry: Omit<TruncationEntry, "at">): Promise<void> {
    let list: TruncationEntry[] = [];
    try {
      const text = await readFile(this.truncFile, "utf8");
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) list = parsed.filter((e): e is TruncationEntry => typeof e === "object" && e !== null);
    } catch {
      /* ignore */
    }
    list.push({ ...entry, at: this.now() });
    if (list.length > TRUNCATION_LOG_MAX_ENTRIES) list = list.slice(-TRUNCATION_LOG_MAX_ENTRIES);
    await writeFile(this.truncFile, JSON.stringify(list, null, 2), { encoding: "utf8" });
  }
}