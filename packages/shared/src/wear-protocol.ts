/**
 * Versioned RPC protocol for the Wear OS companion app. Defines the wire
 * shape of every request and response between the watch and the phone/PC,
 * enforces a hard 100 KB payload limit on both sides, and exposes an explicit
 * method allowlist so unknown calls are rejected before parsing.
 *
 * The protocol is intentionally tiny: only what the watch actually needs
 * (status, approvals, quick replies). Everything else stays on the phone.
 */

/** Current protocol version. Bump when the wire shape changes. */
export const WEAR_PROTOCOL_VERSION = 1;

/** Hard ceiling for any single message, in bytes (100 KB). */
export const WEAR_MAX_PAYLOAD_BYTES = 100 * 1024;

/** Methods the watch is allowed to call. Keep this list small and reviewed. */
export const WEAR_ALLOWED_METHODS = [
  "status.get",
  "approval.list",
  "approval.respond",
  "reply.send",
] as const;

/** A method name the watch may call. */
export type WearMethod = (typeof WEAR_ALLOWED_METHODS)[number];

/** Base envelope shared by every request and response. */
export interface WearEnvelope {
  /** Protocol version; must match {@link WEAR_PROTOCOL_VERSION}. */
  v: number;
  /** Monotonic request id; echoed back in the response. */
  id: number;
}

/** A request from the watch to the phone/PC. */
export interface WearRequest extends WearEnvelope {
  /** The method to invoke. */
  method: WearMethod;
  /** Method-specific parameters; undefined for parameterless calls. */
  params?: unknown;
}

/** A successful response back to the watch. */
export interface WearResponseOk extends WearEnvelope {
  ok: true;
  /** Method-specific result payload. */
  result: unknown;
}

/** An error response back to the watch. */
export interface WearResponseErr extends WearEnvelope {
  ok: false;
  /** Machine-readable error code. */
  code:
    | "bad-version"
    | "unknown-method"
    | "payload-too-large"
    | "invalid-json"
    | "internal";
  /** Human-readable detail (short, no secrets). */
  message: string;
}

/** Any response the watch may receive. */
export type WearResponse = WearResponseOk | WearResponseErr;

/** Result of validating an inbound payload. */
export interface WearValidation {
  ok: boolean;
  error?: WearResponseErr["code"];
  message?: string;
}

/**
 * Checks whether a raw byte length is within the protocol's payload limit.
 *
 * @param bytes - Length of the UTF-8 encoded JSON payload.
 * @returns Validation outcome; `ok` is true when under the limit.
 */
export function validateWearPayloadSize(bytes: number): WearValidation {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return { ok: false, error: "invalid-json", message: "invalid length" };
  }
  if (bytes > WEAR_MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      error: "payload-too-large",
      message: `payload ${bytes} exceeds ${WEAR_MAX_PAYLOAD_BYTES}`,
    };
  }
  return { ok: true };
}

/**
 * Checks whether a method name is on the allowlist.
 *
 * @param method - Candidate method string.
 * @returns Validation outcome; `ok` is true when allowed.
 */
export function validateWearMethod(method: unknown): WearValidation {
  if (typeof method !== "string") {
    return { ok: false, error: "unknown-method", message: "method not a string" };
  }
  if (!(WEAR_ALLOWED_METHODS as readonly string[]).includes(method)) {
    return { ok: false, error: "unknown-method", message: `method ${method} not allowed` };
  }
  return { ok: true };
}

/**
 * Validates an inbound request envelope without touching its params.
 *
 * @param req - Parsed request object.
 * @returns Validation outcome; when `ok` is false, the caller should reply
 *          with a {@link WearResponseErr} using the returned `error` code.
 */
export function validateWearRequest(req: unknown): WearValidation {
  if (!req || typeof req !== "object") {
    return { ok: false, error: "invalid-json", message: "not an object" };
  }
  const r = req as Record<string, unknown>;
  if (r.v !== WEAR_PROTOCOL_VERSION) {
    return { ok: false, error: "bad-version", message: `version ${String(r.v)}` };
  }
  if (typeof r.id !== "number" || !Number.isFinite(r.id)) {
    return { ok: false, error: "invalid-json", message: "missing id" };
  }
  return validateWearMethod(r.method);
}

/**
 * Encodes a request or response to JSON and checks the size bound.
 *
 * @param msg - Envelope to encode.
 * @returns `{ json, bytes }` when under the limit, or a validation failure.
 */
export function encodeWearMessage(msg: WearRequest | WearResponse):
  | { ok: true; json: string; bytes: number }
  | { ok: false; error: WearResponseErr["code"]; message: string } {
  const json = JSON.stringify(msg);
  const bytes = Buffer.byteLength(json, "utf8");
  const size = validateWearPayloadSize(bytes);
  if (!size.ok) {
    return { ok: false, error: size.error!, message: size.message! };
  }
  return { ok: true, json, bytes };
}

/**
 * Decodes a JSON payload into a request, enforcing size, shape and allowlist.
 *
 * @param json - Raw UTF-8 JSON string from the wire.
 * @returns The parsed request, or a validation failure describing why it was
 *          rejected. Callers should answer with a {@link WearResponseErr}
 *          built from the returned `error` code when `ok` is false.
 */
export function decodeWearRequest(json: string):
  | { ok: true; req: WearRequest; bytes: number }
  | { ok: false; error: WearResponseErr["code"]; message: string } {
  const bytes = Buffer.byteLength(json, "utf8");
  const size = validateWearPayloadSize(bytes);
  if (!size.ok) {
    return { ok: false, error: size.error!, message: size.message! };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: "invalid-json", message: "json parse failed" };
  }
  const v = validateWearRequest(parsed);
  if (!v.ok) {
    return { ok: false, error: v.error!, message: v.message! };
  }
  return { ok: true, req: parsed as WearRequest, bytes };
}