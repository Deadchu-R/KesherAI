/**
 * Provider-specific error normalizer and inner-code/SSE parser.
 *
 * Maps vendor HTTP errors and mid-stream SSE error payloads to canonical
 * {@link FaultClass} values so the rest of KesherAI can decide whether to
 * retry, switch model, cool down or surface the message to the user without
 * knowing each provider's wire format.
 *
 * Supported vendors / codes:
 * - Z.AI (GLM): inner codes 1308/1310 (rate limit), 1302 (auth/quota),
 *   1305 (model unavailable), 1113 (invalid request).
 * - OpenRouter: `upstream_provider_shared_pool` 429s mapped to rate limit.
 * - Mistral: code 2314 (rate limit / quota).
 * - OpenCode Go / Gemini: mid-stream SSE `error` objects parsed into the
 *   matching fault class (rate limit, auth, overload, invalid request).
 */

/** Canonical fault classes for provider errors. */
export type FaultClass =
  | "rate_limit"
  | "quota"
  | "auth"
  | "overload"
  | "invalid_request"
  | "model_unavailable"
  | "network"
  | "unknown";

/** A normalized provider error with its canonical class and original details. */
export interface NormalizedProviderError {
  /** The canonical fault class. */
  fault: FaultClass;
  /** The original HTTP status, or 0 for mid-stream SSE errors. */
  status: number;
  /** A human-readable message (vendor text when available). */
  message: string;
  /** Vendor-specific inner code, when parsed from the body. */
  innerCode?: number | string;
  /** Retry-after seconds from headers or body, when present. */
  retryAfterSeconds?: number;
}

/**
 * Parses a JSON body that may carry a vendor error envelope. Returns the
 * parsed object when it looks like an error payload, else undefined.
 */
function parseErrorBody(text: string): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    const json = JSON.parse(text);
    if (json && typeof json === "object") return json as Record<string, unknown>;
  } catch {
    // Not JSON; callers fall back to text matching.
  }
  return undefined;
}

/** Reads a nested `error.code` / `error.message` / `code` / `message` safely. */
function readErrorFields(body: Record<string, unknown>): { code?: unknown; message?: string; retryAfter?: number } {
  const err = body.error && typeof body.error === "object" ? (body.error as Record<string, unknown>) : body;
  const code = err.code ?? err.inner_code ?? err.innerCode ?? err.err_code ?? err.errCode;
  const message = typeof err.message === "string" ? err.message : typeof body.message === "string" ? body.message : undefined;
  const retryAfter = Number(err.retry_after ?? err.retryAfter ?? body.retry_after ?? body.retryAfter);
  return { code, message, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined };
}

/** Classifies Z.AI (GLM) inner codes. */
function classifyZai(code: number): FaultClass {
  switch (code) {
    case 1308:
    case 1310:
      return "rate_limit";
    case 1302:
      return "quota";
    case 1305:
      return "model_unavailable";
    case 1113:
      return "invalid_request";
    default:
      return "unknown";
  }
}

/** Classifies Mistral error codes. */
function classifyMistral(code: number): FaultClass {
  if (code === 2314) return "rate_limit";
  if (code >= 2300 && code < 2400) return "rate_limit";
  return "unknown";
}

/** Detects OpenRouter shared-pool 429s from the body text or parsed body. */
function isOpenRouterSharedPool(status: number, body: Record<string, unknown> | undefined, text: string): boolean {
  if (status !== 429) return false;
  if (body) {
    const msg = readErrorFields(body).message ?? "";
    if (/upstream_provider_shared_pool/i.test(msg)) return true;
    const meta = body.metadata && typeof body.metadata === "object" ? (body.metadata as Record<string, unknown>) : undefined;
    if (meta && /shared_pool/i.test(String(meta.raw ?? ""))) return true;
  }
  return /upstream_provider_shared_pool/i.test(text);
}

/**
 * Normalizes an HTTP error response into a canonical fault.
 *
 * @param status - The HTTP status code.
 * @param bodyText - The raw response body (truncated is fine).
 * @param headers - Optional rate-limit / retry-after headers (lower-cased keys).
 * @returns The normalized error.
 */
