/**
 * A privacy-safe trace of the last {@link TRACE_MAX} Gemini-related requests to the hub (30.11): Gemini's "Connect to
 * an MCP server" kept failing after a successful consent and the Workers logs could not be read, so the hub keeps
 * the SHAPE of each Gemini step (register, authorize, consent, token, refresh, MCP) and shows it to the PC that owns
 * the Gemini connector (the `status` action of `POST /api/gemini-connector`).
 *
 * What is kept, and only that: the time, the step, the method, the path's kind (`/mcp/gemini/<secret>`, never the
 * secret), the status and our error code with a short reason, the request headers' shapes (whether there is a token
 * and its prefix kind, Accept, Content-Type, MCP-Protocol-Version, the Origin's host, the User-Agent's first 40
 * characters), the JSON-RPC method (and tool name) of MCP bodies, and which OAuth parameters were present (kinds, not
 * values). Never a token, secret, code, state, verifier, IP or body text. Every free text is cut and scrubbed of
 * anything that looks like a token.
 *
 * Which requests: those of a client with the Gemini audience (its redirect URIs are Gemini's relays), every request to
 * `/mcp/gemini*` and the Gemini metadata, and requests to `/mcp` (or the shared OAuth endpoints) whose token is
 * Gemini-bound, or whose token is missing or unknown while the User-Agent or Origin looks like Google. Claude's own
 * connector traffic is never kept.
 *
 * Kept in the Durable Object's storage as one settings row (a ring of {@link TRACE_MAX}), written only on such a request
 * and at most once every {@link TRACE_WRITE_GAP_MS}: the root metadata is open to anyone, so a flood of requests must
 * not use up the hub's daily row writes (security scan 30.11). Between writes the ring lives in memory.
 */
import type { Audience } from "./oauth.js";
import { clientAudience, GEMINI_SCOPES } from "./oauth.js";
import type { HubStore } from "./store.js";

/** How many attempts the ring keeps. */
export const TRACE_MAX = 30;
/** The least time between two storage writes of the ring (the newest attempts in between are kept in memory). */
export const TRACE_WRITE_GAP_MS = 10_000;
/** The settings row the ring is kept in. */
const TRACE_KEY = "geminiTrace";
/** At most this much of a request body is read for its shape (a JSON-RPC method comes first in practice). */
const BODY_PEEK = 64 * 1024;

/** Which step of Gemini's connection a request is. */
export type TraceStep = "metadata" | "register" | "authorize" | "consent" | "token" | "refresh" | "mcp" | "other";

/** Why a request was kept. */
export type TraceWhy = "gemini-path" | "gemini-client" | "gemini-token" | "google-caller";

/** One kept attempt: shapes only (see the file comment). */
export interface GeminiTraceEntry {
  at: number;
  step: TraceStep;
  method: string;
  /** The path's kind, e.g. `/mcp/gemini/<secret>` or `/.well-known/oauth-protected-resource/mcp/gemini`. */
  path: string;
  status: number;
  /** Our error code (`invalid_token`, `rpc -32601`, `tool-error`…). */
  error?: string;
  /** A short reason in words (our own message, cut and scrubbed). */
  reason?: string;
  /** The `error=` of a `WWW-Authenticate` answer, or `challenge` when it has none. */
  wwwAuth?: string;
  /** Where a redirect went: host or path, and the names (never values) of its parameters. */
  redirect?: string;
  /** `none`, `bearer kc_`, `bearer kr_`, `bearer other`, `bearer empty` or `other scheme`. */
  auth: string;
  accept?: string;
  contentType?: string;
  mcpVersion?: string;
  /** Whether an `Mcp-Session-Id` header came. */
  session?: boolean;
  originHost?: string;
  /** The User-Agent's first 40 characters. */
  ua?: string;
  /** JSON-RPC method(s) of an MCP body. */
  rpc?: string;
  /** `tools/call`'s tool name. */
  tool?: string;
  /** Which OAuth parameters were present, as kinds (e.g. `grant_type=authorization_code resource=mcp-gemini`). */
  params?: string;
  why: TraceWhy;
}

/** What the recorder may ask the hub about a request (no values are kept from the answers but the audience). */
export interface TraceLookup {
  /** A registered client's audience, or undefined when unknown. */
  clientAudience(id: string): Audience | undefined;
  /** An access token's audience (also when expired), or undefined when unknown. */
  tokenAudience(bearer: string): Promise<Audience | undefined>;
}

/**
 * Cuts a free text and scrubs anything that looks like a token or a long opaque value.
 *
 * @param s - The text.
 * @param max - The most characters kept.
 * @returns The safe text.
 */
