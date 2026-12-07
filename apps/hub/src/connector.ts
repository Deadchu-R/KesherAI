/**
 * HTTP routes of the Claude connector (oauth.ts + mcp.ts), as Claude's custom connectors call them:
 *
 * - Open: `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728), the Gemini connector's
 *   `GET /.well-known/oauth-protected-resource/mcp/gemini[/<secret>]`, `GET /.well-known/oauth-authorization-server`
 *   (RFC 8414), `POST /oauth/register` (RFC 7591, rate limited), `GET|POST /oauth/authorize` (sends the browser to the
 *   hub's approval page, `/connect`, with every parameter, `state` included, unchanged), `POST /oauth/token`
 *   (form-encoded, rate limited).
 * - Access token (`Authorization: Bearer kc_…`): `POST /mcp` (JSON-RPC; `401` + `WWW-Authenticate` starts sign-in).
 *   A Gemini connection's token works only on `POST /mcp/gemini` (and the secret address), never on `/mcp`.
 * - Plain text for Gemini's scheduled research agents (no tools there): `GET /g/<secret>/<agent>` (or
 *   `/mcp/gemini/<secret>/next/<agent>`), the agent's next research prompt ({@link agentPull}).
 * - Signed-in owner (session cookie + same Origin, checked by the Durable Object before these): `POST /api/oauth/check`
 *   `{params}`, `POST /api/oauth/decide` `{params, allow}`, `POST /api/connections/:id/revoke`.
 */
import { json, readJson, SECURITY_HEADERS } from "./http.js";
import type { Hub } from "./hub.js";
import { DESIGN_BATCH_MAX, handleResearchRpc, handleRpc, MCP_VERSIONS } from "./mcp.js";
import { designBatchHowTo } from "../../../packages/shared/src/design-agents.js";
import { RESEARCH_LIMITS } from "../../../packages/shared/src/research-submit.js";
import { DESIGN_LIMITS } from "../../../packages/shared/src/design-submit.js";
import { AGENT_LIMITS, batchCount, batchTextPrompt } from "../../../packages/shared/src/research-agents.js";
import { CONNECTOR, GEMINI_SCOPE, GEMINI_SCOPES, grantAudience, isOauthError, STATE_MAX, type AuthorizeParams } from "./oauth.js";
import { LIMITS } from "./rate-limit.js";
import { BATCH_LINK_ID, BATCH_REMOTE } from "../../../packages/shared/src/gemini-batch-remote.js";

/**
 * The connector's addresses on this hub (all on the hub's own origin).
 *
 * @param origin - The hub's origin.
 * @returns The MCP URL (the OAuth resource), its metadata document and the issuer.
 */
export function connectorUrls(origin: string): { resource: string; metadata: string; issuer: string } {
  return { resource: `${origin}/mcp`, metadata: `${origin}/.well-known/oauth-protected-resource/mcp`, issuer: origin };
}

/**
 * Whether a path is one of the connector's open or token-protected routes (the Worker forwards these to the object).
 *
 * @param path - The request's path.
 * @returns True for `/mcp`, `/oauth/*` and `/.well-known/oauth-*`.
 */
export function isConnectorPath(path: string): boolean {
  return path.startsWith(`${PULL_PATH}/`) || path.startsWith(`${BATCH_REMOTE.linkPath}/`) || path === "/mcp" || path === GEMINI_PATH || path.startsWith(`${GEMINI_PATH}/`) || path.startsWith("/oauth/") || path.startsWith("/.well-known/oauth-");
}

/**
 * The Gemini connector's address (docs/GEMINI_MCP.md): `/mcp/gemini/<secret>`, or `/mcp/gemini` with
 * `Authorization: Bearer <secret>`, or with a Gemini OAuth connection's token (scopes {@link GEMINI_SCOPES}). Either
 * way it only opens `kesher_submit_research`, `kesher_next_research` and `kesher_submit_design`.
 */
export const GEMINI_PATH = "/mcp/gemini";

/** The short form of a research agent's plain-text pull address: `/g/<secret>/<agent>`. */
export const PULL_PATH = "/g";

/**
 * A research agent's plain-text pull address (docs/GEMINI_MCP.md, "Research agents"): `/g/<secret>/<agent>` or
 * `/mcp/gemini/<secret>/next/<agent>`. Gemini's scheduled actions cannot call custom tools, so they open this link.
 *
 * @param path - The request's path.
 * @returns The secret and the agent letter (upper case), or undefined when the path is not one.
 */
