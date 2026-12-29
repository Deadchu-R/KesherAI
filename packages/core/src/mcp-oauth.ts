/**
 * Signing in to online MCP servers ("connectors"), the way Claude does it: the MCP authorization spec
 * (OAuth 2.1 for a public desktop client). Used by mcp.ts; no state of its own except one sign-in's loopback listener.
 *
 * The steps:
 * 1. The server answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"` (and maybe `scope="…"`).
 * 2. Protected resource metadata (RFC 9728): from that header, else `/.well-known/oauth-protected-resource[/path]`.
 *    It names the authorization server. Its `resource` must belong to the server's own address.
 * 3. Authorization server metadata (RFC 8414, OpenID Connect discovery as the fallback). Its `issuer` must be exactly
 *    the one asked about, and every endpoint must be https (http only on this computer).
 * 4. The client id when the user gave none: KesherAI's Client ID Metadata Document address (CIMD, served by the hub)
 *    when the server says it supports it (`client_id_metadata_document_supported`), else dynamic client registration
 *    (RFC 7591): a public client, no secret.
 * 5. Authorization code + PKCE S256, with `state` and the `resource` parameter (RFC 8707), in the system browser.
 * 6. The browser comes back to a one-shot listener on 127.0.0.1 at a random port: it checks the `state` (and `iss`,
 *    RFC 9207, when the server sends it), answers once and closes.
 * 7. Token exchange, then refresh before expiry and on a 401; a new refresh token replaces the old one (rotation).
 *
 * Security: tokens and client secrets are returned to the caller only (mcp.ts keeps them sealed on this computer); no
 * function here logs anything, and errors carry only the service's `error` / `error_description`, never a token.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { clientMetadataUrl } from "@kesher/shared";
import { reachRule, type Lookup } from "./auth-address.js";
import { HUB_PUBLIC_ORIGIN } from "./design-hub.js";

/** The MCP protocol version sent on discovery requests. */
const MCP_VERSION = "2025-06-18";
/** How long one discovery or token request may take. */
const REQUEST_MS = 15_000;
/** How long KesherAI waits for the browser to come back. */
export const SIGN_IN_WAIT_MS = 10 * 60_000;
/** KesherAI's client id for servers that accept a Client ID Metadata Document: the hub's public address of it. */
export const KESHER_CLIENT_ID_URL = clientMetadataUrl(HUB_PUBLIC_ORIGIN);

/** What the server's 401 said. */
export interface AuthChallenge {
  /** `resource_metadata`: where its protected resource metadata is. */
  resourceMetadata?: string;
  /** `scope`: the scopes this request needs. */
  scope?: string;
  /** `error`: e.g. `insufficient_scope` on a 403 (the token is good but needs more access: sign in again for it). */
  error?: string;
}

/** Everything discovery learned about where and how to sign in. */
export interface AuthDiscovery {
  /** The authorization server's issuer (checked against its metadata). */
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  /** The `resource` value to send (RFC 8707): the metadata's `resource`, else the server's address. */
  resource: string;
  /** The scopes to ask for, when the server named any. */
  scope?: string;
  /** Whether the server sends `iss` back with the code (RFC 9207), so it must be checked. */
  issInResponse: boolean;
  /** Whether the server accepts an https address as the client id (CIMD), so no registration is needed. */
  clientIdMetadata: boolean;
  /** `token_endpoint_auth_methods_supported`: how a client with a secret may prove itself at the token endpoint. */
  tokenAuthMethods?: string[];
}

/** A registered (or user-given) OAuth client. */
export interface OAuthClient {
  clientId: string;
  clientSecret?: string;
  /** How the secret goes to the token endpoint: `post` (in the form body, the default) or `basic` (an Authorization header). */
  authMethod?: ClientAuthMethod;
}

/** How a client with a secret proves itself at the token and revocation endpoints (RFC 6749 §2.3.1). */
export type ClientAuthMethod = "post" | "basic";

