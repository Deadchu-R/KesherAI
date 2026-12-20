/**
 * Lightweight zero-dependency OpenTelemetry (OTLP/JSON) step trace recorder and
 * exporter for multi-agent runs. Produces valid W3C trace/span IDs, nested
 * parent-child spans, typed attributes, events, status codes, and nanosecond
 * Unix timestamps compatible with OTLP/HTTP JSON collectors.
 */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Primitive attribute values supported by OpenTelemetry spans and resources. */
export type OtelAttrValue = string | number | boolean;

/** OTLP/JSON encoded attribute value. */
export type OtelAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean };

/** A single OTLP/JSON key-value attribute. */
export interface OtelKeyValue {
  key: string;
  value: OtelAnyValue;
}

/** A timestamped annotation attached to an OTLP span. */
export interface OtelSpanEvent {
  name: string;
  timeUnixNano: string;
  attributes: OtelKeyValue[];
}

/** OTLP span status object (`1` = OK, `2` = ERROR, `0` = UNSET). */
export interface OtelSpanStatus {
  code: 0 | 1 | 2;
  message?: string;
}

/** A single completed OTLP/JSON span. */
export interface OtelSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  /** Span kind (`1` = INTERNAL, `2` = SERVER, `3` = CLIENT). */
  kind: 1 | 2 | 3;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtelKeyValue[];
  events: OtelSpanEvent[];
  status: OtelSpanStatus;
}

/** Top-level OTLP/JSON trace export payload (`resourceSpans`). */
export interface OtelTraceExport {
  resourceSpans: Array<{
    resource: { attributes: OtelKeyValue[] };
    scopeSpans: Array<{
      scope: { name: string; version: string };
      spans: OtelSpan[];
    }>;
  }>;
}

/** Handle returned when starting a span on a {@link TraceRecorder}. */
export interface ActiveSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  /** Sets or overwrites a span attribute. */
  setAttribute(key: string, value: OtelAttrValue): void;
  /** Appends a timestamped event to the span. */
  addEvent(name: string, attributes?: Record<string, OtelAttrValue>): void;
  /** Marks the span finished with an OK or ERROR status. */
  end(status?: { ok: boolean; message?: string }): OtelSpan;
}

/** Options controlling {@link TraceRecorder} initialization. */
export interface TraceRecorderOptions {
  /** Reported as `service.name` in the OTLP resource attributes. */
  serviceName: string;
  /** Instrumentation scope name (default `@kesher/agent`). */
  scopeName?: string;
  /** Instrumentation scope version (default `1.0.0`). */
  scopeVersion?: string;
  /** Additional static resource attributes. */
  resourceAttributes?: Record<string, OtelAttrValue>;
  /** Optional explicit W3C trace ID (32 lowercase hex chars). */
  traceId?: string;
  /** Optional monotonic clock override for deterministic tests (milliseconds). */
  nowMs?: () => number;
}

/** Optional sink configuration for {@link exportOtelTrace}. */
export interface OtelExportOptions {
  /** When provided, writes the formatted OTLP/JSON payload to this file path. */
  file?: string;
  /** Optional callback/exporter (for example an OTLP/HTTP sender). Errors are captured, not thrown. */
  exporter?: (payload: OtelTraceExport) => Promise<void> | void;
}

