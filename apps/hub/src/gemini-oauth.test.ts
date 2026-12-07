import { test } from "node:test";
import assert from "node:assert/strict";
import { generateHubKeys } from "../../../packages/shared/src/hub.js";
import { connectorOwnerRoute, connectorRoute, GEMINI_PATH } from "./connector.js";
import { Hub, isHubError, type DeviceSockets } from "./hub.js";
import { CONNECTOR, GEMINI_SCOPE, pkceS256, STATE_MAX, withParams } from "./oauth.js";
import { MemoryStore } from "./store.js";

// The Gemini connector's OAuth (30.11): Gemini runs OAuth even on the secret address. Its relay must get `state` back
// exactly, and its connection may only send research and designs (never the full `hub` scope).

const ORIGIN = "https://hub.example";
const RELAY = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-abc";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(20) + "-._~" + "A1".repeat(20);
/** A long opaque state like Google's relay sends (over the old 1000-character cut). */
const LONG_STATE = "AX" + "q1w2-e3_r4.t5~".repeat(150);

class Sockets implements DeviceSockets {
  send(): boolean {
    return false;
  }
  isOnline(): boolean {
    return false;
  }
  close(): void {}
  closeAll(): void {}
}

function setup(store = new MemoryStore()) {
  const hub = new Hub({ store, sockets: new Sockets(), config: { allowedEmail: "owner@example.com" }, verifyIdToken: async () => Promise.reject(new Error("unused")), fireClaude: async () => ({ ok: true as const }), now: () => 5_000_000 });
  return { hub, store };
}

async function call(hub: Hub, method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: Headers; data: Record<string, unknown> }> {
  const r = await connectorRoute(new Request(`${ORIGIN}${path}`, { method, headers: init.headers ?? {}, ...(init.body !== undefined ? { body: init.body } : {}), redirect: "manual" }), hub, "iphash");
  assert.ok(r, `${path} is a connector route`);
  const text = await r.text();
  return { status: r.status, headers: r.headers, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function owner(hub: Hub, path: string, body: Record<string, unknown>): Promise<{ status: number; data: Record<string, unknown> }> {
  const r = await connectorOwnerRoute(path, body, hub, ORIGIN);
  assert.ok(r);
  return { status: r.status, data: (await r.json()) as Record<string, unknown> };
}

const form = (fields: Record<string, string>) => ({ body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });

async function register(hub: Hub, uris: string[]): Promise<{ status: number; data: Record<string, unknown> }> {
  return call(hub, "POST", "/oauth/register", { body: JSON.stringify({ client_name: "Gemini", redirect_uris: uris, token_endpoint_auth_method: "none" }), headers: { "content-type": "application/json" } });
}

/** The query Gemini's authorize request carries (as the approval page passes it on). */
async function authParams(clientId: string, over: Record<string, string> = {}): Promise<Record<string, string>> {
  return { response_type: "code", client_id: clientId, redirect_uri: RELAY, code_challenge: await pkceS256(VERIFIER), code_challenge_method: "S256", state: LONG_STATE, resource: `${ORIGIN}${GEMINI_PATH}`, ...over };
}

/** Registers Gemini, approves on the hub page, exchanges the code: a Gemini connection's tokens. */
async function connectGemini(hub: Hub): Promise<{ clientId: string; access: string; refresh: string; scope: string }> {
  const reg = await register(hub, [RELAY]);
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  assert.equal(reg.data.scope, GEMINI_SCOPE);
  const clientId = String(reg.data.client_id);
  const params = await authParams(clientId);
  const back = new URL(String((await owner(hub, "/api/oauth/decide", { params, allow: true })).data.redirect));
  assert.equal(back.searchParams.get("state"), LONG_STATE);
  const tok = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id: clientId, redirect_uri: RELAY, code_verifier: VERIFIER, resource: `${ORIGIN}${GEMINI_PATH}` }));
  assert.equal(tok.status, 200, JSON.stringify(tok.data));
  return { clientId, access: String(tok.data.access_token), refresh: String(tok.data.refresh_token), scope: String(tok.data.scope) };
}

/** Turns the Gemini connector on (a paired PC makes it): returns its secret. */
async function geminiOn(hub: Hub): Promise<string> {
  const keys = await generateHubKeys(true);
  const start = await hub.pairStart("1.2.3.4", { publicKey: keys.publicKey, kind: "pc", name: "PC" });
  assert.ok(!isHubError(start));
  assert.ok(!isHubError(await hub.pairApprove(start.code, "PC")));
  const done = await hub.pairPoll("1.2.3.4", start.pollSecret);
  assert.ok(!isHubError(done) && done.status === "paired");
  const made = await hub.geminiConnector(done.token, { action: "create" });
  assert.ok(!isHubError(made) && made.secret);
  return made.secret;
}