/**
 * Picks how a client with a secret authenticates: the form body when the server allows it (what most accept, and what
 * KesherAI always did), the Authorization header when that is the only one it lists, else the body.
 *
 * @param supported - `token_endpoint_auth_methods_supported` from the server's metadata, when it sent one.
 */
export function pickAuthMethod(supported?: readonly string[]): ClientAuthMethod {
  if (supported?.includes("client_secret_post")) return "post";
  return supported?.includes("client_secret_basic") ? "basic" : "post";
}

/**
 * The request pieces that carry the client's identity: for `basic` an `Authorization` header (id and secret
 * form-encoded first, RFC 6749 §2.3.1) and nothing in the body; otherwise the id (and secret) in the body.
 *
 * @param client - The client.
 * @returns The extra header and body fields.
 */
export function clientAuth(client: OAuthClient): { headers: Record<string, string>; fields: Record<string, string> } {
  if (client.clientSecret && client.authMethod === "basic") {
    const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
    return { headers: { authorization: `Basic ${Buffer.from(`${enc(client.clientId)}:${enc(client.clientSecret)}`).toString("base64")}` }, fields: {} };
  }
  return { headers: {}, fields: { client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) } };
}

/** The tokens from a token endpoint. */
export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** When the access token ends (ms since 1970), when the service said. */
  expiresAt?: number;
  scope?: string;
  /** A display name for the account (from an OpenID `id_token`), when there is one. */
  account?: string;
}

/** A failed token request: `invalid` means the refresh token is no longer good (sign in again). */
export class TokenError extends Error {
  /**
   * @param message - What to show (never a token).
   * @param invalid - The service refused the grant itself (`invalid_grant`, `invalid_client` or 401).
   */
  constructor(message: string, readonly invalid: boolean) {
    super(message);
  }
}

/**
 * Whether an address may carry sign-in traffic: https, or http only to this computer (a local test or dev server).
 *
 * @param url - The address.
 */
export function isSafeAuthUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Reads the `Bearer` challenge of a 401 (RFC 6750 §3, RFC 9728 §5.1).
 *
 * @param header - The `WWW-Authenticate` header.
 * @returns Its `resource_metadata`, `scope` and `error`, when present.
 */
export function parseChallenge(header: string | null | undefined): AuthChallenge {
  const out: AuthChallenge = {};
  if (!header) return out;
  for (const m of header.matchAll(/(resource_metadata|scope|error)\s*=\s*(?:"([^"]*)"|([^\s,]+))/g)) {
    const v = m[2] ?? m[3] ?? "";
    if (m[1] === "resource_metadata" && v) out.resourceMetadata = v;
    if (m[1] === "scope" && v) out.scope = v;
    if (m[1] === "error" && v) out.error = v.slice(0, 60);
  }
  return out;
}

/**
 * Joins scope lists (space-separated, RFC 6749 §3.3) without repeats, in the order first seen. Used for a step-up
 * sign-in: the new sign-in asks for what the old one had plus what the server now wants.
 *
 * @param lists - Scope strings; empty or undefined ones are skipped.
 * @returns The joined list, or undefined when there is none.
 */
export function mergeScopes(...lists: Array<string | undefined>): string | undefined {
  const all = new Set(lists.flatMap((l) => (l ?? "").split(/\s+/).filter(Boolean)));
  return all.size ? [...all].join(" ") : undefined;
}

/**
 * Compares the `state` that came back with the one sent, in constant time (no timing hint about how much matched).
 *
 * @param got - From the browser's answer.
 * @param sent - The one KesherAI made.
 */