/** Outcome returned by {@link exportOtelTrace}. */
export interface OtelExportResult {
  /** Whether the file export succeeded (when `file` was requested). */
  fileWritten?: string;
  /** Whether the custom exporter succeeded (when `exporter` was requested). */
  exported: boolean;
  /** Non-fatal error messages captured from optional sinks. */
  errors: string[];
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/;

/** Generates a random 16-byte W3C trace ID (32 lowercase hex chars). */
export function generateTraceId(): string {
  return randomBytes(16).toString("hex");
}

/** Generates a random 8-byte W3C span ID (16 lowercase hex chars). */
export function generateSpanId(): string {
  return randomBytes(8).toString("hex");
}

/** Encodes a millisecond timestamp as a nanosecond Unix epoch decimal string. */
export function msToUnixNano(ms: number): string {
  return `${BigInt(Math.max(0, Math.round(ms))) * 1_000_000n}`;
}

/** Encodes a plain record into OTLP/JSON key-value attributes. */
export function encodeAttributes(attrs: Record<string, OtelAttrValue | undefined>): OtelKeyValue[] {
  const out: OtelKeyValue[] = [];
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    if (typeof value === "boolean") {
      out.push({ key, value: { boolValue: value } });
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      if (Number.isInteger(value)) {
        out.push({ key, value: { intValue: String(value) } });
      } else {
        out.push({ key, value: { doubleValue: value } });
      }
    } else {
      out.push({ key, value: { stringValue: value } });
    }
  }
  return out;
}

/**
 * Records nested OpenTelemetry spans for a single trace and serializes them
 * into an OTLP/JSON {@link OtelTraceExport} payload.
 */
export class TraceRecorder {
  /** Shared W3C trace ID for every span created by this recorder. */
  readonly traceId: string;
  private readonly spans: OtelSpan[] = [];
  private readonly serviceName: string;
  private readonly scopeName: string;
  private readonly scopeVersion: string;
  private readonly resourceAttributes: Record<string, OtelAttrValue>;
  private readonly nowMs: () => number;

  /**
   * Creates a new trace recorder.
   *
   * @param opts - Service name, optional resource attributes and clock override.
   */
  constructor(opts: TraceRecorderOptions) {
    this.traceId = opts.traceId && TRACE_ID_RE.test(opts.traceId) ? opts.traceId : generateTraceId();
    this.serviceName = opts.serviceName;
    this.scopeName = opts.scopeName ?? "@kesher/agent";
    this.scopeVersion = opts.scopeVersion ?? "1.0.0";
    this.resourceAttributes = { ...opts.resourceAttributes };
    this.nowMs = opts.nowMs ?? Date.now;
  }

  /**
   * Opens a new span linked to an optional parent span ID.
   *
   * @param name - Span name (for example `team.plan` or `team.specialist`).
   * @param opts - Optional parent span ID, kind, and initial attributes.
   * @returns Handle used to annotate and finish the span.
   */
  startSpan(
    name: string,
    opts?: {
      parentSpanId?: string;
      kind?: 1 | 2 | 3;
      attributes?: Record<string, OtelAttrValue | undefined>;
    },
  ): ActiveSpan {
    const spanId = generateSpanId();
    const startMs = this.nowMs();
    const startTimeUnixNano = msToUnixNano(startMs);
    const attrMap: Record<string, OtelAttrValue | undefined> = { ...opts?.attributes };
    const events: OtelSpanEvent[] = [];
    let endedSpan: OtelSpan | undefined;

    const span: ActiveSpan = {
      traceId: this.traceId,
      spanId,
      ...(opts?.parentSpanId ? { parentSpanId: opts.parentSpanId } : {}),
      setAttribute: (key, value) => {
        attrMap[key] = value;
      },
      addEvent: (eventName, attributes) => {
        events.push({
          name: eventName,
          timeUnixNano: msToUnixNano(this.nowMs()),
          attributes: attributes ? encodeAttributes(attributes) : [],
        });
      },
      end: (status) => {
        if (endedSpan) return endedSpan;
        const endMs = Math.max(startMs, this.nowMs());
        const otelStatus: OtelSpanStatus = !status
          ? { code: 1 }
          : status.ok
            ? { code: 1, ...(status.message ? { message: status.message } : {}) }
            : { code: 2, ...(status.message ? { message: status.message } : {}) };
        endedSpan = {
          traceId: this.traceId,
          spanId,
          ...(opts?.parentSpanId ? { parentSpanId: opts.parentSpanId } : {}),
          name,
          kind: opts?.kind ?? 1,
          startTimeUnixNano,
          endTimeUnixNano: msToUnixNano(endMs),
          attributes: encodeAttributes(attrMap),
          events,
          status: otelStatus,
        };
        this.spans.push(endedSpan);
        return endedSpan;
      },
    };
    return span;
  }