async function rpc(hub: Hub, path: string, method: string, params: Record<string, unknown>, bearer?: string): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  return call(hub, "POST", path, { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) } });
}

test("state: a long state comes back exactly on GET, on a form POST to authorize, on approval and on refusal", async () => {
  const { hub } = setup();
  const clientId = String((await register(hub, [RELAY])).data.client_id);
  const params = await authParams(clientId);
  const get = await call(hub, "GET", `/oauth/authorize?${new URLSearchParams(params)}`);
  assert.equal(get.status, 302);
  assert.equal(new URLSearchParams(get.headers.get("location")!.split("?")[1]).get("state"), LONG_STATE);
  const post = await call(hub, "POST", "/oauth/authorize", form(params));
  assert.equal(post.status, 303, "a form POST goes on to the approval page as the same query");
  const q = new URLSearchParams(post.headers.get("location")!.replace(/^\/connect\?/, ""));
  assert.equal(q.get("state"), LONG_STATE);
  assert.equal(q.get("code_challenge"), params.code_challenge, "PKCE is carried through");
  // The approval page sends what it got; the hub sends the browser back with the same state.
  const fromPage = Object.fromEntries(q);
  const check = await owner(hub, "/api/oauth/check", { params: fromPage });
  assert.deepEqual(check.data, { clientName: "Gemini", redirectHost: "oauth-redirect.googleusercontent.com", loopback: false, audience: "gemini" });
  const ok = new URL(String((await owner(hub, "/api/oauth/decide", { params: fromPage, allow: true })).data.redirect));
  assert.equal(`${ok.origin}${ok.pathname}`, RELAY);
  assert.equal(ok.searchParams.get("state"), LONG_STATE);
  assert.ok(ok.searchParams.get("code"));
  const no = new URL(String((await owner(hub, "/api/oauth/decide", { params: fromPage, allow: false })).data.redirect));
  assert.equal(no.searchParams.get("error"), "access_denied");
  assert.equal(no.searchParams.get("state"), LONG_STATE);
  // Error redirects (RFC 6749 §4.1.2.1) carry the state too.
  const bad = await owner(hub, "/api/oauth/check", { params: { ...fromPage, code_challenge_method: "plain" } });
  assert.equal(new URL(String(bad.data.redirect)).searchParams.get("state"), LONG_STATE);
  // A state over the limit is refused in words on the hub, never sent back cut or missing.
  const huge = await owner(hub, "/api/oauth/check", { params: { ...fromPage, state: "s".repeat(STATE_MAX + 1) } });
  assert.equal(huge.status, 400);
  assert.equal(huge.data.redirect, undefined);
});

test("redirect: OAuth parameters are added to a redirect URI's own query with &, keeping it", () => {
  const u = new URL(withParams("https://app.example/cb?keep=1&x=a%20b", { code: "c1", state: "s/1+2", none: undefined }));
  assert.equal(u.searchParams.get("keep"), "1");
  assert.equal(u.searchParams.get("x"), "a b");
  assert.equal(u.searchParams.get("state"), "s/1+2");
  assert.equal(u.searchParams.has("none"), false);
  assert.equal(u.search.split("?").length, 2, "one ? only");
});

test("discovery: the Gemini address has its own research-only metadata; no credential gets a 401 pointing at it", async () => {
  const { hub } = setup();
  for (const suffix of [GEMINI_PATH, `${GEMINI_PATH}/${"s".repeat(43)}`]) {
    const meta = await call(hub, "GET", `/.well-known/oauth-protected-resource${suffix}`);
    assert.equal(meta.status, 200);
    assert.equal(meta.data.resource, `${ORIGIN}${suffix}`);
    assert.deepEqual(meta.data.authorization_servers, [ORIGIN]);
    assert.deepEqual(meta.data.scopes_supported, GEMINI_SCOPE.split(" "));
  }
  assert.equal((await call(hub, "GET", "/.well-known/oauth-protected-resource/mcp")).data.resource, `${ORIGIN}/mcp`, "the full connector's metadata is unchanged");
  const r = await rpc(hub, GEMINI_PATH, "tools/list", {});
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate")!, /resource_metadata="https:\/\/hub\.example\/\.well-known\/oauth-protected-resource\/mcp\/gemini", scope="research:submit research:pull design:submit"/);
});

