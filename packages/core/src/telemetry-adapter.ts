/**
 * The internal telemetry adapter (task r-20261205-222): one place where KesherAI's own spans are named, so
 * internal instrumentation never leaks into — and never churns with — the upstream OpenTelemetry semantic
 * conventions. OTel's GenAI conventions moved a lot around v1.42.0 (attribute renames, new `gen_ai.*`
 * spans); this adapter pins our internal span names and attributes to our own version string, so a bump of
 * the OTel packages cannot rename what we emit or what the Usage page reads.
 *
 * Everything here is local and best effort: a span that fails to record never breaks the call it wraps
 * (same rule as {@link TelemetryDb}). No network, no OTLP exporter — rows go to the local telemetry store
 * only.
 */

/** The adapter's own schema version. Bump it when span names or attributes change, never when OTel's do. */
export const TELEMETRY_ADAPTER_VERSION = "kesherai.telemetry/1";

/** Span kinds the adapter knows. Anything else is passed through untouched. */
export type InternalSpanKind =
  | "chat.turn"
  | "agent.loop"
  | "tool.call"
  | "model.call"
  | "count_tokens"
  | "cache.keep_alive";

/** One recorded internal span. */
export interface InternalSpan {
  /** Our span name (`kesherai.<kind>`), stable across OTel versions. */
  name: string;
  kind: InternalSpanKind | string;
  /** ms since 1970 when the span started. */
  at: number;
  /** Duration in ms (0 while the span is open). */
  durationMs: number;
  /** Attributes; keys are ours (`kesherai.*`), not OTel semantic-convention keys. */
  attributes: Record<string, string | number | boolean>;
  status: "ok" | "error";
  error?: string;
}

/** Where spans go. The default sink is in-memory (tests, shutdown); the server wires the SQLite one. */
export interface SpanSink {
  record(span: InternalSpan): void;
}

/** A sink that keeps spans in memory — for tests and for spans recorded while no store is open. */
export class MemorySpanSink implements SpanSink {
  readonly spans: InternalSpan[] = [];
  record(span: InternalSpan): void {
    this.spans.push(span);
  }
}

/**
 * Maps an internal span kind to the span name we emit. Centralising the mapping is the point: when OTel
 * GenAI conventions change (as they did around v1.42.0), only this table and {@link TELEMETRY_ADAPTER_VERSION}
 * move — the call sites keep using the same kinds.
 */
export function internalSpanName(kind: string): string {
  return `kesherai.${kind}`;
}

/**
 * The internal telemetry adapter: starts, ends and records internal spans through one {@link SpanSink},
 * isolating call sites from OTel version churn. Never throws.
 */
export class TelemetryAdapter {
  private readonly sink: SpanSink;
  private readonly now: () => number;
  private open = 0;

  constructor(sink: SpanSink = new MemorySpanSink(), now: () => number = Date.now) {
    this.sink = sink;
    this.now = now;
  }

  /** The sink spans are recorded to. */
  get spans(): SpanSink {
    return this.sink;
  }

  /** How many spans are open right now (diagnostics). */
  get openSpans(): number {
    return this.open;
  }

  /**
   * Starts an internal span. The returned handle's {@link SpanHandle.end} records the span; `end` is
   * idempotent and best effort.
   *
   * @param kind - One of {@link InternalSpanKind} or any `a.b` string.
   * @param attributes - Extra `kesherai.*`-style attributes (surface, model id…).
   */
  start(kind: InternalSpanKind | string, attributes: Record<string, string | number | boolean> = {}): SpanHandle {
    const at = this.now();
    this.open += 1;
    const self = this;
    let ended = false;
    return {
      at,
      end(status: "ok" | "error" = "ok", error?: string, extra: Record<string, string | number | boolean> = {}) {
        if (ended) return;
        ended = true;
        if (self.open > 0) self.open -= 1;
        const span: InternalSpan = {
          name: internalSpanName(kind),
          kind,
          at,
          durationMs: Math.max(0, self.now() - at),
          attributes: { ...attributes, ...extra, "kesherai.adapter_version": TELEMETRY_ADAPTER_VERSION },
          status,
          error,
        };
        try {
          self.sink.record(span);
        } catch {
          // Best effort: telemetry never breaks the wrapped call.
        }
      },
    };
  }

  /**
   * Runs `fn` inside an internal span and records it (status `error` with the message when it throws;
   * the error is re-thrown).
   */
  async run<T>(kind: InternalSpanKind | string, fn: () => Promise<T>, attributes?: Record<string, string | number | boolean>): Promise<T> {
    const handle = this.start(kind, attributes);
    try {
      const result = await fn();
      handle.end("ok");
      return result;
    } catch (err) {
      handle.end("error", err instanceof Error ? err.message : String(err));
      throw err;
    }
  }
}

/** A started span; call {@link SpanHandle.end} once to record it. */
export interface SpanHandle {
  /** ms since 1970 when the span started. */
  readonly at: number;
  /**
   * Ends and records the span. Idempotent: the second call is a no-op.
   *
   * @param status - `ok`, or `error` with `error` set.
   * @param error - The error message when status is `error`.
   * @param extra - Attributes known only at the end (tokens, duration…).
   */
  end(status?: "ok" | "error", error?: string, extra?: Record<string, string | number | boolean>): void;
}