export function stateMatches(got: string | null, sent: string): boolean {
  if (got === null) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(sent);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A PKCE pair (RFC 7636): a 43-character verifier and its S256 challenge.
 *
 * @returns The verifier (kept) and the challenge (sent).
 */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

/**
 * The S256 challenge of a verifier: base64url(SHA-256(verifier)).
 *
 * @param verifier - The PKCE verifier.
 */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Whether sign-in traffic for one server may go to an address: {@link isSafeAuthUrl} and the server's reach rule. */
type Allowed = (url: string) => Promise<boolean>;

function allowedFor(serverUrl: string | undefined, lookup?: Lookup): Allowed {
  const reach = serverUrl === undefined ? undefined : reachRule(serverUrl, lookup);
  return async (url) => isSafeAuthUrl(url) && (!reach || (await reach(url)));
}

/** Fetches JSON metadata; undefined when it is missing, not JSON, not an object or not allowed. */
async function getJson(url: string, allowed: Allowed, fetcher: typeof fetch = fetch): Promise<Record<string, unknown> | undefined> {
  let at = url;
  let r: Response | undefined;
  // Redirects are followed here, so that each step is checked before anything is sent to it.
  for (let hop = 0; hop <= 5; hop++) {
    if (!(await allowed(at))) return undefined;
    r = await fetcher(at, { headers: { accept: "application/json", "mcp-protocol-version": MCP_VERSION }, redirect: "manual", signal: AbortSignal.timeout(REQUEST_MS) }).catch(() => undefined);
    const to = r && r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (!to || !URL.canParse(to, at)) break;
    at = new URL(to, at).href;
  }
  if (!r?.ok) return undefined;
  const text = await r.text().catch(() => "");
  if (text.length > 256 * 1024) return undefined;
  try {
    const j = JSON.parse(text) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");

/**
 * Whether a protected resource's `resource` value belongs to the server's address: the same origin, and the server's
 * path inside it (so a metadata document cannot point the sign-in at another service).
 *
 * @param resource - The metadata's `resource`.
 * @param serverUrl - The MCP server's address.
 */
export function resourceMatches(resource: string, serverUrl: string): boolean {
  try {
    const r = new URL(resource);
    const s = new URL(serverUrl);
    if (r.origin !== s.origin) return false;
    const rp = trimSlash(r.pathname);
    const sp = trimSlash(s.pathname);
    return !rp || sp === rp || sp.startsWith(`${rp}/`);
  } catch {
    return false;
  }
}

/**
 * The addresses to try for an issuer's metadata, in the MCP spec's order (RFC 8414 §3.1, then OpenID Connect).
 *
 * @param issuer - The issuer.
 */
export function asMetadataUrls(issuer: string): string[] {
  const u = new URL(issuer);
  const path = trimSlash(u.pathname);
  return path
    ? [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`]
    : [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`];
}

/**
 * Finds where and how to sign in to an MCP server (steps 2 and 3).
 *
 * @param serverUrl - The MCP server's address.
 * @param challenge - What its 401 said.
 * @param net - For tests: how names become addresses.
 * @returns The checked endpoints.
 * @throws When the service does not say how to sign in, or its answers fail a check.
 */
export async function discoverAuth(serverUrl: string, challenge: AuthChallenge = {}, net: { lookup?: Lookup } = {}): Promise<AuthDiscovery> {
  if (!isSafeAuthUrl(serverUrl)) throw new Error("Sign-in needs a secure (https) address.");
  const allowed = allowedFor(serverUrl, net.lookup);
  const url = new URL(serverUrl);
  const path = trimSlash(url.pathname);
  // RFC 9728: the header's address first, then the well-known addresses (with the path, then the root).
  const prmUrls = [challenge.resourceMetadata, path ? `${url.origin}/.well-known/oauth-protected-resource${path}` : undefined, `${url.origin}/.well-known/oauth-protected-resource`].filter((x): x is string => !!x);
  let prm: Record<string, unknown> | undefined;
  for (const u of prmUrls) if ((prm = await getJson(u, allowed))) break;
  let resource = serverUrl;
  let as: Record<string, unknown> | undefined;
  let issuer = url.origin; // an older server without resource metadata: its own origin signs in (MCP 2025-03-26)
  if (prm) {
    if (typeof prm.resource === "string" && prm.resource) {
      if (!resourceMatches(prm.resource, serverUrl)) throw new Error("This service's sign-in details are for a different address, so KesherAI did not use them.");
      resource = prm.resource;
    }
    const servers = Array.isArray(prm.authorization_servers) ? prm.authorization_servers.filter((x): x is string => typeof x === "string") : [];
    if (servers[0]) issuer = servers[0];
    // Several sign-in servers may be listed (RFC 9728 §3): the first secure one that answers with its details is used.
    for (const cand of servers.slice(0, 5)) {
      if (!(await allowed(cand))) continue;
      for (const u of asMetadataUrls(cand)) if ((as = await getJson(u, allowed))) break;
      if (as) {
        issuer = cand;
        break;
      }
    }
  }
  if (!(await allowed(issuer))) throw new Error("This service's sign-in server is not secure (https, outside your network), so KesherAI did not use it.");
  if (!as) for (const u of asMetadataUrls(issuer)) if ((as = await getJson(u, allowed))) break;
  if (!as || typeof as.authorization_endpoint !== "string" || typeof as.token_endpoint !== "string") {
    throw new Error("This service does not say how to sign in. If it gives you a token, add it as a header (Authorization: Bearer …) instead.");
  }
  // RFC 8414 §3.3: the issuer in the document must be the one asked about (blocks a swapped document).
  if (typeof as.issuer === "string" && trimSlash(as.issuer) !== trimSlash(issuer)) throw new Error("The sign-in server's details name a different issuer, so KesherAI stopped.");
  const ends = [as.authorization_endpoint, as.token_endpoint, ...(typeof as.registration_endpoint === "string" ? [as.registration_endpoint] : [])];
  if (!(await Promise.all(ends.map((e) => allowed(e as string)))).every(Boolean)) throw new Error("The sign-in server's addresses are not secure (https), so KesherAI stopped.");
  const methods = as.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) throw new Error("This service does not support secure sign-in (PKCE S256), so KesherAI stopped.");
  const scopes = Array.isArray(prm?.scopes_supported) ? (prm!.scopes_supported as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const scope = challenge.scope || (scopes.length ? scopes.join(" ") : undefined);
  return {
    issuer: typeof as.issuer === "string" ? as.issuer : issuer,
    authorizationEndpoint: as.authorization_endpoint,
    tokenEndpoint: as.token_endpoint,
    ...(typeof as.registration_endpoint === "string" ? { registrationEndpoint: as.registration_endpoint } : {}),
    resource,
    ...(scope ? { scope } : {}),
    issInResponse: as.authorization_response_iss_parameter_supported === true,
    clientIdMetadata: as.client_id_metadata_document_supported === true,
    ...(Array.isArray(as.token_endpoint_auth_methods_supported) ? { tokenAuthMethods: as.token_endpoint_auth_methods_supported.filter((x): x is string => typeof x === "string") } : {}),
  };
}

/** The service's own words from an error answer (only `error` and `error_description`, never the whole body). */
async function serviceError(res: Response): Promise<{ code?: string; text: string }> {
  const raw = await res.text().catch(() => "");
  try {
    const j = JSON.parse(raw) as { error?: unknown; error_description?: unknown };
    const code = typeof j.error === "string" ? j.error.slice(0, 60) : undefined;
    const desc = typeof j.error_description === "string" ? j.error_description.slice(0, 200) : "";
    return { ...(code ? { code } : {}), text: [code, desc].filter(Boolean).join(": ") || String(res.status) };
  } catch {
    return { text: String(res.status) };
  }
}

/**
 * KesherAI's client when the server accepts a Client ID Metadata Document: its https address is the client id, no
 * registration and nothing to keep. A public client (no secret), like a registered one.
 *
 * @param d - What discovery found.
 * @returns The client, or undefined when the server does not support CIMD (then register, or use the user's id).
 */
export function metadataDocumentClient(d: Pick<AuthDiscovery, "clientIdMetadata">): OAuthClient | undefined {
  return d.clientIdMetadata ? { clientId: KESHER_CLIENT_ID_URL } : undefined;
}

/**
 * Registers KesherAI with the sign-in server (RFC 7591): a public client for this one loopback address.
 *
 * @param d - Discovery.
 * @param redirectUri - The loopback address the browser comes back to.
 * @returns The new client.
 */
export async function registerClient(d: AuthDiscovery, redirectUri: string): Promise<OAuthClient> {
  if (!d.registrationEndpoint) throw new Error("This service needs an app registration. Add its OAuth client ID in the connector's advanced settings, or add a token as a header (Authorization: Bearer …).");
  if (!(await allowedFor(d.resource)(d.registrationEndpoint))) throw new Error("The sign-in server's registration address is not secure (https, outside your network).");
  const r = await fetch(d.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_name: "KesherAI", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", application_type: "native", ...(d.scope ? { scope: d.scope } : {}) }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (!r.ok) throw new Error(`The service refused to register KesherAI (${(await serviceError(r)).text}).`);
  const j = (await r.json()) as { client_id?: unknown; client_secret?: unknown; token_endpoint_auth_method?: unknown };
  if (typeof j.client_id !== "string" || !j.client_id) throw new Error("The service did not give KesherAI a client id.");
  if (typeof j.client_secret !== "string" || !j.client_secret) return { clientId: j.client_id };
  // The registration answer says which method the service set for this client; else what its metadata lists.
  const authMethod: ClientAuthMethod = j.token_endpoint_auth_method === "client_secret_basic" ? "basic" : j.token_endpoint_auth_method === "client_secret_post" ? "post" : pickAuthMethod(d.tokenAuthMethods);
  return { clientId: j.client_id, clientSecret: j.client_secret, authMethod };
}

/**
 * The consent page's address (step 5).
 *
 * @param d - Discovery.
 * @param client - The client.
 * @param p - The loopback address, the `state` and the PKCE challenge.
 */
export function authorizeUrl(d: AuthDiscovery, client: OAuthClient, p: { redirectUri: string; state: string; challenge: string }): string {
  const u = new URL(d.authorizationEndpoint);
  const q = new URLSearchParams(u.search);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.clientId, redirect_uri: p.redirectUri, state: p.state, code_challenge: p.challenge, code_challenge_method: "S256", resource: d.resource, ...(d.scope ? { scope: d.scope } : {}) })) q.set(k, v);
  u.search = q.toString();
  return u.toString();
}

/** Reads a display name from an OpenID `id_token`'s claims (not verified: it is only shown, never trusted). */
function accountOf(idToken: unknown): string | undefined {
  if (typeof idToken !== "string") return undefined;
  try {
    const c = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    const v = [c.name, c.preferred_username, c.email].find((x): x is string => typeof x === "string" && !!x);
    return v?.slice(0, 80);
  } catch {
    return undefined;
  }
}

/** Posts to the token endpoint and reads the tokens. */
async function tokenRequest(endpoint: string, client: OAuthClient, form: Record<string, string>): Promise<TokenSet> {
  if (!(await allowedFor(form.resource)(endpoint))) throw new TokenError("The sign-in server's address is not secure (https, outside your network).", false);
  const auth = clientAuth(client);
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...auth.headers },
    body: new URLSearchParams({ ...form, ...auth.fields }),
    // The body carries a code or a refresh token: it goes to this address only.
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (!res.ok) {
    const e = await serviceError(res);
    throw new TokenError(`The service refused the sign-in (${e.text}).`, e.code === "invalid_grant" || e.code === "invalid_client" || res.status === 401);
  }
  const j = (await res.json().catch(() => ({}))) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; token_type?: unknown; scope?: unknown; id_token?: unknown };
  if (typeof j.access_token !== "string" || !j.access_token) throw new TokenError("The service did not send a sign-in token.", false);
  if (typeof j.token_type === "string" && j.token_type.toLowerCase() !== "bearer") throw new TokenError("The service sent a kind of token KesherAI cannot use.", false);
  const account = accountOf(j.id_token);
  return {
    accessToken: j.access_token,
    ...(typeof j.refresh_token === "string" && j.refresh_token ? { refreshToken: j.refresh_token } : {}),
    ...(typeof j.expires_in === "number" && j.expires_in > 0 ? { expiresAt: Date.now() + j.expires_in * 1000 } : {}),
    ...(typeof j.scope === "string" ? { scope: j.scope } : {}),
    ...(account ? { account } : {}),
  };
}