export function normalizeHttpError(
  status: number,
  bodyText: string,
  headers?: Record<string, string>,
): NormalizedProviderError {
  const body = parseErrorBody(bodyText);
  const fields = body ? readErrorFields(body) : { code: undefined, message: undefined, retryAfter: undefined };
  const retryHeader = Number(headers?.["retry-after"]);
  const retryAfterSeconds = Number.isFinite(fields.retryAfter!) ? fields.retryAfter! : Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : undefined;
  const message = fields.message ?? (bodyText.slice(0, 300) || `HTTP ${status}`);

  // Z.AI inner codes.
  const numericCode = typeof fields.code === "number" ? fields.code : typeof fields.code === "string" ? Number(fields.code) : NaN;
  if (Number.isFinite(numericCode)) {
    const zFault = classifyZai(numericCode);
    if (zFault !== "unknown") {
      return { fault: zFault, status, message, innerCode: numericCode, retryAfterSeconds };
    }
    const mFault = classifyMistral(numericCode);
    if (mFault !== "unknown") {
      return { fault: mFault, status, message, innerCode: numericCode, retryAfterSeconds };
    }
  }

  // OpenRouter shared-pool 429.
  if (isOpenRouterSharedPool(status, body, bodyText)) {
    return { fault: "rate_limit", status, message, innerCode: fields.code as string | number | undefined, retryAfterSeconds };
  }

  // Generic HTTP mapping.
  if (status === 429) return { fault: "rate_limit", status, message, retryAfterSeconds };
  if (status === 401 || status === 403) return { fault: "auth", status, message, retryAfterSeconds };
  if (status === 400 || status === 422) return { fault: "invalid_request", status, message, retryAfterSeconds };
  if (status === 404 || status === 410) return { fault: "model_unavailable", status, message, retryAfterSeconds };
  if (status === 503 || status === 529) return { fault: "overload", status, message, retryAfterSeconds };
  if (status >= 500 && status < 600) return { fault: "overload", status, message, retryAfterSeconds };
  if (status === 0) return { fault: "network", status, message, retryAfterSeconds };

  return { fault: "unknown", status, message, retryAfterSeconds };
}

/**
 * Normalizes a mid-stream SSE error payload (OpenCode Go / Gemini style).
 *
 * @param data - The raw `data:` line text (already stripped of the `data:` prefix).
 * @returns The normalized error when the payload is an error, else undefined.
 */
export function normalizeSseError(data: string): NormalizedProviderError | undefined {
  const body = parseErrorBody(data);
  if (!body) return undefined;
  const fields = readErrorFields(body);
  if (!fields.message && !fields.code) return undefined;

  const numericCode = typeof fields.code === "number" ? fields.code : typeof fields.code === "string" ? Number(fields.code) : NaN;
  const message = fields.message ?? data.slice(0, 300);
  const retryAfterSeconds = Number.isFinite(fields.retryAfter!) ? fields.retryAfter! : undefined;

  if (Number.isFinite(numericCode)) {
    const zFault = classifyZai(numericCode);
    if (zFault !== "unknown") return { fault: zFault, status: 0, message, innerCode: numericCode, retryAfterSeconds };
    const mFault = classifyMistral(numericCode);
    if (mFault !== "unknown") return { fault: mFault, status: 0, message, innerCode: numericCode, retryAfterSeconds };
  }

  const text = message.toLowerCase();
  if (/rate.?limit|too many requests|upstream_provider_shared_pool/i.test(text)) {
    return { fault: "rate_limit", status: 0, message, innerCode: fields.code as string | number | undefined, retryAfterSeconds };
  }
  if (/quota|usage limit|credit|billing/i.test(text)) return { fault: "quota", status: 0, message, retryAfterSeconds };
  if (/unauthorized|forbidden|api key|invalid.*key|permission/i.test(text)) return { fault: "auth", status: 0, message, retryAfterSeconds };
  if (/overloaded|capacity|try again later|service unavailable/i.test(text)) return { fault: "overload", status: 0, message, retryAfterSeconds };
  if (/invalid|bad request|malformed|unsupported/i.test(text)) return { fault: "invalid_request", status: 0, message, retryAfterSeconds };
  if (/model.*not found|not available|deprecated/i.test(text)) return { fault: "model_unavailable", status: 0, message, retryAfterSeconds };

  return { fault: "unknown", status: 0, message, innerCode: fields.code as string | number | undefined, retryAfterSeconds };
}