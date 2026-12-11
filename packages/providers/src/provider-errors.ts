/**
 * Provider-specific HTTP and SSE error normalizer.
 *
 * Maps vendor-specific inner status codes and stream-embedded limit refusals
 * to canonical {@link ProviderFault} values so retry, fallback and telemetry
 * logic can stay provider-agnostic.
 *
 * Supported providers:
 * - Z.AI (GLM): inner codes 1302, 1305, 1308, 1310, 1113
 * - OpenRouter: upstream_provider_shared_pool 429s
 * - Mistral: 402 / 2314 quota errors
 * - SSE streams: `error` events and JSON payloads embedded in `data:` lines
 */

/** Canonical fault kinds shared across providers. */
export type ProviderFault =
  | "rate_limit"
  | "quota_exhausted"
  | "upstream_overload"
  | "invalid_request"
  | "auth"
  | "not_found"
  | "server_error"
  | "unknown";

/** A normalized provider error: the canonical fault plus the original signals. */
export interface NormalizedProviderError {
  /** The canonical fault. */
  fault: ProviderFault;
  /** The outer HTTP status (0 when only a stream payload is available). */
  httpStatus: number;
  /** A provider-specific inner code, when present. */
  innerCode?: number | string;
  /** The raw message that was parsed. */
  message: string;
  /** Which provider produced the error (when known). */
  provider?: string;
}

/** Options for {@link normalizeProviderError}. */
export interface NormalizeOptions {
  /** Provider id hint (e.g. "zai", "openrouter", "mistral"). */
  provider?: string;
  /** Outer HTTP status. */
  httpStatus?: number;
  /** Raw response body or SSE payload text. */
  body?: string;
  /** Parsed JSON body, when already available. */
  json?: unknown;
  /** Error message fallback when no body is provided. */
  message?: string;
}

const ZAI_RATE_LIMIT_CODES = new Set([1302, 1305, 1308, 1310]);
const ZAI_QUOTA_CODES = new Set([1113]);

const OPENROUTER_SHARED_POOL_RE = /upstream_provider_shared_pool/i;
const MISTRAL_QUOTA_RE = /quota|billing|insufficient.{0,20}(credits?|balance)/i;

/**
 * Reads an inner numeric code from common provider JSON shapes.
 *
 * @param json - Parsed response body.
 * @returns The inner code, or undefined when none is found.
 */
function readInnerCode(json: unknown): number | string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const obj = json as Record<string, unknown>;
  const candidates = [obj.code, obj.error_code, obj.inner_code, obj.err_code];
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c)) return c;
    if (typeof c === "string" && /^\d+$/.test(c)) return c;
  }
  if (obj.error && typeof obj.error === "object") {
    const err = obj.error as Record<string, unknown>;
    for (const c of [err.code, err.inner_code, err.err_code]) {
      if (typeof c === "number" && Number.isFinite(c)) return c;
      if (typeof c === "string" && /^\d+$/.test(c)) return c;
    }
  }
  return undefined;
}

/**
 * Extracts a readable message from a parsed JSON body.
 *
 * @param json - Parsed response body.
 * @returns The best-effort message string.
 */
function readMessage(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const obj = json as Record<string, unknown>;
  const direct = obj.message ?? obj.msg ?? obj.detail ?? obj.error_message;
  if (typeof direct === "string") return direct;
  if (obj.error) {
    if (typeof obj.error === "string") return obj.error;
    if (typeof obj.error === "object") {
      const err = obj.error as Record<string, unknown>;
      const nested = err.message ?? err.msg ?? err.detail;
      if (typeof nested === "string") return nested;
    }
  }
  return "";
}

function classifyZai(inner: number | string | undefined, message: string): ProviderFault {
  if (inner === undefined) return "unknown";
  const code = typeof inner === "string" ? Number.parseInt(inner, 10) : inner;
  if (!Number.isFinite(code)) return "unknown";
  if (ZAI_RATE_LIMIT_CODES.has(code)) return "rate_limit";
  if (ZAI_QUOTA_CODES.has(code)) return "quota_exhausted";
  return "unknown";
}

function classifyOpenRouter(httpStatus: number, message: string): ProviderFault {
  if (httpStatus === 429 && OPENROUTER_SHARED_POOL_RE.test(message)) return "upstream_overload";
  return "unknown";
}

function classifyMistral(httpStatus: number, inner: number | string | undefined, message: string): ProviderFault {
  if (httpStatus === 402) return "quota_exhausted";
  const code = typeof inner === "string" ? Number.parseInt(inner, 10) : inner;
  if (code === 2314) return "quota_exhausted";
  if (MISTRAL_QUOTA_RE.test(message)) return "quota_exhausted";
  return "unknown";
}

function classifyHttpStatus(status: number): ProviderFault {
  if (status === 429) return "rate_limit";
  if (status === 402) return "quota_exhausted";
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status >= 400 && status < 500) return "invalid_request";
  if (status >= 500) return "server_error";
  return "unknown";
}

/**
 * Normalizes a provider error into a canonical fault.
 *
 * @param options - The error signals to inspect.
 * @returns A normalized error with the best-fit fault.
 */
export function normalizeProviderError(options: NormalizeOptions): NormalizedProviderError {
  const httpStatus = options.httpStatus ?? 0;
  const provider = options.provider?.toLowerCase();
  let json = options.json;
  let bodyText = options.body ?? "";
  if (!json && bodyText) {
    try {
      json = JSON.parse(bodyText);
    } catch {
      // not JSON; keep bodyText only
    }
  }
  const inner = readInnerCode(json);
  const message = readMessage(json) || bodyText.slice(0, 500) || options.message || "";

  let fault: ProviderFault = "unknown";
  if (provider === "zai") {
    fault = classifyZai(inner, message);
  } else if (provider === "openrouter") {
    fault = classifyOpenRouter(httpStatus, message);
  } else if (provider === "mistral") {
    fault = classifyMistral(httpStatus, inner, message);
  }

  if (fault === "unknown" && httpStatus > 0) fault = classifyHttpStatus(httpStatus);
  if (fault === "unknown" && /rate.?limit|too many requests|concurrent/i.test(message)) fault = "rate_limit";

  return {
    fault,
    httpStatus,
    innerCode: inner,
    message,
    provider,
  };
}

/**
 * Normalizes an SSE stream error event or data payload.
 *
 * Stream errors arrive either as `event: error` frames or as JSON objects
 * embedded in a regular `data:` line. This helper parses both shapes and
 * reuses {@link normalizeProviderError}.
 *
 * @param payload - The SSE `data:` value (already stripped of the `data:` prefix).
 * @param options - Provider context forwarded to the normalizer.
 * @returns The normalized error, or undefined when the payload is not an error.
 */
export function normalizeSseError(payload: string, options: Omit<NormalizeOptions, "body"> = {}): NormalizedProviderError | undefined {
  if (!payload) return undefined;
  const trimmed = payload.trim();
  if (!trimmed) return undefined;
  if (trimmed === "[DONE]") return undefined;

  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    // Not JSON: treat as a plain-text error only when it looks like one.
    if (/error|fail|refused|limit|quota/i.test(trimmed)) {
      return normalizeProviderError({ ...options, body: trimmed });
    }
    return undefined;
  }

  if (!json || typeof json !== "object") return undefined;
  const obj = json as Record<string, unknown>;
  const isError = obj.type === "error" || obj.event === "error" || !!obj.error;
  if (!isError) return undefined;

  return normalizeProviderError({ ...options, json, body: trimmed });
}