export function safeText(s: string, max: number): string {
  return s
    .replace(/\b(k[a-z])_[\w.~-]+/g, "$1_…")
    .replace(/[\w.~+/=-]{24,}/g, "…")
    .replace(/\p{Cc}/gu, " ")
    .slice(0, max);
}

/**
 * The kind of a request path: the Gemini secret is never kept.
 *
 * @param path - The URL path.
 * @returns Its kind.
 */
export function pathKind(path: string): string {
  const wk = "/.well-known/oauth-protected-resource";
  if (path.startsWith(`${wk}/mcp/gemini/`)) return `${wk}/mcp/gemini/<secret>`;
  if (path === wk || path === `${wk}/mcp` || path === `${wk}/mcp/gemini` || path === "/.well-known/oauth-authorization-server") return path;
  if (path.startsWith("/.well-known/")) return "/.well-known/<other>";
  if (path.startsWith("/mcp/gemini/")) return "/mcp/gemini/<secret>";
  if (path.startsWith("/g/")) return "/g/<secret>";
  if (path === "/mcp" || path === "/mcp/gemini" || path === "/oauth/register" || path === "/oauth/authorize" || path === "/oauth/token" || path === "/api/oauth/decide") return path;
  return "<other>";
}

/** The step a path (and, for the token endpoint, its grant type) belongs to. */
function stepOf(path: string, grantType: string | null): TraceStep {
  if (path.startsWith("/.well-known/")) return "metadata";
  if (path === "/oauth/register") return "register";
  if (path === "/oauth/authorize") return "authorize";
  if (path === "/api/oauth/decide") return "consent";
  if (path === "/oauth/token") return grantType === "refresh_token" ? "refresh" : "token";
  if (path === "/mcp" || path.startsWith("/mcp/gemini") || path.startsWith("/g/")) return "mcp";
  return "other";
}

/**
 * Whether the caller looks like Google (its User-Agent names Google or Gemini, or its Origin is a Google host).
 *
 * @param h - The request headers.
 * @returns True when it looks like Google.
 */
export function looksGoogle(h: Headers): boolean {
  if (/google|gemini/i.test(h.get("user-agent") ?? "")) return true;
  const o = h.get("origin");
  return !!o && /^https:\/\/([\w-]+\.)*google(usercontent)?\.com$/.test(o);
}

/** The Authorization header's shape. */
function authShape(h: Headers): string {
  const a = h.get("authorization");
  if (a === null) return "none";
  if (!/^bearer /i.test(a)) return "other scheme";
  const t = a.slice(7).trim();
  return !t ? "bearer empty" : t.startsWith("kc_") ? "bearer kc_" : t.startsWith("kr_") ? "bearer kr_" : "bearer other";
}

/** A `resource` parameter's kind (relative to this hub). */
function resourceKind(v: string | null, origin: string): string {
  if (v === null) return "none";
  if (!v.startsWith(origin)) return "foreign";
  const rest = v.slice(origin.length);
  return rest === "/mcp" ? "mcp" : rest === "/mcp/gemini" ? "mcp-gemini" : rest.startsWith("/mcp/gemini/") ? "mcp-gemini-secret" : rest === "" || rest === "/" ? "origin" : "other";
}

/** A `scope` parameter's kind: the known scope names (public constants), anything else as `?`. */
function scopeKind(v: string | null): string {
  if (v === null) return "none";
  const known = new Set<string>([...GEMINI_SCOPES, "hub", "offline_access"]);
  const parts = v.split(/\s+/).filter(Boolean);
  return parts.length ? parts.slice(0, 6).map((p) => (known.has(p) ? p : "?")).join("+") : "empty";
}

/** A redirect URI's kind (no path or value). */
function redirectKind(v: string | null): string {
  if (v === null) return "none";
  return clientAudience({ redirectUris: [v] }) === "gemini" ? "gemini-relay" : "other";
}

/** An enum value kept as is when it is one of `allowed`, otherwise `other` (or `none`). */
const oneOf = (v: string | null, allowed: readonly string[]) => (v === null ? "none" : allowed.includes(v) ? v : "other");

/**
 * Which OAuth parameters an authorize, token or consent request carried, as kinds (never values).
 *
 * @param p - The parameters.
 * @param path - The request path.
 * @param origin - This hub's origin.
 * @returns The kinds as one line.
 */