  /** Returns a copy of all completed spans recorded so far. */
  getSpans(): OtelSpan[] {
    return [...this.spans];
  }

  /** Serializes all completed spans as an OTLP/JSON payload. */
  toOtlpJson(): OtelTraceExport {
    return {
      resourceSpans: [
        {
          resource: {
            attributes: encodeAttributes({
              "service.name": this.serviceName,
              ...this.resourceAttributes,
            }),
          },
          scopeSpans: [
            {
              scope: {
                name: this.scopeName,
                version: this.scopeVersion,
              },
              spans: this.getSpans(),
            },
          ],
        },
      ],
    };
  }
}

/**
 * Checks whether an object matches the core structural invariants of an
 * OTLP/JSON trace export (non-empty `resourceSpans`, valid W3C hex IDs,
 * ordered start/end timestamps, valid status codes).
 *
 * @param payload - Candidate OTLP/JSON object to validate.
 * @returns List of validation problems (empty array means valid).
 */
export function validateOtelTrace(payload: OtelTraceExport): string[] {
  const problems: string[] = [];
  if (!Array.isArray(payload.resourceSpans) || payload.resourceSpans.length === 0) {
    problems.push("missing resourceSpans");
    return problems;
  }
  const spanIdRe = /^[0-9a-f]{16}$/;
  const knownSpanIds = new Set<string>();
  const pendingParents: Array<{ name: string; parentSpanId: string }> = [];
  for (const rs of payload.resourceSpans) {
    if (!Array.isArray(rs.scopeSpans) || rs.scopeSpans.length === 0) {
      problems.push("resourceSpan missing scopeSpans");
      continue;
    }
    for (const ss of rs.scopeSpans) {
      for (const span of ss.spans) {
        if (!TRACE_ID_RE.test(span.traceId)) problems.push(`span '${span.name}' has invalid traceId`);
        if (!spanIdRe.test(span.spanId)) problems.push(`span '${span.name}' has invalid spanId`);
        if (BigInt(span.endTimeUnixNano) < BigInt(span.startTimeUnixNano)) {
          problems.push(`span '${span.name}' ends before it starts`);
        }
        if (span.status.code !== 0 && span.status.code !== 1 && span.status.code !== 2) {
          problems.push(`span '${span.name}' has invalid status code`);
        }
        knownSpanIds.add(span.spanId);
        if (span.parentSpanId) pendingParents.push({ name: span.name, parentSpanId: span.parentSpanId });
      }
    }
  }
  for (const p of pendingParents) {
    if (!knownSpanIds.has(p.parentSpanId)) {
      problems.push(`span '${p.name}' references missing parentSpanId '${p.parentSpanId}'`);
    }
  }
  return problems;
}

/**
 * Exports a completed {@link OtelTraceExport} payload to optional sinks
 * (JSON file and/or custom exporter callback). Failures are captured and
 * returned rather than thrown so tracing never aborts an agent run.
 *
 * @param payload - Completed OTLP/JSON trace payload.
 * @param opts - Optional file path and/or exporter callback.
 * @returns Export summary with any non-fatal errors encountered.
 */
export async function exportOtelTrace(payload: OtelTraceExport, opts: OtelExportOptions): Promise<OtelExportResult> {
  const errors: string[] = [];
  let fileWritten: string | undefined;
  let exported = false;

  if (opts.file) {
    try {
      await mkdir(dirname(opts.file), { recursive: true });
      await writeFile(opts.file, JSON.stringify(payload, null, 2), "utf8");
      fileWritten = opts.file;
    } catch (err) {
      errors.push(`file export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (opts.exporter) {
    try {
      await opts.exporter(payload);
      exported = true;
    } catch (err) {
      errors.push(`exporter failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { ...(fileWritten ? { fileWritten } : {}), exported, errors };
}
