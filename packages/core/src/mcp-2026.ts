// MCP 2026-07-28 for the host: server/discover, signed requestState (pause/resume) and deferred tool loading
// through tool_search, so a chat with many MCP servers sends two small tools instead of hundreds of schemas.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AgentTool } from "@kesher/agent";

/** The newest MCP version the host offers; servers that do not know it answer with an older one. */
export const PROTOCOL_2026 = "2026-07-28";

/** What a server says about itself in `server/discover` (all optional: older servers send less). */
export interface McpDiscovery {
  /** Versions the server speaks, newest first. */
  versions: string[];
  /** Capability names the server offers ("tools", "resources", "prompts", "tasks"). */
  capabilities: string[];
  /** Extension ids ("io.modelcontextprotocol/ui"). */
  extensions: string[];
  /** Short text for the model, when the server sends one. */
  instructions?: string;
}

/**
 * Reads a `server/discover` answer into a fixed shape; anything malformed is dropped, never thrown.
 *
 * @param raw - The JSON-RPC result.
 * @returns The discovery, with empty lists for missing parts.
 */
export function parseDiscover(raw: unknown): McpDiscovery {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 50) : []);
  const keys = (v: unknown): string[] => (Array.isArray(v) ? strings(v) : v && typeof v === "object" ? Object.keys(v).slice(0, 50) : []);
  return {
    versions: strings(r.supportedVersions ?? r.protocolVersions),
    capabilities: keys(r.capabilities),
    extensions: keys(r.extensions),
    ...(typeof r.instructions === "string" ? { instructions: r.instructions.slice(0, 4000) } : {}),
  };
}

/**
 * Whether a negotiated version is 2026-07-28 or newer (versions are dates, so text order is date order).
 *
 * @param version - The version the server answered in `initialize`.
 */
export function speaks2026(version: string | undefined): boolean {
  return typeof version === "string" && /^\d{4}-\d{2}-\d{2}$/.test(version) && version >= PROTOCOL_2026;
}

/** A paused request: what to send again when it resumes. */
export interface RequestState {
  /** The server the request was for. */
  server: string;
  /** The JSON-RPC method ("tools/call"). */
  method: string;
  /** Its params. */
  params: Record<string, unknown>;
  /** The server's own opaque state, sent back as is on resume. */
  serverState?: string;
  /** When the pause stops being valid (ms since 1970). */
  exp: number;
}

const b64 = (b: Buffer | string): string => Buffer.from(b).toString("base64url");

/** Makes a random key for {@link signRequestState} (kept in memory: a restart ends old pauses). */
export function newStateKey(): Buffer {
  return randomBytes(32);
}

/**
 * Signs a paused request so it can be handed out (to the interface, a phone) and resumed later unchanged.
 *
 * @param state - The paused request.
 * @param key - The host's secret key.
 * @returns `payload.signature`, both base64url.
 */
export function signRequestState(state: RequestState, key: Buffer): string {
  const body = b64(JSON.stringify(state));
  return `${body}.${b64(createHmac("sha256", key).update(body).digest())}`;
}

/**
 * Checks a signed paused request: a changed, foreign or expired token gives undefined.
 *
 * @param token - From {@link signRequestState}.
 * @param key - The host's secret key.
 * @param now - The time now (ms), for tests.
 * @returns The paused request, or undefined.
 */
export function verifyRequestState(token: string, key: Buffer, now = Date.now()): RequestState | undefined {
  const [body, sig, extra] = String(token).split(".");
  if (!body || !sig || extra !== undefined) return undefined;
  const want = createHmac("sha256", key).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as RequestState;
    if (typeof s.exp !== "number" || s.exp < now || typeof s.server !== "string" || typeof s.method !== "string") return undefined;
    return s;
  } catch {
    return undefined;
  }
}

/** More MCP tools than this and they are loaded on demand through tool_search. */
export const DEFER_TOOLS_AT = 40;

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

/**
 * Ranks tools for a search: name words count three times, description words once.
 *
 * @param tools - The tools to search.
 * @param query - What the model is looking for.
 * @param limit - At most this many results.
 * @returns The best tools, best first (only ones that match at least one word).
 */
export function searchTools(tools: AgentTool[], query: string, limit = 8): AgentTool[] {
  const q = words(query);
  if (!q.length) return [];
  const scored = tools.map((t) => {
    const name = words(t.spec.name.replace(/_/g, " "));
    const desc = words(t.spec.description ?? "");
    let score = 0;
    for (const w of q) {
      if (name.some((n) => n.startsWith(w))) score += 3;
      if (desc.some((d) => d.startsWith(w))) score += 1;
    }
    return { t, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.t);
}

/**
 * Deferred tool loading: up to `at` tools are offered as they are; above that, the model gets `tool_search`
 * (finds tools and returns their schemas) and `tool_call` (runs one found tool). A call keeps the real tool's
 * approval: `tool_call` asks first (risk exec) and its card shows the real tool's preview.
 *
 * @param tools - The MCP tools.
 * @param at - The threshold (default {@link DEFER_TOOLS_AT}).
 * @returns The tools to offer.
 */
export function deferTools(tools: AgentTool[], at = DEFER_TOOLS_AT): AgentTool[] {
  if (tools.length <= at) return tools;
  const byName = new Map(tools.map((t) => [t.spec.name, t]));
  const found = (input: Record<string, unknown>): AgentTool => {
    const t = byName.get(String(input.name ?? ""));
    if (!t) throw new Error(`Unknown tool "${String(input.name)}". Use tool_search first.`);
    return t;
  };
  const args = (input: Record<string, unknown>): Record<string, unknown> => (input.input && typeof input.input === "object" ? (input.input as Record<string, unknown>) : {});
  return [
    {
      spec: {
        name: "tool_search",
        description: `Finds tools from the connected MCP servers (${tools.length} tools, loaded on demand). Give words for what you need; returns names, descriptions and input schemas. Then run one with tool_call.`,
        inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
      },
      risk: "read",
      run: async (input) => {
        const hits = searchTools(tools, String(input.query ?? ""), Math.min(20, Math.max(1, Number(input.limit) || 8)));
        if (!hits.length) return { output: "No tools matched. Try other words." };
        return { output: JSON.stringify(hits.map((t) => t.spec), null, 2) };
      },
    },
    {
      spec: {
        name: "tool_call",
        description: "Runs a tool found with tool_search: name is its exact name, input its arguments.",
        inputSchema: { type: "object", properties: { name: { type: "string" }, input: { type: "object" } }, required: ["name"] },
      },
      risk: "exec",
      preview: async (input, ctx) => {
        const t = byName.get(String(input.name ?? ""));
        return t?.preview ? t.preview(args(input), ctx) : `${String(input.name)}\n${JSON.stringify(args(input), null, 2)}`;
      },
      run: async (input, ctx) => found(input).run(args(input), ctx),
    },
  ];
}
