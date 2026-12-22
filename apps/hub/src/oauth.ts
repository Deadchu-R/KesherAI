/**
 * OAuth 2.1 for the Claude connector (the hub's remote MCP endpoint, `/mcp`). The hub is its own authorization server
 * and resource server, on one origin, as Claude's custom connectors expect (docs/RESEARCH_LOG.md, "The hub as a Claude
 * custom connector"):
 *
 * - Clients register themselves (RFC 7591, public clients, no secret), but only with known apps' redirect URIs: Claude's
 *   hosted `https://claude.ai/api/mcp/auth_callback`, Gemini's custom apps (`https://oauth-redirect[-sandbox|-test]
 *   .googleusercontent.com/r|a/<id>`, the list Google's "OAuth 2.1 implementation guide" gives), or a CLI's loopback
 *   `http://localhost|127.0.0.1:<port>/callback` (Claude Code) or `/oauth/callback` (Gemini CLI).
 * - Two audiences (RFC 8707), fixed by the client's redirect URIs: Gemini's relays get only the Gemini connector
 *   (`/mcp/gemini`, scopes {@link GEMINI_SCOPES}: send research and designs, take queued research prompts); every other
 *   client gets the full connector (`/mcp`, scope `hub`). A token of one audience is refused on the other's address.
 * - `state` is sent back exactly as it came (Google's relay sends a long one), on success and on every error redirect.
 * - Authorization code + PKCE S256 only. The code is approved on the hub page by the signed-in owner (the one Google
 *   account in `ALLOWED_EMAIL`, pinned on first sign-in), so nobody else can connect, whatever client they register.
 * - Access tokens live 1 hour; refresh tokens rotate on each use, live 30 days, and a connection ends after 90 days. A
 *   refresh token used twice ends its connection (theft). "Connected apps" on the hub page revokes one at once.
 * - Only hashes of codes and tokens are kept.
 */
import { randomB64url, sha256Hex } from "../../../packages/shared/src/hub.js";
import type { HubStore, OauthClientRow, OauthGrantRow } from "./store.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Lifetimes and caps of the connector's OAuth. */
export const CONNECTOR = {
  code: MIN,
  access: HOUR,
  refresh: 30 * DAY,
  /** A connection must be approved again after this, even when it is used every day. */
  grantMax: 90 * DAY,
  /** A registered client no connection uses is deleted after this. */
  clientUnused: DAY,
  /** When the client table is full, unused registrations older than this make room (an approval takes less). */
  clientFresh: 10 * MIN,
  maxClients: 50,
  /** Connections at once; approving one more ends the oldest. */
  maxGrants: 10,
  /** The one scope: everything the connector's tools do. */
  scope: "hub",
} as const;

/**
 * The Gemini connector's scopes: `kesher_submit_research`, `kesher_next_research`, `kesher_submit_design` (mcp.ts
 * `handleResearchRpc`). A Gemini OAuth connection always gets these three and never `hub`.
 */
export const GEMINI_SCOPES = ["research:submit", "research:pull", "design:submit"] as const;

/** The scope string a Gemini connection's tokens carry. */
export const GEMINI_SCOPE = GEMINI_SCOPES.join(" ");

/** Who a token is for: the full connector (`/mcp`) or the Gemini research inbox (`/mcp/gemini`). */
export type Audience = "hub" | "gemini";

/** The longest `state` taken (it is echoed whole, never cut; a longer one is refused on the hub page). */
export const STATE_MAX = 4096;

