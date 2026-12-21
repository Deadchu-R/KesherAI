/**
 * kesherd RPC v1 (docs/KESHERD.md): the TypeScript side of the contract in `apps/kesherd/rpc-v1.json`, kept by hand.
 * kesherd-rpc.test.ts reads that file and fails when the two disagree (paths, ids, response keys, event names, port,
 * token variable), so a change to the daemon's contract has to change this file too.
 */

/** The contract version these types describe. */
export const KESHERD_RPC_VERSION = "v1";
/** kesherd's port when nothing else is set. */
export const KESHERD_DEFAULT_PORT = 7429;
/** The environment variable that holds kesherd's bearer token (the daemon and the probe both read it). */
export const KESHERD_TOKEN_ENV = "KESHERD_TOKEN";
/** The environment variable that may give the probe kesherd's address (`http://127.0.0.1:7429`). */
export const KESHERD_URL_ENV = "KESHERD_URL";

/** `GET /v1/health`. */
export interface KesherdHealth {
  ok: boolean;
  service: string;
  rpc: string;
}

/** `GET /v1/version`. */
export interface KesherdVersion {
  name: string;
  version: string;
  rpc: string;
  os: string;
  arch: string;
}

/** The first event on `GET /v1/events`. */
export interface KesherdHello {
  service: string;
  version: string;
  rpc: string;
}

/** A heartbeat on `GET /v1/events`: a counter from 1 and the time in ms since 1970. */
export interface KesherdHeartbeat {
  seq: number;
  at: number;
}

/** The body of every error answer. */
export interface KesherdError {
  error: string;
}

/** The events `/v1/events` sends, by name. */
export interface KesherdEvents {
  hello: KesherdHello;
  heartbeat: KesherdHeartbeat;
}

/** One endpoint as the contract lists it: the response keys (or, for the stream, the event names). */
export interface KesherdEndpoint {
  id: string;
  method: "GET";
  path: string;
  /** Response keys and their JSON types (JSON answers). */
  response?: Record<string, "string" | "number" | "boolean">;
  /** Event names and their keys (the SSE stream). */
  events?: Record<string, Record<string, "string" | "number" | "boolean">>;
}

/** The endpoints of RPC v1, the same as `apps/kesherd/rpc-v1.json` lists them. */
export const KESHERD_ENDPOINTS: readonly KesherdEndpoint[] = [
  { id: "health", method: "GET", path: "/v1/health", response: { ok: "boolean", service: "string", rpc: "string" } },
  { id: "version", method: "GET", path: "/v1/version", response: { name: "string", version: "string", rpc: "string", os: "string", arch: "string" } },
  {
    id: "events",
    method: "GET",
    path: "/v1/events",
    events: { hello: { service: "string", version: "string", rpc: "string" }, heartbeat: { seq: "number", at: "number" } },
  },
];

/**
 * Whether a parsed `/v1/version` answer has the contract's shape.
 *
 * @param v - The parsed JSON.
 * @returns True for a well-formed answer.
 */
export function isKesherdVersion(v: unknown): v is KesherdVersion {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return ["name", "version", "rpc", "os", "arch"].every((k) => typeof o[k] === "string");
}