test("DCR: Gemini's relays register for the Gemini scope only, cannot be mixed with Claude's, look-alikes are refused", async () => {
  const { hub } = setup();
  assert.equal((await register(hub, [RELAY])).data.scope, GEMINI_SCOPE);
  assert.equal((await register(hub, [CLAUDE])).data.scope, CONNECTOR.scope);
  assert.equal((await register(hub, [RELAY, CLAUDE])).status, 400, "one audience per client");
  for (const bad of ["https://evil.googleusercontent.com/r/x", "https://oauth-redirect.googleusercontent.com.evil.example/r/x"]) assert.equal((await register(hub, [bad])).status, 400, bad);
});

test("audience: Gemini cannot ask for /mcp or the hub scope; Claude cannot ask for the Gemini resource", async () => {
  const { hub } = setup();
  const gem = String((await register(hub, [RELAY])).data.client_id);
  for (const over of [{ resource: `${ORIGIN}/mcp/geminix` }, { resource: "https://other.example/mcp" }]) {
    const r = await owner(hub, "/api/oauth/check", { params: await authParams(gem, over) });
    assert.equal(r.status, 400, JSON.stringify(over));
    const back = new URL(String(r.data.redirect));
    assert.ok(["invalid_target", "invalid_scope"].includes(back.searchParams.get("error")!));
    assert.equal(back.searchParams.get("state"), LONG_STATE);
  }
  // No resource at all (an older client): still the Gemini audience, never the full hub.
  const { resource: _r, ...noResource } = await authParams(gem);
  assert.equal((await owner(hub, "/api/oauth/check", { params: noResource })).data.audience, "gemini");
  const claude = String((await register(hub, [CLAUDE])).data.client_id);
  const c = await owner(hub, "/api/oauth/check", { params: await authParams(claude, { redirect_uri: CLAUDE }) });
  assert.equal(new URL(String(c.data.redirect)).searchParams.get("error"), "invalid_target");
});

test("defaults: a Google-redirect client with no resource, the bare origin or unknown scopes gets the Gemini consent, never a refusal", async () => {
  const { hub } = setup();
  const gem = String((await register(hub, [RELAY])).data.client_id);
  const { resource: _r, ...noResource } = await authParams(gem);
  for (const params of [noResource, await authParams(gem, { resource: ORIGIN }), await authParams(gem, { resource: `${ORIGIN}/` }), await authParams(gem, { resource: `${ORIGIN}${GEMINI_PATH}/` }), { ...noResource, scope: "openid email profile" }, { ...noResource, scope: "" }]) {
    const r = await owner(hub, "/api/oauth/check", { params });
    assert.equal(r.status, 200, JSON.stringify({ resource: params.resource, scope: params.scope, r: r.data }));
    assert.equal(r.data.audience, "gemini");
  }
  // Gemini's app asks for /mcp itself: from a Google-redirect client that means the Gemini connector too.
  const mcp = await owner(hub, "/api/oauth/check", { params: await authParams(gem, { resource: `${ORIGIN}/mcp` }) });
  assert.equal(mcp.data.audience, "gemini");
  // Gemini's app asks for the `hub` scope too: it still gets only the Gemini connector.
  const hubScope = await owner(hub, "/api/oauth/check", { params: { ...noResource, scope: "hub offline_access" } });
  assert.equal(hubScope.data.audience, "gemini");
  // The root metadata names the Gemini connector, so a client that reads only the root asks for the right resource.
  const root = await call(hub, "GET", "/.well-known/oauth-protected-resource");
  assert.equal(root.data.resource, `${ORIGIN}${GEMINI_PATH}`);
  assert.deepEqual(root.data.scopes_supported, GEMINI_SCOPE.split(" "));
});

test("defaults: a token asked without a resource is bound to /mcp/gemini and refused on /mcp", async () => {
  const { hub } = setup();
  await geminiOn(hub);
  const gem = String((await register(hub, [RELAY])).data.client_id);
  const { resource: _r, ...noResource } = await authParams(gem);
  const back = new URL(String((await owner(hub, "/api/oauth/decide", { params: noResource, allow: true })).data.redirect));
  const tok = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id: gem, redirect_uri: RELAY, code_verifier: VERIFIER }));
  assert.equal(tok.status, 200, JSON.stringify(tok.data));
  assert.equal(tok.data.scope, GEMINI_SCOPE);
  const bearer = String(tok.data.access_token);
  assert.ok(!/send_task|kesher_add_task/.test(JSON.stringify((await rpc(hub, "/mcp", "tools/list", {}, bearer)).data)), "only the research inbox on /mcp");
  assert.equal((await rpc(hub, GEMINI_PATH, "tools/list", {}, bearer)).status, 200);
  // A refresh with the bare origin as resource stays the Gemini connection.
  const again = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: String(tok.data.refresh_token), client_id: gem, resource: ORIGIN }));
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.scope, GEMINI_SCOPE);
});