/** The hosted Claude apps' callback (claude.ai, Desktop, mobile, Cowork). */
const CLAUDE_CALLBACKS = new Set(["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]);

/** Gemini's custom-app OAuth relays (Gemini app and Developer Mode register all six on DCR). */
const GEMINI_HOSTS = new Set(["oauth-redirect.googleusercontent.com", "oauth-redirect-sandbox.googleusercontent.com", "oauth-redirect-test.googleusercontent.com"]);

/** Whether a URI is one of Gemini's relays: https, a Google relay host, path `/r/<id>` or `/a/<id>`, nothing else. */
function geminiCallback(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.href === uri && u.protocol === "https:" && GEMINI_HOSTS.has(u.hostname) && !u.port && /^\/[ra]\/[\w.~-]{1,120}$/.test(u.pathname) && !u.search && !u.hash && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * The audience a client may get, from its registered redirect URIs: Gemini's relays → the Gemini connector only.
 *
 * @param client - The registered client.
 * @returns Its audience.
 */
export function clientAudience(client: Pick<OauthClientRow, "redirectUris">): Audience {
  return client.redirectUris.some(geminiCallback) ? "gemini" : "hub";
}

/**
 * The audience of a connection's tokens (rows from before audiences have no scope and are the full connector's).
 *
 * @param grant - The connection.
 * @returns Its audience.
 */
export function grantAudience(grant: Pick<OauthGrantRow, "scope">): Audience {
  return (grant.scope ?? CONNECTOR.scope) === CONNECTOR.scope ? "hub" : "gemini";
}

/**
 * The Gemini connector's resource URL on a hub, from its full connector's (`<origin>/mcp` → `<origin>/mcp/gemini`).
 *
 * @param resource - The hub's `/mcp` URL.
 * @returns The Gemini resource URL.
 */
export function geminiResource(resource: string): string {
  return `${resource}/gemini`;
}

/** Whether a `resource` names the Gemini connector: `/mcp/gemini` or the secret address `/mcp/gemini/<secret>`. */
function isGeminiResource(value: string, resource: string): boolean {
  const base = geminiResource(resource);
  return value === base || (value.startsWith(`${base}/`) && /^[\w-]{1,100}$/.test(value.slice(base.length + 1)));
}

/**
 * What a Gemini client's `resource` means (RFC 8707). Gemini's app may send none, the hub's bare origin (from the
 * root metadata) or a trailing slash: all of these mean the Gemini connector. Only a resource that names something
 * else (the full connector `/mcp`, another path or another server) is refused.
 *
 * @param value - The `resource` sent, if any.
 * @param resource - This hub's `/mcp` URL.
 * @returns Whether the request may go on (and is bound to `/mcp/gemini`).
 */
function geminiTargetOk(value: string | undefined | null, resource: string): boolean {
  if (!value) return true;
  const origin = new URL(resource).origin;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  if (u.origin !== origin) return false;
  // The bare origin, /mcp/gemini or the exact secret address Gemini was given (any secret, a query or a trailing
  // slash) all mean the Gemini connector.
  const path = u.pathname.replace(/\/+$/, "");
  const gem = new URL(geminiResource(resource)).pathname;
  // Gemini's app asks for `/mcp` itself (seen on Roee's phone, 30.11): from a Google-redirect client that still means
  // the Gemini connector. Safe: the token is bound to /mcp/gemini and its scopes, and /mcp refuses it.
  const full = new URL(resource).pathname.replace(/\/+$/, "");
  return path === "" || path === full || path === gem || path.startsWith(`${gem}/`);
}

/** The kind of `resource` a refused Gemini request sent, for the refusal text (never the secret itself). */
function targetKind(value: string | undefined, resource: string): string {
  if (!value) return "none";
  try {
    const u = new URL(value);
    if (u.origin !== new URL(resource).origin) return "another server";
    return u.pathname.split("/").slice(0, 3).join("/") || "/";
  } catch {
    return "not a URL";
  }
}


/**
 * The shape of an authorization request for the hub's log: which client kind and what kind of `resource` and
 * `scope` came, never the values themselves (a secret Gemini address, `state` or PKCE stay out).
 *
 * @param p - The request's parameters.
 * @param resource - This hub's `/mcp` URL.
 * @param audience - The client's audience, or undefined for an unknown client.
 * @returns One log line's text.
 */
export function authorizeShape(p: AuthorizeParams, resource: string, audience: Audience | undefined): string {
  const r = typeof p.resource === "string" && p.resource !== "" ? p.resource : undefined;
  const origin = new URL(resource).origin;
  const kind = r === undefined ? "missing" : r === origin || r === `${origin}/` ? "origin" : r === resource || r === `${resource}/` ? "mcp" : r === geminiResource(resource) ? "gemini" : isGeminiResource(r, resource) ? "gemini-secret" : r.startsWith(`${origin}/`) ? "other-path" : "other-origin";
  const known = new Set<string>([CONNECTOR.scope, ...GEMINI_SCOPES, "offline_access"]);
  const scopes = typeof p.scope === "string" ? p.scope.split(" ").filter(Boolean) : undefined;
  const scope = scopes === undefined ? "missing" : `[${scopes.filter((s) => known.has(s)).join(" ")}]${scopes.some((s) => !known.has(s)) ? ` +${scopes.filter((s) => !known.has(s)).length} unknown` : ""}`;
  return `client=${audience ?? "unknown"} resource=${kind} scope=${scope} state=${typeof p.state === "string" ? "yes" : "no"}`;
}

/** An OAuth error answer (RFC 6749 §5.2 names). */
export interface OauthError {
  status: 400 | 401 | 403 | 404 | 429;
  error: "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "invalid_scope" | "invalid_redirect_uri" | "invalid_client_metadata" | "access_denied" | "unsupported_response_type" | "invalid_target" | "temporarily_unavailable";
  error_description: string;
}

const oerr = (status: OauthError["status"], error: OauthError["error"], error_description: string): OauthError => ({ status, error, error_description });

/** Whether a value is an {@link OauthError}. */
export function isOauthError(x: unknown): x is OauthError {
  return !!x && typeof x === "object" && "error" in x && "status" in x && "error_description" in x;
}

/** A loopback redirect (Claude Code, Gemini CLI): http, localhost or 127.0.0.1, any port, path `/callback` or `/oauth/callback`. */
function loopback(uri: string): URL | undefined {
  try {
    const u = new URL(uri);
    if (u.protocol !== "http:" || (u.hostname !== "localhost" && u.hostname !== "127.0.0.1")) return undefined;
    if ((u.pathname !== "/callback" && u.pathname !== "/oauth/callback") || u.search || u.hash || u.username || u.password) return undefined;
    return u;
  } catch {
    return undefined;
  }
}

/**
 * Whether a client may register this redirect URI: Claude's or Gemini's hosted callback, or a CLI's loopback.
 *
 * @param uri - The redirect URI.
 * @returns True when allowed.
 */
export function allowedRedirect(uri: unknown): uri is string {
  return typeof uri === "string" && uri.length <= 200 && (CLAUDE_CALLBACKS.has(uri) || geminiCallback(uri) || !!loopback(uri));
}

/**
 * Whether an authorization request's redirect URI is one the client registered: exact, except that a loopback one
 * matches on any port (RFC 8252 §7.3; Claude Code picks a new port each session).
 *
 * @param registered - The client's redirect URIs.
 * @param uri - The one in the request.
 * @returns True when it matches.
 */
export function redirectMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  const u = loopback(uri);
  return !!u && registered.some((r) => { const l = loopback(r); return l?.hostname === u.hostname && l.pathname === u.pathname; });
}

/**
 * The PKCE S256 challenge of a verifier (base64url of its SHA-256, no padding).
 *
 * @param verifier - The code verifier.
 * @returns The challenge.
 */
export async function pkceS256(verifier: string): Promise<string> {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let s = "";
  for (const b of d) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const PKCE = /^[A-Za-z0-9\-._~]{43,128}$/;

/** The query of an authorization request (`GET /oauth/authorize`), as the approval page passes it on. */
export interface AuthorizeParams {
  response_type?: unknown;
  client_id?: unknown;
  redirect_uri?: unknown;
  code_challenge?: unknown;
  code_challenge_method?: unknown;
  state?: unknown;
  scope?: unknown;
  resource?: unknown;
}

/** A checked authorization request. */
export interface AuthorizeOk {
  client: OauthClientRow;
  redirectUri: string;
  challenge: string;
  state?: string;
  /** What the approval gives: the full connector, or Gemini's research inbox only. */
  audience: Audience;
}

/**
 * A redirect URI with OAuth parameters added (the existing query kept).
 *
 * @param uri - The client's redirect URI.
 * @param params - What to add.
 * @returns The URL.
 */
export function withParams(uri: string, params: Record<string, string | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/** What a token request answers. */
export interface TokenAnswer {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** A connection as "Connected apps" lists it (no token, no hash). */
export interface ConnectionView {
  id: string;
  name: string;
  createdAt: number;
  lastUsed: number;
  /** When it must be approved again at the latest. */
  endsAt: number;
  /** The full connector, or Gemini's research inbox only. */
  audience: Audience;
}

/** The requests holding one refresh token at the same moment. */
interface Flight {
  /** How many have not answered yet. */
  open: number;
  /** One of them rotated the token. */
  rotated: boolean;
}

/** The connector's authorization server. One lives in the {@link Hub}. */
export class ConnectorAuth {
  /** Refresh requests under way, by the token they sent (in memory only, gone when the last one answers). */
  private readonly refreshing = new Map<string, Flight>();

  /**
   * @param store - The hub's storage.
   * @param now - The clock.
   * @param audit - Writes one metadata-only line to the hub's activity log (action, connection id).
   */
  constructor(
    private readonly store: HubStore,
    private readonly now: () => number,
    private readonly audit: (action: string, grantId?: string) => void,
  ) {}

  /**
   * Dynamic client registration (RFC 7591): a public client with Claude's redirect URIs only.
   *
   * @param body - The registration request (JSON).
   * @returns The client's metadata with its new id, or an error.
   */
  register(body: Record<string, unknown> | undefined): Record<string, unknown> | OauthError {
    if (!body) return oerr(400, "invalid_client_metadata", "A JSON body is needed.");
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 8 || !uris.every(allowedRedirect)) return oerr(400, "invalid_redirect_uri", "Only Claude's or Gemini's redirect URIs can be registered with this hub.");
    // One audience per client: Gemini's relays cannot be mixed with Claude's callback or a loopback.
    if (uris.some(geminiCallback) && !uris.every(geminiCallback)) return oerr(400, "invalid_redirect_uri", "Gemini's redirect URIs cannot be registered together with others.");
    const method = body.token_endpoint_auth_method ?? "none";
    // Public clients only (PKCE); a client that asks for a secret method still gets a public registration ("none").
    if (!["none", "client_secret_basic", "client_secret_post"].includes(String(method))) return oerr(400, "invalid_client_metadata", "Only public clients (token_endpoint_auth_method none) are supported.");
    const grants = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code", "refresh_token"];
    if (!grants.every((g) => g === "authorization_code" || g === "refresh_token")) return oerr(400, "invalid_client_metadata", "Only authorization_code and refresh_token.");
    const t = this.now();
    this.store.pruneOauthClients(t - CONNECTOR.clientUnused);
    // Full: registrations no connection uses and older than a few minutes go first, so strangers filling the table
    // (registering is open) lock the owner out for minutes at most, not a day (security scan 169).
    if (this.store.oauthClientCount() >= CONNECTOR.maxClients) this.store.pruneOauthClients(t - CONNECTOR.clientFresh);
    if (this.store.oauthClientCount() >= CONNECTOR.maxClients) return oerr(429, "temporarily_unavailable", "Too many clients registered; try again in a few minutes.");
    const name = (typeof body.client_name === "string" ? [...body.client_name].filter((ch) => ch >= " " && ch !== "\u007f").join("").trim() : "").slice(0, 60) || "Claude";
    const client: OauthClientRow = { id: `cl_${randomB64url(16)}`, name, redirectUris: [...new Set(uris as string[])], createdAt: t };
    this.store.putOauthClient(client);
    this.audit("mcp-client-registered");
    return {
      client_id: client.id,
      client_id_issued_at: Math.floor(t / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: clientAudience(client) === "gemini" ? GEMINI_SCOPE : CONNECTOR.scope,
    };
  }

  /**
   * Checks an authorization request. An unknown client or a redirect URI it did not register gets an error shown on
   * the hub (never a redirect, RFC 6749 §4.1.2.1); other problems are sent back to the client as `error=`.
   *
   * @param p - The request's parameters.
   * @param resource - This hub's MCP URL (RFC 8707: a `resource` sent must be it, or for a Gemini client the Gemini
   *   connector's URL).
   * @returns The checked request, or `{ error, redirect? }`.
   */
  check(p: AuthorizeParams, resource: string): AuthorizeOk | { error: string; redirect?: string } {
    const client = typeof p.client_id === "string" && p.client_id.length <= 64 ? this.store.oauthClient(p.client_id) : undefined;
    if (!client) return { error: "This app is not registered with the hub. Add the connector in Claude again." };
    const redirectUri = typeof p.redirect_uri === "string" ? p.redirect_uri : client.redirectUris.length === 1 ? client.redirectUris[0]! : "";
    if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) return { error: "The return address does not match the app's registration." };
    // `state` goes back exactly as it came: never cut, never dropped (Google's relay refuses an answer without it).
    if (typeof p.state === "string" && p.state.length > STATE_MAX) return { error: "The app's state value is too long." };
    const state = typeof p.state === "string" ? p.state : undefined;
    const back = (error: string, description: string) => ({ error: description, redirect: withParams(redirectUri, { error, error_description: description, state }) });
    if (p.response_type !== "code") return back("unsupported_response_type", "Only response_type=code.");
    if (p.code_challenge_method !== "S256" || typeof p.code_challenge !== "string" || !PKCE.test(p.code_challenge)) return back("invalid_request", "PKCE with S256 is required.");
    const audience = clientAudience(client);
    const target = typeof p.resource === "string" && p.resource !== "" ? p.resource : undefined;
    if (audience === "gemini") {
      // Gemini's relay: only the research inbox. No resource, the bare origin or an unknown scope all default to the
      // Gemini connector with GEMINI_SCOPE; only an explicit ask for /mcp (or another resource) or `hub` is refused.
      if (!geminiTargetOk(target, resource)) return back("invalid_target", `Gemini can connect only to the Gemini connector (/mcp/gemini), never to the full hub (asked: ${targetKind(target, resource)}).`);
      // Gemini's app also asks for the `hub` scope it reads from the server metadata (30.11): ignored — a Google
      // client only ever gets GEMINI_SCOPE (the token endpoint sets it from the client, not from the request).
    } else {
      if (target !== undefined && target !== resource) return back("invalid_target", "This hub serves only its own /mcp resource.");
      if (typeof p.scope === "string" && p.scope.split(" ").some((s) => s && s !== CONNECTOR.scope && s !== "offline_access")) return back("invalid_scope", `The only scope is "${CONNECTOR.scope}".`);
    }
    return { client, redirectUri, challenge: p.code_challenge, audience, ...(state !== undefined ? { state } : {}) };
  }

  /**
   * The log line for an incoming authorization request (see {@link authorizeShape}): no values, only their kinds.
   *
   * @param p - The request's parameters.
   * @param resource - This hub's MCP URL.
   * @returns The text.
   */
  shape(p: AuthorizeParams, resource: string): string {
    const client = typeof p.client_id === "string" && p.client_id.length <= 64 ? this.store.oauthClient(p.client_id) : undefined;
    return authorizeShape(p, resource, client ? clientAudience(client) : undefined);
  }

  /**
   * The signed-in owner approves (or refuses) on the hub page: a one-use code goes back to Claude.
   *
   * @param p - The request's parameters (checked again here).
   * @param resource - This hub's MCP URL.
   * @param allow - Approve or refuse.
   * @returns Where to send the browser, or an error to show.
   */
  async decide(p: AuthorizeParams, resource: string, allow: boolean): Promise<{ redirect: string } | { error: string }> {
    const c = this.check(p, resource);
    if (!("client" in c)) return c.redirect ? { redirect: c.redirect } : { error: c.error };
    if (!allow) {
      this.audit("mcp-denied");
      return { redirect: withParams(c.redirectUri, { error: "access_denied", error_description: "The hub's owner refused.", state: c.state }) };
    }
    const code = randomB64url(32);
    const t = this.now();
    this.store.pruneOauthCodes(t);
    this.store.putOauthCode({ hash: await sha256Hex(code), clientId: c.client.id, redirectUri: c.redirectUri, challenge: c.challenge, expiresAt: t + CONNECTOR.code });
    this.audit(c.audience === "gemini" ? "mcp-approved-gemini" : "mcp-approved");
    // Google's account-linking relay documents only code (+ state); `iss` (RFC 9207) goes to other clients only.
    return { redirect: withParams(c.redirectUri, c.audience === "gemini" ? { code, state: c.state } : { code, state: c.state, iss: new URL(resource).origin }) };
  }

  /**
   * The token endpoint (`POST /oauth/token`, form-encoded): code + PKCE verifier, or a refresh token (rotated). The
   * connection's audience (and scope) comes from its client: Gemini's relays get {@link GEMINI_SCOPE} only.
   *
   * @param form - The request's fields.
   * @param resource - This hub's MCP URL (a `resource` field must name the client's audience).
   * @returns New tokens, or an error.
   */
  async token(form: URLSearchParams, resource: string): Promise<TokenAnswer | OauthError> {
    const grantType = form.get("grant_type");
    const clientId = form.get("client_id") ?? "";
    if (grantType === "authorization_code") {
      const code = form.get("code") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      if (!code || code.length > 100) return oerr(400, "invalid_request", "A code is needed.");
      const row = this.store.takeOauthCode(await sha256Hex(code));
      const t = this.now();
      if (!row || row.expiresAt <= t) return oerr(400, "invalid_grant", "The code is unknown, used or expired.");
      if (row.clientId !== clientId) return oerr(400, "invalid_grant", "The code was issued to another client.");
      const redirect = form.get("redirect_uri");
      if (redirect !== null && redirect !== row.redirectUri) return oerr(400, "invalid_grant", "The redirect URI does not match.");
      if (!PKCE.test(verifier) || (await pkceS256(verifier)) !== row.challenge) return oerr(400, "invalid_grant", "The PKCE verifier does not match.");
      const client = this.store.oauthClient(clientId);
      if (!client) return oerr(400, "invalid_client", "Unknown client.");
      const scope = clientAudience(client) === "gemini" ? GEMINI_SCOPE : CONNECTOR.scope;
      const target = form.get("resource");
      if (target && (scope === CONNECTOR.scope ? target !== resource : !geminiTargetOk(target, resource))) return oerr(400, "invalid_target", "The resource is not the one this client may use.");
      // At most a few connections: approving one more ends the oldest.
      const all = this.store.grants();
      for (const old of all.slice(0, Math.max(0, all.length - CONNECTOR.maxGrants + 1))) {
        this.store.deleteGrant(old.id);
        this.audit("mcp-revoked", old.id);
      }
      const id = `g${randomB64url(9)}`;
      const answer = (await this.issue({ id, clientId, name: client.name, createdAt: t, lastUsed: t, scope }, undefined))!;
      this.audit("mcp-connected", id);
      return answer;
    }
    if (grantType === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      if (!refresh.startsWith("kr_") || refresh.length > 100) return oerr(400, "invalid_grant", "Unknown refresh token.");
      // Before anything awaits: the requests that hold this token at the same time are noted together.
      const flight = this.refreshing.get(refresh) ?? { open: 0, rotated: false };
      this.refreshing.set(refresh, flight);
      flight.open++;
      try {
        return await this.refreshTokens(form, clientId, refresh, resource, flight);
      } finally {
        if (--flight.open === 0) this.refreshing.delete(refresh);
      }
    }
    return oerr(400, "unsupported_grant_type", "Only authorization_code and refresh_token.");
  }

  /** The refresh token grant of {@link ConnectorAuth.token}; `flight` is shared by the requests sent at once. */
  private async refreshTokens(form: URLSearchParams, clientId: string, refresh: string, resource: string, flight: Flight): Promise<TokenAnswer | OauthError> {
    const hash = await sha256Hex(refresh);
    const g = this.store.grantByRefresh(hash);
    const t = this.now();
    if (!g || g.refreshExpiresAt <= t) return oerr(400, "invalid_grant", "Unknown or expired refresh token.");
    if (g.clientId !== clientId) return oerr(400, "invalid_grant", "The token was issued to another client.");
    const target = form.get("resource");
    if (target && (grantAudience(g) === "hub" ? target !== resource : !geminiTargetOk(target, resource))) return oerr(400, "invalid_target", "The resource is not this connection's.");
    if (g.refreshHash !== hash) {
      // A request sent together with this one rotated it while this one was still hashing: not a reuse.
      if (flight.rotated) return oerr(400, "invalid_grant", "This refresh token was just used; use the newest one.");
      // An old refresh token came back: someone else may hold it. The whole connection ends (OAuth 2.1 §4.3.1).
      this.store.deleteGrant(g.id);
      this.audit("mcp-refresh-reused", g.id);
      return oerr(400, "invalid_grant", "This refresh token was already used; connect again.");
    }
    return (await this.issue(g, g.refreshHash, grantAudience(g) === "gemini" ? refresh : undefined, flight)) ?? oerr(400, "invalid_grant", "This refresh token was just used; use the newest one.");
  }

  /**
   * Makes a new access and refresh token for a connection and keeps their hashes.
   *
   * @param g - The connection.
   * @param prev - On a refresh, the refresh token's hash being replaced. It is checked again after the hashing (which
   *   awaits, letting another request run): two requests with the same refresh token at once get one answer, not two
   *   live token pairs (security scan 169).
   * @returns The tokens, or undefined when the connection changed meanwhile.
   */
  private async issue(g: Pick<OauthGrantRow, "id" | "clientId" | "name" | "createdAt" | "lastUsed" | "scope">, prev: string | undefined, keep?: string, flight?: Flight): Promise<TokenAnswer | undefined> {
    const access = `kc_${randomB64url(32)}`;
    // Google's account linking breaks when the refresh token rotates ("Persistent Linking"): a Gemini connection
    // keeps the refresh token it sent (`keep`) and only gets a new access token and a later expiry.
    const refresh = keep ?? `kr_${randomB64url(32)}`;
    const accessHash = await sha256Hex(access);
    const refreshHash = await sha256Hex(refresh);
    // From here to putGrant nothing awaits, so the check and the write happen together.
    if (prev !== undefined) {
      const now = this.store.grantByRefresh(prev);
      if (!now || now.id !== g.id || now.refreshHash !== prev) return undefined;
    }
    const t = this.now();
    const refreshExpiresAt = Math.min(t + CONNECTOR.refresh, g.createdAt + CONNECTOR.grantMax);
    this.store.putGrant({ ...g, accessHash, accessExpiresAt: t + CONNECTOR.access, refreshHash, ...(prev ? { prevRefreshHash: prev } : {}), refreshExpiresAt });
    if (flight && !keep) flight.rotated = true;
    return { access_token: access, token_type: "Bearer", expires_in: Math.floor(CONNECTOR.access / 1000), refresh_token: refresh, scope: g.scope ?? CONNECTOR.scope };
  }

  /**
   * The audience of an access token's connection, also when the token expired (for the Gemini trace: which requests
   * are Gemini's). Nothing is written.
   *
   * @param bearer - The `Authorization: Bearer` value.
   * @returns Its audience, or undefined for an unknown or revoked token.
   */
  async tokenAudience(bearer: string): Promise<Audience | undefined> {
    if (!bearer.startsWith("kc_") || bearer.length > 100) return undefined;
    const g = this.store.grantByAccess(await sha256Hex(bearer));
    return g ? grantAudience(g) : undefined;
  }

  /**
   * A registered client's audience, for the Gemini trace.
   *
   * @param id - The client id.
   * @returns Its audience, or undefined when it is unknown.
   */
  clientAudienceOf(id: string): Audience | undefined {
    const c = id && id.length <= 100 ? this.store.oauthClient(id) : undefined;
    return c ? clientAudience(c) : undefined;
  }

  /**
   * The connection an access token belongs to, unless it expired, was revoked or is for the other audience (checked
   * on every MCP request: a Gemini token is refused on `/mcp`, a full-connector token on `/mcp/gemini`).
   *
   * @param bearer - The `Authorization: Bearer` value.
   * @param audience - The address being called.
   * @returns The connection, or undefined.
   */
  async verify(bearer: string | undefined, audience: Audience): Promise<OauthGrantRow | undefined> {
    if (!bearer || !bearer.startsWith("kc_") || bearer.length > 100) return undefined;
    const g = this.store.grantByAccess(await sha256Hex(bearer));
    const t = this.now();
    if (!g || g.accessExpiresAt <= t || grantAudience(g) !== audience) return undefined;
    // Last used is written at most every 5 minutes (rows written are counted on the free plan).
    if (t - g.lastUsed > 5 * MIN) this.store.putGrant({ ...g, lastUsed: t });
    return g;
  }

  /** The connections, oldest first, for "Connected apps". */
  list(): ConnectionView[] {
    return this.store.grants().map((g) => ({ id: g.id, name: g.name, createdAt: g.createdAt, lastUsed: g.lastUsed, endsAt: g.createdAt + CONNECTOR.grantMax, audience: grantAudience(g) }));
  }

  /**
   * Ends one connection now: its access and refresh tokens stop at once.
   *
   * @param id - The connection.
   * @returns Whether it existed.
   */
  revoke(id: string): boolean {
    const ok = this.store.deleteGrant(id);
    if (ok) this.audit("mcp-revoked", id);
    return ok;
  }

  /**
   * Ends every connection of one audience (the PC revoked the Gemini connector: Gemini's OAuth connections end too).
   *
   * @param audience - Which connections.
   * @returns How many ended.
   */
  revokeAudience(audience: Audience): number {
    let n = 0;
    for (const g of this.store.grants()) if (grantAudience(g) === audience && this.revoke(g.id)) n++;
    return n;
  }

  /**
   * One-time fix (30.11): before audiences, a client registered with Gemini's relays got the full `hub` scope. Every
   * such full-scope connection ends; the clients themselves now get the Gemini scope only.
   *
   * @returns How many connections ended.
   */
  revokeGeminiFullScope(): number {
    let n = 0;
    for (const g of this.store.grants()) {
      if (grantAudience(g) !== "hub") continue;
      const client = this.store.oauthClient(g.clientId);
      if (client && clientAudience(client) === "gemini" && this.revoke(g.id)) n++;
    }
    return n;
  }

  /** Ends every connection (the hub's "disconnect everything"). */
  revokeAll(): void {
    this.store.deleteAllGrants();
  }

  /** Cron upkeep: expired codes and connections, unused clients. */
  cleanup(): void {
    const t = this.now();
    this.store.pruneOauthCodes(t);
    this.store.pruneGrants(t);
    this.store.pruneOauthClients(t - CONNECTOR.clientUnused);
  }
}
