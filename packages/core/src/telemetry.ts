import { appendFile } from "node:fs/promises";

/**
 * KesherAI's internal telemetry adapter (research #46, 2026-12-02): one place that creates KesherAI's own
 * internal spans and keeps them stable while external OpenTelemetry conventions keep changing (the GenAI
 * semantic conventions churned again after spec v1.42.0). The adapter does not use the OTel SDK and does
 * not follow its version numbers: span names come from a fixed registry under the `kesher.internal.` prefix
 * and attributes from a fixed allowlist, all under our own schema id, so a spec bump (v1.42.0 and later)
 * cannot rename, move or drop anything we record.
 *
 * Records hold no free text: only the allowlisted keys with short controlled values, never file paths,
 * prompts, keys or user text. Everything is best effort — a telemetry failure never breaks the app.
 */

/** Our schema id, versioned by us, not by the OTel spec. */
export const TELEMETRY_SCHEMA = "kesher.internal/v1";

/** Every internal span name is `kesher.internal.` + one of these; nothing else may be recorded. */
export const INTERNAL_SPAN_NAMES = [
  "chat.turn",
  "agent.run",
  "tool.call",
  "provider.request",
  "sync.event",
  "watch.command",
  "companion.call",
] as const;

/** A registered internal span name (without the prefix). */
export type InternalSpanName = (typeof INTERNAL_SPAN_NAMES)[number];

/** The prefix that marks a span as ours; external-convention names (e.g. `gen_ai.*`) are refused. */
export const INTERNAL_SPAN_PREFIX = "kesher.internal.";

/** Span-name prefixes owned by external conventions; using them through this adapter is an error. */
const EXTERNAL_SPAN_PREFIXES = ["gen_ai.", "otel.", "http.", "db.", "messaging.", "rpc."];

/** The only attribute keys internal spans may carry; everything else is dropped (see {@link filterInternalAttributes}). */
export const INTERNAL_ATTRIBUTE_KEYS = [
  "kesher.schema",
  "kesher.component",
  "kesher.operation",
  "kesher.outcome",
  "kesher.model",
  "kesher.tool",
  "kesher.duration_ms",
] as const;

/** A registered internal attribute key. */
export type InternalAttributeKey = (typeof INTERNAL_ATTRIBUTE_KEYS)[number];

/** Attribute values are short and controlled: no paths, prompts, keys or user text. */
export type InternalAttributeValue = string | number | boolean;

/** One recorded internal span (or instant event, when `durationMs` is 0). */
export interface InternalSpanRecord {
  schema: typeof TELEMETRY_SCHEMA;
  /** The full span name, always `kesher.internal.` + a registered name. */
  name: string;
  attributes: Partial<Record<InternalAttributeKey, InternalAttributeValue>>;
  startMs: number;
  endMs: number;
  durationMs: number;
  /** `ok` or `error` (an instant event may carry its own outcome attribute). */
  outcome: "ok" | "error";
}

/** Where records go; the file sink is the default, tests can pass their own. */
export interface TelemetrySink {
  write(record: InternalSpanRecord): void;
}

/**
 * The full internal span name for a registered name.
 *
 * @param name - A registered {@link InternalSpanName}.
 * @returns `kesher.internal.` + name.
 * @throws When `name` is not registered or carries an external convention's prefix.
 */
export function internalSpanName(name: string): string {
  if (!isInternalSpanName(name)) throw new Error(`Not an internal span name: ${name}`);
  if (EXTERNAL_SPAN_PREFIXES.some((p) => name.startsWith(p) || name.includes(`.${p}`))) {
    throw new Error(`External-convention span names are not recorded internally: ${name}`);
  }
  return INTERNAL_SPAN_PREFIX + name;
}

/**
 * Whether `name` is one of the registered internal span names.
 *
 * @param name - What to check.
 */
export function isInternalSpanName(name: string): name is InternalSpanName {
  return (INTERNAL_SPAN_NAMES as readonly string[]).includes(name);
}