export function agentPullPath(path: string): { secret: string; agent: string; design?: true } | undefined {
  const m = /^\/g\/([\w-]{20,100})\/([A-Ha-h])$/.exec(path) ?? /^\/mcp\/gemini\/([\w-]{20,100})\/next\/([A-Ha-h])$/.exec(path);
  if (m) return { secret: m[1]!, agent: m[2]!.toUpperCase() };
  // The design queue's address (design-agents.ts): `/g/<secret>/<agent>/design`.
  const d = /^\/g\/([\w-]{20,100})\/([A-Ha-h])\/design$/.exec(path);
  return d ? { secret: d[1]!, agent: d[2]!.toUpperCase(), design: true } : undefined;
}

/** A plain-text answer of the pull address: never cached, never indexed, the hub's security headers. */
function pullText(body: string, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow, noarchive", ...extra } });
}

/** What the pull address says when there is nothing to do (or it cannot answer now): the agent stops. */
const PULL_IDLE = 'idle: nothing waits in KesherAI\'s research queue. Reply only "idle".';
/** The same for the design address. */
const DESIGN_IDLE = 'idle: nothing waits in KesherAI\'s design queue. Reply only "idle".';

/**
 * `GET /gb/<link id>`: a batch copy the owner made for Gemini in link mode (gemini-batch-remote.ts), as plain text. The
 * hub keeps nothing: it asks the Gemini connector's PC for each part (the PC serves it for 24 hours, or until its tasks
 * are done, and only copies without private or security content). A wrong, expired or finished link is a plain 404
 * (nothing to learn); each caller IP has its own limit before the PC is asked; never cached or indexed.
 *
 * @param req - The request.
 * @param hub - The hub.
 * @param ipHash - The caller's salted IP hash.
 * @param id - The link id from the path.
 */
async function batchLink(req: Request, hub: Hub, ipHash: string, id: string): Promise<Response> {
  if (req.method !== "GET") return pullText("Only GET.", 405, { allow: "GET" });
  if (!BATCH_LINK_ID.test(id)) return pullText("Not found.", 404);
  if (!hub.limits.take(`batchLink:${ipHash}`, LIMITS.batchLink)) return pullText("Too many requests.", 429, { "retry-after": "30" });
  const out: string[] = [];
  for (let part = 1, parts = 1; part <= parts && part <= BATCH_REMOTE.maxParts; part++) {
    const r = await hub.geminiBatchAsk("batch-get", { link: id, part });
    // Expired, done, refused or never made: the same plain 404. An offline PC says so (the link may still be good).
    if ("error" in r) return /not online/.test(r.error) ? pullText("KesherAI's PC is offline now; try again later.", 503, { "retry-after": "60" }) : pullText("Not found.", 404);
    out.push(r.doc ?? "");
    parts = r.parts ?? 1;
  }
  return pullText(out.join(""));
}

/**
 * `GET /g/<secret>/<agent>`: the agent's next research prompt as plain text, exactly as `kesher_next_research` leases
 * it (the same lease, the same prompt again until it is done), with the id line first and how to write the report in
 * the chat. The secret is checked like the secret address (a wrong one is a plain 404); the same rate limits apply
 * (the address's, then 30 pulls an hour for all agents). `HEAD` answers without taking a lease. `?n=2…5` asks for a
 * batch: up to n prompts leased to the agent (its held ones first), each starting with its own id line, after a header
 * that says to write each as a separate full report (research-agents.ts `batchTextPrompt`).
 *
 * @param req - The request.
 * @param hub - The hub.
 * @param ipHash - The caller's salted IP hash.
 * @param pull - The secret and agent from the path.
 */