/**
 * Trades the one-time code for tokens (step 7).
 *
 * @param tokenEndpoint - The token endpoint.
 * @param client - The client.
 * @param p - The code, the PKCE verifier, the loopback address and the resource.
 */
export function exchangeCode(tokenEndpoint: string, client: OAuthClient, p: { code: string; verifier: string; redirectUri: string; resource: string }): Promise<TokenSet> {
  return tokenRequest(tokenEndpoint, client, { grant_type: "authorization_code", code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier, resource: p.resource });
}

/**
 * Renews the access token. The caller keeps the old refresh token only when the service sent no new one.
 *
 * @param tokenEndpoint - The token endpoint.
 * @param client - The client.
 * @param refreshToken - The saved refresh token.
 * @param resource - The resource (RFC 8707).
 * @throws {TokenError} `invalid` when the refresh token is no longer good.
 */
export function refreshTokens(tokenEndpoint: string, client: OAuthClient, refreshToken: string, resource: string): Promise<TokenSet> {
  return tokenRequest(tokenEndpoint, client, { grant_type: "refresh_token", refresh_token: refreshToken, resource });
}

/** A running one-shot loopback listener. */
export interface Loopback {
  /** `http://127.0.0.1:<port>/callback`. */
  redirectUri: string;
  /** The code, once the browser came back with the right `state`. Rejects on a refusal, a mismatch or the time limit. */
  code: Promise<string>;
  /** Stops listening (safe to call twice). */
  close(): void;
}