/**
 * Keeps only the allowlisted attribute keys, so external-convention attributes (whose names and shapes
 * change with every OTel spec release after v1.42.0) can never enter an internal record.
 *
 * @param attributes - What the caller wants to attach.
 * @returns A new object with only the registered keys that were present.
 */
export function filterInternalAttributes(
  attributes: Record<string, InternalAttributeValue | undefined>,
): Partial<Record<InternalAttributeKey, InternalAttributeValue>> {
  const out: Partial<Record<InternalAttributeKey, InternalAttributeValue>> = {};
  for (const key of INTERNAL_ATTRIBUTE_KEYS) {
    const v = attributes[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** Appends records as JSONL lines to a file (best effort). */
export function fileSink(file: string): TelemetrySink {
  return {
    write(record) {
      void appendFile(file, JSON.stringify(record) + "\n").catch(() => undefined);
    },
  };
}

/** Options for {@link TelemetryAdapter}. */
export interface TelemetryAdapterOptions {
  /** A JSONL file to append to; omit for an in-memory adapter. */
  file?: string;
  /** A custom sink (tests); overrides `file`. */
  sink?: TelemetrySink;
  /** When false, spans still run but nothing is recorded. Default true. */
  enabled?: boolean;
  /** Clock override for tests. */
  now?: () => number;
}

/**
 * Creates KesherAI's internal spans and records them under {@link TELEMETRY_SCHEMA}. Internal spans are
 * isolated from external OTel churn in three ways: only registered names under `kesher.internal.` are
 * accepted, only allowlisted attributes survive, and the schema id is ours, so post-v1.42.0 changes to
 * the OTel GenAI conventions cannot rename or reshape what we record.
 */
export class TelemetryAdapter {
  private readonly sink?: TelemetrySink;
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly buffer: InternalSpanRecord[] = [];

  constructor(options: TelemetryAdapterOptions = {}) {
    this.sink = options.sink ?? (options.file ? fileSink(options.file) : undefined);
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Runs `fn` inside an internal span and records it with its duration and outcome.
   *
   * @param name - A registered internal span name.
   * @param attributes - Extra attributes; only allowlisted keys are kept.
   * @param fn - The work to measure.
   * @returns What `fn` returned.
   * @throws Whatever `fn` threw, after recording the span with outcome `error`.
   */
  async span<T>(
    name: InternalSpanName,
    attributes: Record<string, InternalAttributeValue | undefined>,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    const full = internalSpanName(name);
    const attrs = filterInternalAttributes(attributes);
    const startMs = this.now();
    try {
      const result = await fn();
      this.emit({ schema: TELEMETRY_SCHEMA, name: full, attributes: attrs, startMs, endMs: this.now(), durationMs: this.now() - startMs, outcome: "ok" });
      return result;
    } catch (err) {
      this.emit({ schema: TELEMETRY_SCHEMA, name: full, attributes: attrs, startMs, endMs: this.now(), durationMs: this.now() - startMs, outcome: "error" });
      throw err;
    }
  }

  /**
   * Records an instant internal event (no duration) without running anything.
   *
   * @param name - A registered internal span name.
   * @param attributes - Extra attributes; only allowlisted keys are kept. `kesher.outcome` may be set by the caller.
   */
  record(name: InternalSpanName, attributes: Record<string, InternalAttributeValue | undefined> = {}): void {
    const now = this.now();
    this.emit({
      schema: TELEMETRY_SCHEMA,
      name: internalSpanName(name),
      attributes: filterInternalAttributes(attributes),
      startMs: now,
      endMs: now,
      durationMs: 0,
      outcome: attributes["kesher.outcome"] === "error" ? "error" : "ok",
    });
  }

  /**
   * The records kept in memory (when there is no sink, all of them; otherwise what was emitted since start).
   *
   * @returns The records, oldest first.
   */
  list(): InternalSpanRecord[] {
    return [...this.buffer];
  }

  private emit(record: InternalSpanRecord): void {
    if (!this.enabled) return;
    this.buffer.push(record);
    try {
      this.sink?.write(record);
    } catch {
      // Telemetry is best effort.
    }
  }
}