async function agentPull(req: Request, hub: Hub, ipHash: string, pull: { secret: string; agent: string; design?: true }): Promise<Response> {
  const idle = pull.design ? DESIGN_IDLE : PULL_IDLE;
  const most = pull.design ? DESIGN_BATCH_MAX : AGENT_LIMITS.batchMax;
  if (req.method !== "GET" && req.method !== "HEAD") return pullText("Only GET.", 405, { allow: "GET, HEAD" });
  const count = batchCount(new URL(req.url).searchParams.get("n") ?? undefined);
  if (!hub.limits.take(`mcp:${ipHash}`, LIMITS.mcp)) return pullText("Too many requests.", 429, { "retry-after": "30" });
  if (!(await hub.geminiVerify(pull.secret))) return pullText("Not found.", 404);
  if (req.method === "HEAD") return pullText("");
  if (hub.paused) return pullText(idle);
  if (!count || count > most) return pullText(`n must be a whole number from 1 to ${most}.\n\n${idle}`, 400);
  const r = pull.design ? await hub.nextDesignBatch(pull.agent, "text", count) : await hub.nextResearchBatch(pull.agent, "text", count);
  if ("error" in r) return pullText(`${r.error}\n\n${idle}`, /Too many/.test(r.error) ? 429 : 400);
  if ("idle" in r) return pullText(idle);
  if (pull.design) return pullText(r.items.length === 1 ? r.items[0]!.prompt : [designBatchHowTo(r.items.length, pull.agent, "text"), ...r.items.map((i) => i.prompt)].join("\n\n==========\n\n"));
  return pullText(batchTextPrompt(r.items, pull.agent));
}

/** Whether an MCP-Protocol-Version header is one we can answer: ours, or any newer dated one (we answer in ours). */
function versionOk(v: string): boolean {
  return (MCP_VERSIONS as readonly string[]).includes(v) || /^\d{4}-\d{2}-\d{2}$/.test(v);
}

/** The largest body on the Gemini address: a design (its HTML) or a research batch (up to 5 reports), whichever limit is higher. */
const GEMINI_BODY = Math.max(RESEARCH_LIMITS.batchBodyChars, DESIGN_LIMITS.bodyChars);

/**
 * Reads a JSON body of up to {@link GEMINI_BODY} (a research report or a design is bigger than other requests).
 *
 * @param req - The request.
 * @returns The object, or undefined when it is too big or not a JSON object.
 */