/** The small page the browser shows when it comes back. */
function resultPage(ok: boolean, title: string, text: string): string {
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<body style="font-family:system-ui;background:#121213;color:#ededee;display:grid;place-items:center;min-height:100vh;margin:0">
<main style="max-width:420px;text-align:center;padding:16px"><h1 style="font-size:22px">${ok ? "✓ " : ""}${esc(title)}</h1><p style="color:#94949c">${esc(text)}</p></main>`;
}

/**
 * Starts the one-shot listener the browser comes back to: 127.0.0.1 only, a random port, path `/callback`. The first
 * request to `/callback` is the only one it takes: it checks `state` (and `iss` when `issuer` is given), answers, and
 * closes. Requests with another Host header (DNS rebinding) or path get 404 and change nothing.
 *
 * @param p.state - The `state` sent with the consent page.
 * @param p.issuer - When the service sends `iss` back (RFC 9207), the issuer it must equal.
 * @param p.waitMs - How long to wait (default 10 minutes).
 * @param p.port - A port to try first (the one a cached client was registered with); a busy one falls back to a random
 *   port, and the caller then sees another `redirectUri` and registers again.
 */
export async function startLoopback(p: { state: string; issuer?: string; waitMs?: number; port?: number }): Promise<Loopback> {
  let settle!: { ok: (code: string) => void; fail: (e: Error) => void };
  const result = new Promise<string>((ok, fail) => (settle = { ok, fail }));
  result.catch(() => undefined); // the caller may stop waiting; no unhandled rejection
  let used = false;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const port = (server.address() as AddressInfo | null)?.port;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (used || url.pathname !== "/callback" || req.headers.host !== `127.0.0.1:${port}`) return void res.writeHead(404).end();
    if (req.method !== "GET") return void res.writeHead(405).end();
    used = true;
    const q = url.searchParams;
    /** Settles the wait first (so closing cannot win), then answers the browser and stops listening. */
    const answer = (ok: boolean, title: string, text: string, outcome: () => void) => {
      outcome();
      res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" });
      res.end(resultPage(ok, title, text));
      close();
    };
    if (!stateMatches(q.get("state"), p.state)) {
      return answer(false, "Not connected", "This sign-in did not come from KesherAI, so it was refused. Start it again from KesherAI.", () => settle.fail(new Error("The sign-in answer did not match (state), so it was refused.")));
    }
    if (p.issuer && q.get("iss") !== p.issuer) {
      return answer(false, "Not connected", "The answer came from a different sign-in server, so it was refused.", () => settle.fail(new Error("The sign-in answer came from a different server (iss), so it was refused.")));
    }
    const err = q.get("error");
    const code = q.get("code");
    if (err || !code) {
      const text = err === "access_denied" ? "You cancelled. You can try again from KesherAI." : (q.get("error_description") ?? err ?? "Something went wrong.").slice(0, 200);
      return answer(false, "Not connected", text, () => settle.fail(new Error(err === "access_denied" ? "You cancelled the sign-in." : `The service did not sign you in: ${text}`)));
    }
    answer(true, "Signed in", "KesherAI is finishing the connection. You can close this window.", () => settle.ok(code));
  });
  const timer = setTimeout(() => {
    settle.fail(new Error("The sign-in took too long. Start it again from KesherAI."));
    close();
  }, p.waitMs ?? SIGN_IN_WAIT_MS);
  timer.unref();
  function close() {
    settle.fail(new Error("The sign-in was stopped.")); // no effect once it has an answer
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }
  const listen = (port: number) =>
    new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", fail);
        ok();
      });
    });
  if (p.port) await listen(p.port).catch(() => listen(0));
  else await listen(0);
  const port = (server.address() as AddressInfo).port;
  return { redirectUri: `http://127.0.0.1:${port}/callback`, code: result, close };
}