export function paramShape(p: URLSearchParams, path: string, origin: string): string {
  const has = (k: string) => (p.has(k) ? "yes" : "no");
  const out: string[] = [];
  if (path === "/oauth/token") {
    out.push(`grant_type=${oneOf(p.get("grant_type"), ["authorization_code", "refresh_token", "client_credentials"])}`);
    out.push(`client_id=${has("client_id")}`, `code=${has("code")}`, `code_verifier=${has("code_verifier")}`, `refresh_token=${has("refresh_token")}`);
    out.push(`redirect_uri=${redirectKind(p.get("redirect_uri"))}`, `client_secret=${has("client_secret")}`);
  } else {
    out.push(`response_type=${oneOf(p.get("response_type"), ["code"])}`, `client_id=${has("client_id")}`, `redirect_uri=${redirectKind(p.get("redirect_uri"))}`);
    out.push(`code_challenge=${has("code_challenge")}`, `method=${oneOf(p.get("code_challenge_method"), ["S256", "plain"])}`, `state=${has("state")}`);
  }
  out.push(`resource=${resourceKind(p.get("resource"), origin)}`, `scope=${scopeKind(p.get("scope"))}`);
  return out.join(" ");
}

/** The JSON-RPC method(s), tool name and asked protocol version of an MCP body (names only). */
function rpcShape(text: string): { rpc?: string; tool?: string; asked?: string } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // Cut at the peek limit (or not JSON): the first method name, if one is there.
    const m = /"method"\s*:\s*"([\w/.-]{1,60})"/.exec(text);
    return m ? { rpc: `${m[1]} (cut)` } : { rpc: text.trim() ? "not-json" : "empty" };
  }
  const name = (v: unknown) => (typeof v === "string" && /^[\w/.$-]{1,60}$/.test(v) ? v : "?");
  const items = Array.isArray(body) ? body.slice(0, 5) : [body];
  const rpc = items.map((x) => (x && typeof x === "object" ? ("method" in x ? name((x as { method: unknown }).method) : "response") : "?")).join(",");
  const first = items[0] as { method?: unknown; params?: { name?: unknown; protocolVersion?: unknown } } | undefined;
  const tool = first?.method === "tools/call" ? name(first.params?.name) : undefined;
  const asked = first?.method === "initialize" && typeof first.params?.protocolVersion === "string" ? safeText(first.params.protocolVersion, 20) : undefined;
  return { rpc: Array.isArray(body) ? `[${rpc}]` : rpc, ...(tool ? { tool } : {}), ...(asked ? { asked } : {}) };
}

/** Reads at most `max` characters of a (cloned) body; the rest is dropped. */
async function peekText(req: Request, max: number): Promise<string> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const dec = new TextDecoder();
  let text = "";
  try {
    while (text.length < max) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text.slice(0, max);
}

/**
 * What the recorder learned from a request before it was answered. `bearer` and `clientId` stay in memory for the
 * audience lookup only and are never kept.
 */
export interface TraceProbe {
  entry: Omit<GeminiTraceEntry, "status" | "why">;
  bearer?: string;
  clientId?: string;
  /** For `/oauth/register`: the audience of the redirect URIs it asked for. */
  registerAudience?: Audience;
  google: boolean;
}

/**
 * Reads a request's shape (from a clone, so the route still reads the body).
 *
 * @param req - The request (not consumed).
 * @param consent - For the consent step: the already-read JSON body of `POST /api/oauth/decide`.
 * @returns The probe.
 */