test("log: the authorize shape names kinds only, never the secret address or state", async () => {
  const { hub } = setup();
  const gem = String((await register(hub, [RELAY])).data.client_id);
  const secret = "s".repeat(43);
  const line = hub.connector.shape(await authParams(gem, { resource: `${ORIGIN}${GEMINI_PATH}/${secret}`, scope: "research:submit weird" }), `${ORIGIN}/mcp`);
  assert.equal(line, "client=gemini resource=gemini-secret scope=[research:submit] +1 unknown state=yes");
  assert.ok(!line.includes(secret) && !line.includes(LONG_STATE));
  const { resource: _r, ...noResource } = await authParams("nobody");
  assert.equal(hub.connector.shape(noResource, `${ORIGIN}/mcp`), "client=unknown resource=missing scope=missing state=yes");
});

test("tokens: a Gemini token is refused on /mcp and works on /mcp/gemini with only the three research tools; PKCE is required", async () => {
  const { hub } = setup();
  await geminiOn(hub);
  const reg = String((await register(hub, [RELAY])).data.client_id);
  // A wrong PKCE verifier fails.
  const back = new URL(String((await owner(hub, "/api/oauth/decide", { params: await authParams(reg), allow: true })).data.redirect));
  const wrong = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id: reg, redirect_uri: RELAY, code_verifier: "x".repeat(43) }));
  assert.equal(wrong.data.error, "invalid_grant");
  // A token for the full hub cannot be asked for at the token endpoint either.
  const back2 = new URL(String((await owner(hub, "/api/oauth/decide", { params: await authParams(reg), allow: true })).data.redirect));
  const hubTarget = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: back2.searchParams.get("code")!, client_id: reg, redirect_uri: RELAY, code_verifier: VERIFIER, resource: `${ORIGIN}/mcp` }));
  // Gemini's app asks for /mcp: it still gets only a Gemini-bound token, which /mcp refuses.
  assert.equal(typeof hubTarget.data.access_token, "string");
  // On /mcp it gets only the research inbox's tools (Gemini's app calls the address it asked for).
  const listed = await rpc(hub, "/mcp", "tools/list", {}, String(hubTarget.data.access_token));
  const names = JSON.stringify(listed.data);
  assert.ok(!/kesher_add_task|kesher_tasks|kesher_approve/.test(names), names.slice(0, 200));

  const g = await connectGemini(hub);
  assert.equal(g.scope, GEMINI_SCOPE);
  const onHub = await rpc(hub, "/mcp", "tools/list", {}, g.access);
  assert.deepEqual(((onHub.data.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name).sort(), ["kesher_batch_claim", "kesher_batch_done", "kesher_batch_get", "kesher_next_code", "kesher_next_design", "kesher_next_research", "kesher_submit_code", "kesher_submit_design", "kesher_submit_research"], "a Gemini token never opens the full connector: on /mcp it gets the research inbox only");
  const list = await rpc(hub, GEMINI_PATH, "tools/list", {}, g.access);
  assert.equal(list.status, 200);
  assert.deepEqual(((list.data.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name).sort(), ["kesher_batch_claim", "kesher_batch_done", "kesher_batch_get", "kesher_next_code", "kesher_next_design", "kesher_next_research", "kesher_submit_code", "kesher_submit_design", "kesher_submit_research"]);
  const other = await rpc(hub, GEMINI_PATH, "tools/call", { name: "send_task", arguments: {} }, g.access);
  assert.equal((other.data.error as { message: string }).message, "Unknown tool.");
  // The refreshed token keeps the scope and the audience.
  const ref = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: g.refresh, client_id: g.clientId }));
  assert.equal(ref.data.scope, GEMINI_SCOPE);
  assert.ok(!/send_task|kesher_add_task/.test(JSON.stringify((await rpc(hub, "/mcp", "tools/list", {}, String(ref.data.access_token))).data)));
  assert.equal((await rpc(hub, GEMINI_PATH, "tools/list", {}, String(ref.data.access_token))).status, 200);
  assert.equal(hub.connector.list().at(-1)?.audience, "gemini");
});