async function readBigJson(req: Request): Promise<Record<string, unknown> | undefined> {
  if (Number(req.headers.get("content-length") ?? 0) > GEMINI_BODY) return undefined;
  const text = await req.text();
  if (text.length > GEMINI_BODY) return undefined;
  try {
    const x = JSON.parse(text || "{}") as unknown;
    return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The authorization request's parameters the approval page passes on (nothing else is read). */
const PARAM_KEYS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"] as const;

/**
 * Only the known parameters, as strings. A too long value is kept (cut to just over its limit) so oauth.ts refuses it
 * in words; dropping it would send `state` back missing, the bug Gemini hit on 30.11.
 */
function authorizeParams(x: unknown): AuthorizeParams {
  const src = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const out: Record<string, string> = {};
  for (const k of PARAM_KEYS) if (typeof src[k] === "string") out[k] = (src[k] as string).slice(0, (k === "state" ? STATE_MAX : 1000) + 1);
  return out;
}

/** The Gemini connector's resource for a metadata path suffix (`/mcp/gemini` or `/mcp/gemini/<secret>`), or undefined. */
function geminiMetadataResource(origin: string, suffix: string): string | undefined {
  if (suffix === GEMINI_PATH) return `${origin}${GEMINI_PATH}`;
  return suffix.startsWith(`${GEMINI_PATH}/`) && /^[\w-]{1,100}$/.test(suffix.slice(GEMINI_PATH.length + 1)) ? `${origin}${suffix}` : undefined;
}

/** The `401` that tells Gemini where to sign in for the research inbox only (RFC 9728 §5.1). */
function geminiUnauthorized(origin: string, error?: string): Response {
  const value = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${GEMINI_PATH}", scope="${GEMINI_SCOPE}"${error ? `, error="${error}"` : ""}`;
  return json({ error: error ?? "unauthorized", error_description: "Use the Gemini connector address from KesherAI, or connect Gemini first." }, 401, { "www-authenticate": value });
}

/** The `401` that tells Claude where to sign in (RFC 9728 §5.1). */
function unauthorized(origin: string, error?: string): Response {
  const meta = connectorUrls(origin).metadata;
  const value = `Bearer resource_metadata="${meta}", scope="${CONNECTOR.scope}"${error ? `, error="${error}"` : ""}`;
  return json({ error: error ?? "unauthorized", error_description: "Connect the hub in Claude first." }, 401, { "www-authenticate": value });
}

/**
 * The open and token-protected connector routes. Undefined when the path is not one of them.
 *
 * @param req - The request.
 * @param hub - The hub.
 * @param ipHash - The caller's salted IP hash (for rate limits).
 * @returns The answer, or undefined.
 */
export async function connectorRoute(req: Request, hub: Hub, ipHash: string): Promise<Response | undefined> {
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = url.origin;
  const urls = connectorUrls(origin);

  // The root metadata (RFC 9728 fallback) is the Gemini connector's: Claude follows its 401's path-form `/mcp`
  // metadata, while Gemini's app reads the root and must learn the research-only resource there.
  if (req.method === "GET" && path === "/.well-known/oauth-protected-resource") {
    return json({ resource: `${origin}${GEMINI_PATH}`, authorization_servers: [urls.issuer], scopes_supported: [...GEMINI_SCOPES], bearer_methods_supported: ["header"], resource_name: "KesherAI research inbox (Gemini)" });
  }
  if (req.method === "GET" && path === "/.well-known/oauth-protected-resource/mcp") {
    return json({ resource: urls.resource, authorization_servers: [urls.issuer], scopes_supported: [CONNECTOR.scope], bearer_methods_supported: ["header"], resource_name: "Kesher Cloud hub" });
  }
  // The Gemini connector's own metadata (RFC 9728 path form; Gemini asks for it even on the secret address): the
  // same authorization server, only the research scopes.
  const geminiMeta = req.method === "GET" && path.startsWith("/.well-known/oauth-protected-resource/") ? geminiMetadataResource(origin, path.slice("/.well-known/oauth-protected-resource".length)) : undefined;
  if (geminiMeta) {
    return json({ resource: geminiMeta, authorization_servers: [urls.issuer], scopes_supported: [...GEMINI_SCOPES], bearer_methods_supported: ["header"], resource_name: "KesherAI research inbox (Gemini)" });
  }
  if (req.method === "GET" && path === "/.well-known/oauth-authorization-server") {
    return json({
      issuer: urls.issuer,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      scopes_supported: [CONNECTOR.scope, ...GEMINI_SCOPES, "offline_access"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  }
  if (path === "/oauth/register") {
    if (req.method !== "POST") return json({ error: "Not found." }, 404);
    if (!hub.limits.take(`oauthRegister:${ipHash}`, LIMITS.pairStart)) return json({ error: "temporarily_unavailable", error_description: "Too many tries." }, 429);
    const r = hub.connector.register(await readJson(req));
    return isOauthError(r) ? json({ error: r.error, error_description: r.error_description }, r.status) : json(r, 201);
  }
  if (path === "/oauth/authorize" && (req.method === "GET" || req.method === "POST")) {
    // The approval happens on the hub page, where the owner is signed in; the page sends the same query back.
    // `/connect` is public/connect.html (static assets' default html_handling serves it without the extension).
    // A form POST (RFC 6749 §3.1 allows it) goes on as the same query, so `state` and PKCE are never lost.
    let search = url.search;
    let params = url.searchParams;
    if (req.method === "POST") {
      if (!(req.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) return json({ error: "invalid_request", error_description: "Send the form as application/x-www-form-urlencoded." }, 400);
      const text = await req.text();
      if (text.length > 16_384) return json({ error: "invalid_request", error_description: "Too big." }, 400);
      const q = new URLSearchParams(text);
      search = q.size ? `?${q.toString()}` : "";
      params = q;
    }
    // Which of resource/scope a client sends (kinds only, no values): shows what Gemini's app asks for.
    console.log(`hub: oauth authorize ${hub.connector.shape({ client_id: params.get("client_id") ?? undefined, resource: params.get("resource") ?? undefined, scope: params.get("scope") ?? undefined, state: params.get("state") ?? undefined }, urls.resource)}`);
    return new Response(null, { status: req.method === "POST" ? 303 : 302, headers: { location: `/connect${search}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }
  if (path === "/oauth/token") {
    if (req.method !== "POST") return json({ error: "Not found." }, 404);
    if (!hub.limits.take(`oauthToken:${ipHash}`, LIMITS.pairPoll)) return json({ error: "temporarily_unavailable", error_description: "Too many tries." }, 429);
    const ctype = req.headers.get("content-type") ?? "";
    const text = await req.text();
    if (text.length > 4096) return json({ error: "invalid_request", error_description: "Too big." }, 400);
    let form: URLSearchParams;
    if (ctype.includes("application/x-www-form-urlencoded")) form = new URLSearchParams(text);
    else if (ctype.includes("application/json")) {
      // Some OAuth libraries send the token request as JSON: accept its string fields.
      try {
        const o = JSON.parse(text) as Record<string, unknown>;
        form = new URLSearchParams(Object.entries(o).filter(([, v]) => typeof v === "string") as Array<[string, string]>);
      } catch {
        return json({ error: "invalid_request", error_description: "A form or JSON body is needed." }, 400);
      }
    } else return json({ error: "invalid_request", error_description: "Send the form as application/x-www-form-urlencoded." }, 400);
    // Google's OAuth client sends the client id with HTTP Basic (client_secret_basic, empty secret) even for a public
    // client: take the id from there when the form has none. Our clients are public (PKCE), so the secret is unused.
    const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (basic && !form.get("client_id")) {
      try {
        const id = decodeURIComponent(atob(basic).split(":")[0] ?? "");
        if (id) form.set("client_id", id);
      } catch {
        /* a bad header changes nothing */
      }
    }
    const r = await hub.connector.token(form, urls.resource);
    return isOauthError(r) ? json({ error: r.error, error_description: r.error_description }, r.status) : json(r, 200, { pragma: "no-cache" });
  }
  const pull = agentPullPath(path);
  if (pull) return agentPull(req, hub, ipHash, pull);
  if (path.startsWith(`${PULL_PATH}/`)) return pullText("Not found.", 404);
  if (path.startsWith(`${BATCH_REMOTE.linkPath}/`)) return batchLink(req, hub, ipHash, path.slice(BATCH_REMOTE.linkPath.length + 1));
  if (path === GEMINI_PATH || path.startsWith(`${GEMINI_PATH}/`)) {
    // Gemini's servers may send their own Origin (e.g. gemini.google.com): only a browser page elsewhere with no
    // credential is refused (DNS-rebinding guard); a bearer or the secret address is the credential here.
    const from = req.headers.get("origin");
    if (from && from !== origin && !/^https:\/\/([\w-]+\.)*google(usercontent)?\.com$/.test(from) && !req.headers.get("authorization") && !(path.length > GEMINI_PATH.length + 1)) return json({ error: "Not allowed." }, 403);
    if (!hub.limits.take(`mcp:${ipHash}`, LIMITS.mcp)) return json({ error: "Too many requests." }, 429, { "retry-after": "30" });
    const auth = req.headers.get("authorization") ?? "";
    const inPath = path.length > GEMINI_PATH.length + 1 ? path.slice(GEMINI_PATH.length + 1) : "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    // What the session id is derived from: the OAuth grant (stable across token refreshes), else the credential.
    let sessionKey = inPath || bearer;
    // What the caller may do: everything here (the secret), or what its OAuth connection's scopes allow.
    let scopes: ReadonlySet<string>;
    if (inPath) {
      // The secret address: a wrong or revoked secret is a plain 404 (nothing to learn), even with a token.
      if (!(await hub.geminiVerify(inPath))) return json({ error: "Not found." }, 404);
      scopes = new Set(GEMINI_SCOPES);
    } else if (bearer.startsWith("kc_")) {
      // A Gemini OAuth connection's token; a full-connector token (or any other) is refused here.
      const grant = await hub.connector.verify(bearer, "gemini");
      if (!grant || grantAudience(grant) !== "gemini") return geminiUnauthorized(origin, "invalid_token");
      if (!hub.geminiOn()) return json({ error: "The Gemini connector is off. Turn it on in KesherAI › Settings › Kesher Cloud." }, 404);
      scopes = new Set((grant.scope ?? "").split(" ").filter(Boolean));
      sessionKey = grant.id;
    } else if (bearer && (await hub.geminiVerify(bearer))) {
      scopes = new Set(GEMINI_SCOPES);
    } else {
      return geminiUnauthorized(origin, bearer ? "invalid_token" : undefined);
    }
    if (req.method !== "POST") return json({ error: "Only POST (this server sends no event stream)." }, 405, { allow: "POST" });
    const version = req.headers.get("mcp-protocol-version");
    if (version && !versionOk(version)) return json({ error: "Unsupported MCP-Protocol-Version." }, 400);
    const body = await readBigJson(req);
    if (!body) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `A JSON object (at most ${GEMINI_BODY / 1024} KB) is needed.` } }, 400);
    const answer = await handleResearchRpc(hub, body, scopes);
    return answer ? json(answer, 200, await geminiSession(body, sessionKey)) : new Response(null, { status: 202 });
  }
  if (path === "/mcp") {
    // DNS-rebinding guard (MCP transport spec): a browser page elsewhere never gets an answer. Gemini's servers
    // (a Google origin) carry a bearer and are allowed.
    const from = req.headers.get("origin");
    if (from && from !== origin && !(/^https:\/\/([\w-]+\.)*google(usercontent)?\.com$/.test(from) && req.headers.get("authorization"))) return json({ error: "Not allowed." }, 403);
    if (!hub.limits.take(`mcp:${ipHash}`, LIMITS.mcp)) return json({ error: "Too many requests." }, 429, { "retry-after": "30" });
    const auth = req.headers.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return unauthorized(origin);
    // A full-connector token gets the full tools. Gemini's app calls the address it asked a token for (/mcp, 30.11):
    // its Gemini-bound token here gets ONLY the research inbox's tools and scopes, exactly as on /mcp/gemini.
    const token = auth.slice(7).trim();
    const grant = await hub.connector.verify(token, "hub");
    if (!grant) {
      const gem = token.startsWith("kc_") ? await hub.connector.verify(token, "gemini") : undefined;
      if (!gem || grantAudience(gem) !== "gemini") return unauthorized(origin, "invalid_token");
      if (!hub.geminiOn()) return json({ error: "The Gemini connector is off. Turn it on in KesherAI › Settings › Kesher Cloud." }, 404);
      if (req.method !== "POST") return json({ error: "Only POST (this server sends no event stream)." }, 405, { allow: "POST" });
      const v = req.headers.get("mcp-protocol-version");
      if (v && !versionOk(v)) return json({ error: "Unsupported MCP-Protocol-Version." }, 400);
      const b = await readBigJson(req);
      if (!b) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `A JSON object (at most ${GEMINI_BODY / 1024} KB) is needed.` } }, 400);
      const a = await handleResearchRpc(hub, b, new Set((gem.scope ?? "").split(" ").filter(Boolean)));
      return a ? json(a, 200, await geminiSession(b, gem.id)) : new Response(null, { status: 202 });
    }
    if (req.method !== "POST") return json({ error: "Only POST (this server sends no event stream)." }, 405, { allow: "POST" });
    const version = req.headers.get("mcp-protocol-version");
    if (version && !versionOk(version)) return json({ error: "Unsupported MCP-Protocol-Version." }, 400);
    const body = await readJson(req);
    if (!body) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "A JSON object (at most 20 KB) is needed." } }, 400);
    const answer = await handleRpc(hub, body, origin, grant.id);
    return answer ? json(answer) : new Response(null, { status: 202 });
  }
  return undefined;
}

/**
 * The signed-in owner's connector routes (the Durable Object checks the session and Origin before calling this).
 *
 * @param path - The request's path.
 * @param body - Its JSON body.
 * @param hub - The hub.
 * @param origin - The hub's origin.
 * @returns The answer, or undefined when the path is not one of them.
 */
export async function connectorOwnerRoute(path: string, body: Record<string, unknown>, hub: Hub, origin: string): Promise<Response | undefined> {
  const { resource } = connectorUrls(origin);
  if (path === "/api/oauth/check") {
    const c = hub.connector.check(authorizeParams(body.params), resource);
    if (!("client" in c)) return json({ error: c.error, ...(c.redirect ? { redirect: c.redirect } : {}) }, 400);
    const to = new URL(c.redirectUri);
    return json({ clientName: c.client.name, redirectHost: to.host, loopback: to.protocol === "http:", audience: c.audience });
  }
  if (path === "/api/oauth/decide") {
    const r = await hub.connector.decide(authorizeParams(body.params), resource, body.allow === true);
    return "redirect" in r ? json(r) : json({ error: r.error }, 400);
  }
  const revoke = /^\/api\/connections\/([\w-]{1,64})\/revoke$/.exec(path);
  if (revoke) return hub.connector.revoke(revoke[1]!) ? json({ ok: true }) : json({ error: "No such connection." }, 404);
  return undefined;
}

/**
 * A stable `Mcp-Session-Id` for a Gemini connection's `initialize` answer (Roee 30.11: Gemini opened a new session for
 * every message and asked again for tools he had set to "Always allow"). Derived from the credential, so every reconnect
 * of the same connection gets the same id; it carries no secret (a hash) and the server stays stateless.
 *
 * @param body - The JSON-RPC message.
 * @param key - The grant id or bearer of this connection.
 * @returns The header for an initialize answer, else nothing.
 */
async function geminiSession(body: unknown, key: string): Promise<Record<string, string> | undefined> {
  if (!body || typeof body !== "object" || (body as { method?: unknown }).method !== "initialize") return undefined;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`kesher-gemini-session:${key}`)));
  return { "mcp-session-id": `g-${Array.from(d.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("")}` };
}