export async function probeRequest(req: Request, consent?: Record<string, unknown>): Promise<TraceProbe> {
  const url = new URL(req.url);
  const path = url.pathname;
  const h = req.headers;
  const kind = pathKind(path);
  const auth = h.get("authorization") ?? "";
  const bearer = /^bearer /i.test(auth) ? auth.slice(7).trim() : undefined;
  let params: URLSearchParams | undefined;
  let rpc: ReturnType<typeof rpcShape> = {};
  let registerAudience: Audience | undefined;
  let allow: string | undefined;
  /** The registration's shape: how many redirect URIs and their audience. */
  let registered: string | undefined;
  if (consent) {
    const p = consent.params && typeof consent.params === "object" ? (consent.params as Record<string, unknown>) : {};
    params = new URLSearchParams(Object.entries(p).filter((e): e is [string, string] => typeof e[1] === "string"));
    allow = consent.allow === true ? "yes" : "no";
  } else if (path === "/oauth/authorize") {
    params = req.method === "POST" && (h.get("content-type") ?? "").includes("application/x-www-form-urlencoded") ? new URLSearchParams(await peekText(req.clone(), 16_384)) : url.searchParams;
  } else if (path === "/oauth/token" && req.method === "POST") {
    params = new URLSearchParams(await peekText(req.clone(), 4096));
  } else if (path === "/oauth/register" && req.method === "POST") {
    try {
      const b = JSON.parse(await peekText(req.clone(), 16_384)) as { redirect_uris?: unknown } | null;
      const uris = Array.isArray(b?.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === "string") : [];
      registerAudience = uris.length ? clientAudience({ redirectUris: uris }) : undefined;
      registered = `redirect_uris=${uris.length} audience=${registerAudience ?? "none"}`;
    } catch {
      registered = "body=not-json";
    }
  } else if ((path === "/mcp" || path.startsWith("/mcp/gemini")) && req.method === "POST") {
    rpc = rpcShape(await peekText(req.clone(), BODY_PEEK));
  }
  const b = base();
  const shape = params ? paramShape(params, path, url.origin) + (allow ? ` allow=${allow}` : "") : (registered ?? (rpc.asked ? `protocolVersion=${rpc.asked}` : undefined));
  return {
    ...b,
    entry: { ...b.entry, ...(rpc.rpc ? { rpc: rpc.rpc } : {}), ...(rpc.tool ? { tool: rpc.tool } : {}), ...(shape ? { params: shape } : {}) },
    ...(params?.get("client_id") ? { clientId: params.get("client_id")! } : {}),
    ...(registerAudience ? { registerAudience } : {}),
  };

  /** The headers' shapes and what every step has. */
  function base(): TraceProbe {
    const o = h.get("origin");
    let originHost: string | undefined;
    if (o !== null) {
      try {
        originHost = o === "null" ? "null" : safeText(new URL(o).host, 80);
      } catch {
        originHost = "invalid";
      }
    }
    const v = h.get("mcp-protocol-version");
    const entry: TraceProbe["entry"] = {
      at: 0,
      step: stepOf(path, params?.get("grant_type") ?? null),
      method: safeText(req.method, 10),
      path: kind,
      auth: authShape(h),
      ...(h.get("accept") !== null ? { accept: safeText(h.get("accept")!, 60) } : {}),
      ...(h.get("content-type") !== null ? { contentType: safeText(h.get("content-type")!, 60) } : {}),
      ...(v !== null ? { mcpVersion: /^[\w.-]{1,20}$/.test(v) ? v : "other" } : {}),
      ...(h.has("mcp-session-id") ? { session: true } : {}),
      ...(originHost ? { originHost } : {}),
      ...(h.get("user-agent") ? { ua: safeText(h.get("user-agent")!, 40) } : {}),
    };
    return { entry, ...(bearer !== undefined ? { bearer } : {}), google: looksGoogle(h) };
  }
}

/**
 * Reads an answer's shape (from a clone): our error code, a short reason, the `WWW-Authenticate` error and where a
 * redirect went (host or path and parameter names only).
 *
 * @param res - The answer (not consumed).
 * @returns The shape fields of the entry.
 */