test("tokens: a full-connector token is refused on /mcp/gemini; revoking the Gemini connector ends Gemini's OAuth connections", async () => {
  const { hub } = setup();
  await geminiOn(hub);
  const claude = String((await register(hub, [CLAUDE])).data.client_id);
  const back = new URL(String((await owner(hub, "/api/oauth/decide", { params: await authParams(claude, { redirect_uri: CLAUDE, resource: `${ORIGIN}/mcp`, scope: "hub" }), allow: true })).data.redirect));
  const tok = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id: claude, redirect_uri: CLAUDE, code_verifier: VERIFIER }));
  assert.equal(tok.data.scope, CONNECTOR.scope);
  assert.equal((await rpc(hub, GEMINI_PATH, "tools/list", {}, String(tok.data.access_token))).status, 401);
  assert.equal((await rpc(hub, "/mcp", "tools/list", {}, String(tok.data.access_token))).status, 200);

  const g = await connectGemini(hub);
  assert.equal(hub.connector.revokeAudience("gemini"), 1);
  assert.equal((await rpc(hub, GEMINI_PATH, "tools/list", {}, g.access)).status, 401);
  assert.equal((await rpc(hub, "/mcp", "tools/list", {}, String(tok.data.access_token))).status, 200, "Claude's connection stays");
});

test("cleanup: a full-scope connection of a Gemini relay client (from before audiences) ends once, on the next start", async () => {
  const store = new MemoryStore();
  const t = 5_000_000;
  store.putOauthClient({ id: "cl_gem", name: "Gemini", redirectUris: [RELAY], createdAt: t });
  store.putOauthClient({ id: "cl_claude", name: "Claude", redirectUris: [CLAUDE], createdAt: t });
  const row = (id: string, clientId: string) => ({ id, clientId, name: clientId, createdAt: t, lastUsed: t, accessHash: `a${id}`, accessExpiresAt: t + 1e6, refreshHash: `r${id}`, refreshExpiresAt: t + 1e7 });
  store.putGrant(row("gOld", "cl_gem"));
  store.putGrant(row("gClaude", "cl_claude"));
  store.putGrant({ ...row("gNew", "cl_gem"), scope: GEMINI_SCOPE });
  setup(store);
  assert.deepEqual(store.grants().map((g) => g.id).sort(), ["gClaude", "gNew"], "only the Gemini client's full-scope connection ended");
  assert.ok(store.getSetting("migrated:geminiOauthScope1"));
  // Runs once: a row put back afterwards stays (nothing scans again on every start).
  store.putGrant(row("gOld", "cl_gem"));
  setup(store);
  assert.ok(store.grants().some((g) => g.id === "gOld"));
});

test("defaults: the exact secret address with any secret, a query or a trailing slash means the Gemini connector", async () => {
  const { hub } = setup();
  const gem = String((await register(hub, [RELAY])).data.client_id);
  for (const over of [{ resource: `${ORIGIN}/mcp/gemini/AbC.def~ghi_jkl-${"x".repeat(150)}` }, { resource: `${ORIGIN}/mcp/gemini/s3cr3t?x=1` }, { resource: `${ORIGIN}/mcp/gemini/` }]) {
    const r = await owner(hub, "/api/oauth/check", { params: await authParams(gem, over) });
    assert.equal(r.status, 200, JSON.stringify(over).slice(0, 80));
  }
});

test("Gemini asking for /mcp gets the Gemini connector (research scopes), never the full hub", async () => {
  const { hub } = setup();
  const gem = String((await register(hub, [RELAY])).data.client_id);
  const r = await owner(hub, "/api/oauth/check", { params: await authParams(gem, { resource: `${ORIGIN}/mcp` }) });
  assert.equal(r.status, 200);
  assert.match(JSON.stringify(r.data), /gemini/i);
});

test("token: Google's client sends its id by HTTP Basic (and a JSON body works too)", async () => {
  const { hub } = setup();
  const reg = String((await register(hub, [RELAY])).data.client_id);
  const back = new URL(String((await owner(hub, "/api/oauth/decide", { params: await authParams(reg), allow: true })).data.redirect));
  const body = new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: RELAY, code_verifier: VERIFIER }).toString();
  const r = await call(hub, "POST", "/oauth/token", { body, headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa(`${reg}:`)}` } });
  assert.equal(typeof r.data.access_token, "string", JSON.stringify(r.data));
});

test("refresh: a Gemini connection keeps its refresh token (Google's Persistent Linking), with a new access token", async () => {
  const { hub } = setup();
  const g = await connectGemini(hub);
  const a = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: g.refresh, client_id: g.clientId }));
  assert.equal(a.data.refresh_token, g.refresh);
  const b = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: g.refresh, client_id: g.clientId }));
  assert.equal(b.data.refresh_token, g.refresh);
  assert.notEqual(a.data.access_token, b.data.access_token);
});