/** How a sign-out went at the service: it took the token back, has no way to (it was only forgotten here), or failed. */
export type RevokeResult = "revoked" | "no-endpoint" | "failed";

/**
 * Asks the sign-in server to cancel a sign-in's tokens (RFC 7009), when its metadata names a revocation endpoint. The
 * refresh token is revoked first (the server then cancels the access token too); a server that has no refresh token
 * gets the access token. Never throws: a sign-out must work offline too, and the caller forgets the tokens anyway.
 *
 * @param a - The saved sign-in.
 * @param fetcher - For tests.
 */
export async function revokeSignIn(a: { issuer?: string; tokenEndpoint: string; clientId: string; clientSecret?: string; authMethod?: ClientAuthMethod; accessToken: string; refreshToken?: string; resource?: string }, fetcher: typeof fetch = fetch): Promise<RevokeResult> {
  try {
    const issuer = a.issuer ?? new URL(a.tokenEndpoint).origin;
    const allowed = allowedFor(a.resource);
    if (!(await allowed(issuer))) return "failed";
    let meta: Record<string, unknown> | undefined;
    for (const u of asMetadataUrls(issuer)) if ((meta = await getJson(u, allowed, fetcher))) break;
    const endpoint = typeof meta?.revocation_endpoint === "string" ? meta.revocation_endpoint : undefined;
    if (!endpoint) return "no-endpoint";
    if (!(await allowed(endpoint))) return "failed";
    const auth = clientAuth({ clientId: a.clientId, ...(a.clientSecret ? { clientSecret: a.clientSecret } : {}), ...(a.authMethod ? { authMethod: a.authMethod } : {}) });
    const body = new URLSearchParams({ token: a.refreshToken ?? a.accessToken, token_type_hint: a.refreshToken ? "refresh_token" : "access_token", ...auth.fields });
    const r = await fetcher(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...auth.headers }, body, redirect: "error", signal: AbortSignal.timeout(10_000) });
    return r.ok ? "revoked" : "failed";
  } catch {
    return "failed";
  }
}