export async function responseShape(res: Response): Promise<Pick<GeminiTraceEntry, "status" | "error" | "reason" | "wwwAuth" | "redirect">> {
  const out: Pick<GeminiTraceEntry, "status" | "error" | "reason" | "wwwAuth" | "redirect"> = { status: res.status };
  const www = res.headers.get("www-authenticate");
  if (www) out.wwwAuth = /error="([\w-]{1,40})"/.exec(www)?.[1] ?? "challenge";
  const where = (to: string) => {
    try {
      const u = new URL(to, "https://hub.invalid");
      const names = [...new Set(u.search.slice(1).split("&").filter(Boolean).map((kv) => safeText(decodeURIComponent(kv.split("=")[0] ?? ""), 20)))].slice(0, 8).join(",");
      return `${u.host === "hub.invalid" ? u.pathname : u.host}${names ? ` ?${names}` : ""}`;
    } catch {
      return "invalid";
    }
  };
  const loc = res.headers.get("location");
  if (loc) out.redirect = where(loc);
  if (!(res.headers.get("content-type") ?? "").includes("json")) return out;
  const b = (await res.clone().json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") return out;
  if (typeof b.redirect === "string") out.redirect = where(b.redirect);
  const err = b.error;
  if (typeof err === "string") {
    out.error = safeText(err, 40);
    const why = typeof b.error_description === "string" ? b.error_description : typeof b.message === "string" ? b.message : undefined;
    if (why) out.reason = safeText(why, 100);
  } else if (err && typeof err === "object") {
    const e = err as { code?: unknown; message?: unknown };
    out.error = `rpc ${typeof e.code === "number" ? e.code : "?"}`;
    if (typeof e.message === "string") out.reason = safeText(e.message, 100);
  } else if (b.result && typeof b.result === "object") {
    const r = b.result as { isError?: unknown; protocolVersion?: unknown };
    if (r.isError === true) out.error = "tool-error";
    if (typeof r.protocolVersion === "string") out.reason = `protocolVersion=${safeText(r.protocolVersion, 20)}`;
  }
  return out;
}

/**
 * Whether a request is Gemini's (see the file comment), and why.
 *
 * @param probe - The request's probe.
 * @param lookup - The hub's client and token audiences.
 * @returns Why it is kept, or undefined when it is not Gemini's.
 */
export async function geminiWhy(probe: TraceProbe, lookup: TraceLookup): Promise<TraceWhy | undefined> {
  const p = probe.entry.path;
  if (p.startsWith("/mcp/gemini") || p === "/.well-known/oauth-protected-resource" || p.startsWith("/.well-known/oauth-protected-resource/mcp/gemini")) return "gemini-path";
  if (probe.registerAudience === "gemini") return "gemini-client";
  // Every token request is kept when its client is Gemini's or unknown (Google may send the id by HTTP Basic).
  if (probe.entry.step === "token" || probe.entry.step === "refresh") {
    if (!probe.clientId || lookup.clientAudience(probe.clientId) !== "hub") return "gemini-client";
  }
  if (probe.clientId && probe.clientId.length <= 100 && lookup.clientAudience(probe.clientId) === "gemini") return "gemini-client";
  if (probe.bearer?.startsWith("kc_")) {
    const a = await lookup.tokenAudience(probe.bearer);
    if (a === "gemini") return "gemini-token";
    if (a === "hub") return undefined;
  }
  // Claude's consent and clients are never kept; an unknown caller only when it looks like Google.
  if (probe.entry.step === "consent") return undefined;
  if (probe.clientId && lookup.clientAudience(probe.clientId) === "hub") return undefined;
  return probe.google ? "google-caller" : undefined;
}

/** The ring of Gemini's last attempts, kept in one settings row of the hub's storage. */
export class GeminiTrace {
  private cache?: GeminiTraceEntry[];
  /** When the ring was last written to storage. */
  private wroteAt?: number;

  /**
   * @param store - The hub's storage.
   * @param now - The clock.
   */
  constructor(
    private readonly store: HubStore,
    private readonly now: () => number,
  ) {}

  /** @returns The kept attempts, oldest first. */
  list(): GeminiTraceEntry[] {
    if (!this.cache) {
      try {
        const v = JSON.parse(this.store.getSetting(TRACE_KEY) ?? "[]") as unknown;
        this.cache = Array.isArray(v) ? (v as GeminiTraceEntry[]).slice(-TRACE_MAX) : [];
      } catch {
        this.cache = [];
      }
    }
    return [...this.cache];
  }

  /**
   * Keeps one attempt (the oldest drops past {@link TRACE_MAX}).
   *
   * @param entry - The attempt without its time.
   */
  add(entry: Omit<GeminiTraceEntry, "at">): void {
    const t = this.now();
    const next = [...this.list(), { ...entry, at: t } as GeminiTraceEntry].slice(-TRACE_MAX);
    this.cache = next;
    if (this.wroteAt !== undefined && t - this.wroteAt < TRACE_WRITE_GAP_MS) return;
    this.wroteAt = t;
    this.store.setSetting(TRACE_KEY, JSON.stringify(next));
  }

  /** Forgets every attempt (the PC revoked the connector). */
  clear(): void {
    this.cache = [];
    this.wroteAt = undefined;
    this.store.setSetting(TRACE_KEY, undefined);
  }

  /**
   * Answers a request and keeps its shape when it is Gemini's. The recorder never changes the answer: a failure
   * while recording (storage refused, an odd body) is only logged.
   *
   * @param req - The request.
   * @param lookup - The hub's client and token audiences.
   * @param answer - Routes the request.
   * @param consent - For `POST /api/oauth/decide`: its already-read JSON body.
   * @returns The route's answer, unchanged.
   */
  async around(req: Request, lookup: TraceLookup, answer: () => Promise<Response>, consent?: Record<string, unknown>): Promise<Response> {
    let probe: TraceProbe | undefined;
    try {
      probe = await probeRequest(req, consent);
    } catch {
      probe = undefined;
    }
    const res = await answer();
    if (!probe) return res;
    try {
      const why = await geminiWhy(probe, lookup);
      if (why) this.add({ ...probe.entry, ...(await responseShape(res)), why });
    } catch (e) {
      console.warn(`hub: the Gemini trace skipped a request (${e instanceof Error ? safeText(e.message, 80) : "error"})`);
    }
    return res;
  }
}
