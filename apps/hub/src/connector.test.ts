import { test } from "node:test";
import assert from "node:assert/strict";
import { generateHubKeys, openEnvelope, sealMessage, type HubFrame, type HubKeyPair, type SealedEnvelope } from "../../../packages/shared/src/hub.js";
import { connectorOwnerRoute, connectorRoute } from "./connector.js";
import { Hub, isHubError, type DeviceSockets } from "./hub.js";
import { MCP_TOOLS, toolDirectory } from "./mcp.js";
import { allowedRedirect, CONNECTOR, pkceS256, redirectMatches } from "./oauth.js";
import { MemoryStore } from "./store.js";

const ORIGIN = "https://hub.example";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(20) + "-._~" + "A1".repeat(20);

/** Sockets in memory: which devices are on, and every frame each got. */
class FakeSockets implements DeviceSockets {
  on = new Set<string>();
  got = new Map<string, HubFrame[]>();
  /** Called after each frame a device gets (a fake PC answers from here). */
  onSend?: (id: string, f: HubFrame) => void;
  send(id: string, f: HubFrame): boolean {
    if (!this.on.has(id)) return false;
    this.got.set(id, [...(this.got.get(id) ?? []), f]);
    this.onSend?.(id, f);
    return true;
  }
  isOnline(id: string): boolean {
    return this.on.has(id);
  }
  close(id: string): void {
    this.on.delete(id);
  }
  closeAll(): void {
    this.on.clear();
  }
}

function setup() {
  let now = 5_000_000;
  const store = new MemoryStore();
  const sockets = new FakeSockets();
  const hub = new Hub({ store, sockets, config: { allowedEmail: "owner@example.com" }, verifyIdToken: async () => Promise.reject(new Error("unused")), fireClaude: async () => ({ ok: true as const }), now: () => now });
  return { hub, store, sockets, tick: (ms: number) => (now += ms) };
}

async function pair(hub: Hub, kind: "pc" | "phone", name: string): Promise<{ id: string; keys: HubKeyPair; hubKey: string }> {
  const keys = await generateHubKeys(true);
  const start = await hub.pairStart("1.2.3.4", { publicKey: keys.publicKey, kind, name });
  assert.ok(!isHubError(start));
  assert.ok(!isHubError(await hub.pairApprove(start.code, name)));
  const done = await hub.pairPoll("1.2.3.4", start.pollSecret);
  assert.ok(!isHubError(done) && done.status === "paired");
  return { id: done.deviceId, keys, hubKey: done.hubKey };
}

/** One request to the connector's open routes. */
async function call(hub: Hub, method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: Headers; data: Record<string, unknown> }> {
  const r = await connectorRoute(new Request(`${ORIGIN}${path}`, { method, headers: init.headers ?? {}, ...(init.body !== undefined ? { body: init.body } : {}) }), hub, "iphash");
  assert.ok(r, `${path} is a connector route`);
  const text = await r.text();
  return { status: r.status, headers: r.headers, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** A signed-in owner route (the object checked the session already). */
async function owner(hub: Hub, path: string, body: Record<string, unknown>): Promise<{ status: number; data: Record<string, unknown> }> {
  const r = await connectorOwnerRoute(path, body, hub, ORIGIN);
  assert.ok(r);
  return { status: r.status, data: (await r.json()) as Record<string, unknown> };
}

const form = (fields: Record<string, string>) => ({ body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });

/** Register, approve as the owner, exchange the code: a connection's tokens. */
async function connect(hub: Hub): Promise<{ clientId: string; access: string; refresh: string }> {
  const reg = await call(hub, "POST", "/oauth/register", { body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }), headers: { "content-type": "application/json" } });
  assert.equal(reg.status, 201);
  const clientId = String(reg.data.client_id);
  const params = { response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: await pkceS256(VERIFIER), code_challenge_method: "S256", state: "st1", scope: "hub offline_access", resource: `${ORIGIN}/mcp` };
  const auth = await call(hub, "GET", `/oauth/authorize?${new URLSearchParams(params)}`);
  assert.equal(auth.status, 302);
  assert.equal(auth.headers.get("location"), `/connect?${new URLSearchParams(params)}`);
  const check = await owner(hub, "/api/oauth/check", { params });
  assert.deepEqual(check.data, { clientName: "Claude", redirectHost: "claude.ai", loopback: false, audience: "hub" });
  const decide = await owner(hub, "/api/oauth/decide", { params, allow: true });
  const back = new URL(String(decide.data.redirect));
  assert.equal(`${back.origin}${back.pathname}`, CALLBACK);
  assert.equal(back.searchParams.get("state"), "st1");
  assert.equal(back.searchParams.get("iss"), ORIGIN);
  const code = back.searchParams.get("code")!;
  const wrong = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: "x".repeat(43) }));
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.error, "invalid_grant", "a wrong PKCE verifier fails (and uses the code up)");
  // A fresh code, the right verifier.
  const again = new URL(String((await owner(hub, "/api/oauth/decide", { params, allow: true })).data.redirect)).searchParams.get("code")!;
  const tok = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: again, client_id: clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER }));
  assert.equal(tok.status, 200, JSON.stringify(tok.data));
  assert.equal(tok.data.token_type, "Bearer");
  assert.equal(tok.data.expires_in, CONNECTOR.access / 1000);
  const reuse = await call(hub, "POST", "/oauth/token", form({ grant_type: "authorization_code", code: again, client_id: clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER }));
  assert.equal(reuse.data.error, "invalid_grant", "a code works once");
  return { clientId, access: String(tok.data.access_token), refresh: String(tok.data.refresh_token) };
}

/** One JSON-RPC call to /mcp. */
async function rpc(hub: Hub, access: string, method: string, params: Record<string, unknown> = {}): Promise<{ status: number; data: Record<string, unknown> }> {
  const r = await call(hub, "POST", "/mcp", { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json, text/event-stream" } });
  return { status: r.status, data: r.data };
}

async function tool(hub: Hub, access: string, name: string, args: Record<string, unknown> = {}): Promise<{ data: Record<string, unknown>; isError: boolean; text: string }> {
  const r = await rpc(hub, access, "tools/call", { name, arguments: args });
  assert.equal(r.status, 200);
  const result = r.data.result as { structuredContent?: Record<string, unknown>; isError?: boolean; content: Array<{ text: string }> };
  return { data: result.structuredContent ?? {}, isError: result.isError === true, text: result.content[0]!.text };
}

test("discovery: protected resource and authorization server metadata; /mcp without a token asks to sign in", async () => {
  const { hub } = setup();
  const prm = await call(hub, "GET", "/.well-known/oauth-protected-resource/mcp");
  assert.equal(prm.data.resource, `${ORIGIN}/mcp`);
  assert.deepEqual(prm.data.authorization_servers, [ORIGIN]);
  // The root metadata is the Gemini connector's (Gemini's app reads the root; Claude follows the /mcp path form).
  assert.equal((await call(hub, "GET", "/.well-known/oauth-protected-resource")).data.resource, `${ORIGIN}/mcp/gemini`);
  const as = await call(hub, "GET", "/.well-known/oauth-authorization-server");
  assert.equal(as.data.issuer, ORIGIN);
  assert.deepEqual(as.data.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(as.data.token_endpoint_auth_methods_supported, ["none", "client_secret_basic", "client_secret_post"]);
  assert.equal(as.data.registration_endpoint, `${ORIGIN}/oauth/register`);
  const r = await call(hub, "POST", "/mcp", { body: "{}" });
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") ?? "", /^Bearer resource_metadata="https:\/\/hub\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
  const forged = await call(hub, "POST", "/mcp", { body: "{}", headers: { authorization: "Bearer kc_forged" } });
  assert.equal(forged.status, 401);
  assert.match(forged.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
  assert.equal(await connectorRoute(new Request(`${ORIGIN}/api/state`), hub, "x"), undefined, "other paths are not the connector's");
});

test("registration: Gemini's relays and Gemini CLI's loopback are allowed, look-alikes are not", () => {
  for (const ok of ["https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-abc_hub", "https://oauth-redirect-sandbox.googleusercontent.com/a/x1", "https://oauth-redirect-test.googleusercontent.com/r/y", "http://localhost:7777/oauth/callback"]) assert.ok(allowedRedirect(ok), ok);
  for (const bad of ["http://oauth-redirect.googleusercontent.com/r/x", "https://oauth-redirect.googleusercontent.com/x/y", "https://oauth-redirect.googleusercontent.com/r/x?next=evil", "https://oauth-redirect.googleusercontent.com.evil.example/r/x", "https://evil.googleusercontent.com/r/x", "https://oauth-redirect.googleusercontent.com:8443/r/x", "https://oauth-redirect.googleusercontent.com/r/x/../y"]) assert.equal(allowedRedirect(bad), false, bad);
  assert.ok(redirectMatches(["http://localhost/oauth/callback"], "http://localhost:7777/oauth/callback"));
  assert.equal(redirectMatches(["http://localhost/callback"], "http://localhost:7777/oauth/callback"), false, "loopback path must match");
});

test("registration: only Claude's callback or Claude Code's loopback; public clients only", async () => {
  const { hub } = setup();
  assert.ok(allowedRedirect(CALLBACK) && allowedRedirect("http://localhost:3118/callback") && allowedRedirect("http://127.0.0.1/callback"));
  for (const bad of ["https://evil.example/cb", "http://localhost:1/other", "https://claude.ai/api/mcp/auth_callback?x=1", "http://10.0.0.1/callback", "javascript:alert(1)"]) assert.equal(allowedRedirect(bad), false, bad);
  assert.ok(redirectMatches(["http://localhost/callback"], "http://localhost:4000/callback"), "loopback matches on any port");
  assert.equal(redirectMatches(["http://localhost/callback"], "http://127.0.0.1:4000/callback"), false);
  const reg = (body: unknown) => call(hub, "POST", "/oauth/register", { body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  assert.equal((await reg({ redirect_uris: ["https://evil.example/cb"] })).data.error, "invalid_redirect_uri");
  const basic = await reg({ redirect_uris: [CALLBACK], token_endpoint_auth_method: "client_secret_basic" });
  assert.equal(basic.data.token_endpoint_auth_method, "none", "still a public client (PKCE)");
  assert.equal((await reg({ redirect_uris: [CALLBACK], token_endpoint_auth_method: "private_key_jwt" })).status, 400);
  assert.equal((await reg({ redirect_uris: [CALLBACK], grant_types: ["client_credentials"] })).status, 400);
  const ok = await reg({ client_name: "Claude\u0007 Code", redirect_uris: ["http://localhost/callback"] });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.client_name, "Claude Code", "control characters are dropped from the name");
  assert.equal(ok.data.token_endpoint_auth_method, "none");
});

test("registration: a full client table makes room from unused registrations older than ten minutes (scan 169)", () => {
  const { hub, store, tick } = setup();
  for (let i = 0; i < CONNECTOR.maxClients; i++) assert.ok(!("error" in hub.connector.register({ redirect_uris: [CALLBACK] })));
  const full = hub.connector.register({ redirect_uris: [CALLBACK] });
  assert.ok("error" in full && full.status === 429, "fresh registrations are kept while an approval may be under way");
  tick(CONNECTOR.clientFresh + 1);
  const ok = hub.connector.register({ redirect_uris: [CALLBACK] });
  assert.ok(!("error" in ok), "old unused ones made room");
  assert.equal(store.oauthClientCount(), 1);
});

test("authorization: unknown clients and foreign redirects are shown on the hub, never redirected; refusing sends access_denied", async () => {
  const { hub } = setup();
  const challenge = await pkceS256(VERIFIER);
  const unknown = await owner(hub, "/api/oauth/check", { params: { client_id: "cl_nope", redirect_uri: CALLBACK } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.redirect, undefined);
  const reg = await call(hub, "POST", "/oauth/register", { body: JSON.stringify({ redirect_uris: [CALLBACK] }), headers: { "content-type": "application/json" } });
  const client_id = String(reg.data.client_id);
  const foreign = await owner(hub, "/api/oauth/check", { params: { client_id, redirect_uri: "https://evil.example/cb", response_type: "code", code_challenge: challenge, code_challenge_method: "S256" } });
  assert.equal(foreign.data.redirect, undefined, "never sent to an address the client did not register");
  const noPkce = await owner(hub, "/api/oauth/check", { params: { client_id, redirect_uri: CALLBACK, response_type: "code", code_challenge_method: "plain", code_challenge: challenge } });
  assert.match(String(noPkce.data.redirect), /error=invalid_request/);
  const otherResource = await owner(hub, "/api/oauth/check", { params: { client_id, redirect_uri: CALLBACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource: "https://other.example/mcp" } });
  assert.match(String(otherResource.data.redirect), /error=invalid_target/);
  const badScope = await owner(hub, "/api/oauth/check", { params: { client_id, redirect_uri: CALLBACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", scope: "hub admin" } });
  assert.match(String(badScope.data.redirect), /error=invalid_scope/);
  const deny = await owner(hub, "/api/oauth/decide", { params: { client_id, redirect_uri: CALLBACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s" }, allow: false });
  const u = new URL(String(deny.data.redirect));
  assert.equal(u.searchParams.get("error"), "access_denied");
  assert.equal(u.searchParams.get("code"), null);
});

test("tokens: the code flow gives a working access token; refresh rotates; an old refresh token ends the connection; access expires in an hour", async () => {
  const { hub, store, tick } = setup();
  const c = await connect(hub);
  assert.ok(c.access.startsWith("kc_") && c.refresh.startsWith("kr_"));
  assert.ok(!JSON.stringify(store.grants()).includes(c.access) && !JSON.stringify(store.grants()).includes(c.refresh), "only hashes are kept");
  assert.equal((await rpc(hub, c.access, "ping")).status, 200);
  const otherClient = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: "cl_other" }));
  assert.equal(otherClient.data.error, "invalid_grant");
  const r1 = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId }));
  assert.equal(r1.status, 200);
  const access2 = String(r1.data.access_token);
  assert.notEqual(String(r1.data.refresh_token), c.refresh, "the refresh token rotates");
  assert.equal((await rpc(hub, c.access, "ping")).status, 401, "the old access token stops");
  assert.equal((await rpc(hub, access2, "ping")).status, 200);
  tick(CONNECTOR.access + 1);
  assert.equal((await rpc(hub, access2, "ping")).status, 401, "an access token lives an hour");
  // The first refresh token comes back (stolen?): the whole connection ends.
  const reused = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId }));
  assert.equal(reused.data.error, "invalid_grant");
  assert.equal(store.grants().length, 0);
  const r2 = await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: String(r1.data.refresh_token), client_id: c.clientId }));
  assert.equal(r2.data.error, "invalid_grant", "the newest refresh token died with it");
  assert.ok(store.auditList(50).some((a) => a.action === "mcp-refresh-reused"));
  assert.equal((await call(hub, "POST", "/oauth/token", { body: "grant_type=password" })).status, 400, "form content type required");
  assert.equal((await call(hub, "POST", "/oauth/token", form({ grant_type: "client_credentials" }))).data.error, "unsupported_grant_type");
});

test("tokens: two refreshes with the same token at once give one new token pair, not two (scan 169)", async () => {
  const { hub, store } = setup();
  const c = await connect(hub);
  const body = form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId });
  const [a, b] = await Promise.all([call(hub, "POST", "/oauth/token", body), call(hub, "POST", "/oauth/token", body)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  const won = a.status === 200 ? a : b;
  assert.equal(store.grants().length, 1, "the connection lives on");
  assert.equal((await rpc(hub, String(won.data.access_token), "ping")).status, 200, "the answer that won is the live one");
});

test("tokens: of two refreshes at once, one that hashes after the other rotated does not end the connection; an old token sent twice at once does", async (t) => {
  const { hub, store } = setup();
  const c = await connect(hub);
  const body = form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId });
  // The second request's first hash is held until the first request answered (what a busy machine can do).
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let release = (): void => {};
  const held = new Promise<void>((r) => (release = r));
  let seen = 0;
  const mock = t.mock.method(crypto.subtle, "digest", async (...args: Parameters<typeof digest>) => {
    if (new TextDecoder().decode(args[1] as Uint8Array) === c.refresh && ++seen === 2) await held;
    return digest(...args);
  });
  const both = [call(hub, "POST", "/oauth/token", body), call(hub, "POST", "/oauth/token", body)];
  const first = await Promise.race(both);
  release();
  assert.deepEqual((await Promise.all(both)).map((r) => r.status).sort(), [200, 400]);
  assert.equal(first.status, 200);
  assert.equal(store.grants().length, 1, "the connection lives on");
  mock.mock.restore();
  // Now it is an old token: sent again, even twice at once, it ends the connection.
  await Promise.all([call(hub, "POST", "/oauth/token", body), call(hub, "POST", "/oauth/token", body)]);
  assert.equal(store.grants().length, 0);
});

test("/mcp: one caller is limited before any token lookup (scan 169)", async () => {
  const { hub } = setup();
  const bad = { body: "{}", headers: { authorization: "Bearer kc_wrong", "content-type": "application/json" } };
  for (let i = 0; i < 120; i++) assert.equal((await call(hub, "POST", "/mcp", bad)).status, 401);
  assert.equal((await call(hub, "POST", "/mcp", bad)).status, 429);
});

test("revocation: Connected apps lists the connection; Revoke and Disconnect-all stop its tokens at once", async () => {
  const { hub, tick } = setup();
  const c = await connect(hub);
  const list = (await hub.state()).connections;
  assert.equal(list.length, 1);
  assert.equal(list[0]!.name, "Claude");
  assert.ok(!JSON.stringify(list).includes("kc_"), "no token in the list");
  assert.equal((await owner(hub, `/api/connections/${list[0]!.id}/revoke`, {})).status, 200);
  assert.equal((await rpc(hub, c.access, "ping")).status, 401);
  assert.equal((await call(hub, "POST", "/oauth/token", form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId }))).data.error, "invalid_grant");
  assert.equal((await owner(hub, `/api/connections/${list[0]!.id}/revoke`, {})).status, 404);
  const c2 = await connect(hub);
  hub.killAll();
  assert.equal((await rpc(hub, c2.access, "ping")).status, 401);
  // At most a few connections: one more ends the oldest.
  for (let i = 0; i < CONNECTOR.maxGrants + 1; i++) {
    tick(60_000); // registration is rate limited per IP
    await connect(hub);
  }
  assert.equal((await hub.state()).connections.length, CONNECTOR.maxGrants);
});

test("kesher_tools: lists every tool with one line, filters by a word, asks no device", async () => {
  const all = toolDirectory(MCP_TOOLS);
  assert.equal(all.length, MCP_TOOLS.length);
  assert.ok(all.every((t) => t.summary.length > 0 && t.summary.length <= 160));
  const approv = toolDirectory(MCP_TOOLS, "APPROV").map((t) => t.name);
  assert.ok(approv.includes("kesher_approvals") && approv.includes("kesher_approve"));
  assert.ok(approv.length < MCP_TOOLS.length);
  assert.deepEqual(toolDirectory(MCP_TOOLS, "zzz-nothing"), []);
  const { hub } = setup();
  const { access } = await connect(hub);
  const res = (await rpc(hub, access, "tools/call", { name: "kesher_tools", arguments: { query: "quota" } })).data.result as { structuredContent: { tools: Array<{ name: string }> } };
  assert.ok(res.structuredContent.tools.some((t) => t.name === "kesher_quotas"));
  const none = (await rpc(hub, access, "tools/call", { name: "kesher_tools", arguments: { query: "zzz-nothing" } })).data.result as { structuredContent: { tools: unknown[]; note?: string } };
  assert.deepEqual(none.structuredContent.tools, []);
  assert.ok(none.structuredContent.note);
});

test("mcp: initialize, tools/list, notifications, bad requests, a foreign Origin", async () => {
  const { hub } = setup();
  const { access } = await connect(hub);
  const init = await rpc(hub, access, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1" } });
  const result = init.data.result as { protocolVersion: string; capabilities: { tools: unknown } };
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.ok(result.capabilities.tools);
  assert.equal(((await rpc(hub, access, "initialize", { protocolVersion: "1999-01-01" })).data.result as { protocolVersion: string }).protocolVersion, "2025-11-25");
  const tools = ((await rpc(hub, access, "tools/list")).data.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
  assert.deepEqual(tools, ["list_devices", "get_agent_status", "waiting_for_approval", "list_tasks", "send_task", "kesher_tasks", "kesher_add_design", "kesher_batch_items", "kesher_batch_plan", "kesher_add_research", "kesher_research_move", "kesher_cancel", "kesher_add_code", "kesher_task", "kesher_add_task", "kesher_task_batch", "kesher_task_action", "kesher_quick_large", "kesher_ask", "kesher_quotas", "kesher_usage_stop", "kesher_approvals", "kesher_approve", "kesher_jobs", "kesher_job", "kesher_agents", "kesher_night_report", "kesher_updates", "kesher_tools", "kesher_call"]);
  const writes = ["send_task", "kesher_add_task", "kesher_add_design", "kesher_add_research", "kesher_research_move", "kesher_cancel", "kesher_add_code", "kesher_task_batch", "kesher_task_action", "kesher_approve", "kesher_job", "kesher_updates", "kesher_quick_large", "kesher_usage_stop", "kesher_call"];
  assert.ok(MCP_TOOLS.filter((t) => !writes.includes(t.name)).every((t) => t.annotations.readOnlyHint));
  assert.ok(MCP_TOOLS.filter((t) => writes.includes(t.name)).every((t) => !t.annotations.readOnlyHint));
  const note = await call(hub, "POST", "/mcp", { body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), headers: { authorization: `Bearer ${access}` } });
  assert.equal(note.status, 202);
  const batch = await call(hub, "POST", "/mcp", { body: "[]", headers: { authorization: `Bearer ${access}` } });
  assert.equal(batch.status, 400);
  assert.equal(((await rpc(hub, access, "resources/subscribe")).data.error as { code: number }).code, -32601);
  assert.equal(((await rpc(hub, access, "tools/call", { name: "rm_rf" })).data.error as { code: number }).code, -32602);
  const foreign = await call(hub, "POST", "/mcp", { body: "{}", headers: { authorization: `Bearer ${access}`, origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
  const get = await call(hub, "GET", "/mcp", { headers: { authorization: `Bearer ${access}` } });
  assert.equal(get.status, 405);
});

test("tools: devices, agents, waiting count and tasks as metadata with a hub link; every call is in the activity log", async () => {
  const { hub, store, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  const phone = await pair(hub, "phone", "Pixel");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", version: "0.6.413", busy: true, optIn: { appear: true, acceptTasks: true, acceptAntigravity: true }, agents: [{ kind: "local-model", state: "busy", label: "Qwen 3 8B" }] }));
  const devs = await tool(hub, access, "list_devices");
  const desk = (devs.data.devices as Array<Record<string, unknown>>).find((d) => d.name === "Desk")!;
  assert.deepEqual(desk.accepts, { tasks: true, localModel: false, antigravity: true });
  assert.equal(desk.online, true);
  assert.ok(!devs.text.includes(pc.keys.publicKey), "no keys in the answer");
  assert.equal(devs.data.hubUrl, `${ORIGIN}/#devices`);
  const agents = await tool(hub, access, "get_agent_status", { device: "desk" });
  assert.deepEqual((agents.data.devices as Array<{ agents: unknown }>)[0]!.agents, [{ kind: "local-model", state: "busy", label: "Qwen 3 8B" }]);
  assert.equal((await tool(hub, access, "get_agent_status", { device: "nope" })).isError, true);
  // The PC's approvals snapshot reaches the phone; the hub keeps only the count it already sees in clear.
  const env = await sealMessage({ from: pc.id, to: phone.id, kind: "approvals" }, { type: "approvals", at: 1, items: [] }, pc.keys.privateKey, phone.keys.publicKey);
  env.waiting = 3;
  await hub.onFrame(pc.id, JSON.stringify({ t: "send", env }));
  const waiting = await tool(hub, access, "waiting_for_approval");
  assert.equal(waiting.data.total, 3);
  assert.match(String(waiting.data.note), /end-to-end encrypted/);
  const tasks = await tool(hub, access, "list_tasks");
  assert.deepEqual(tasks.data.queuedForPcs, [{ deviceId: pc.id, name: "Desk", tasks: 0, other: 0 }]);
  assert.equal(tasks.data.hubUrl, `${ORIGIN}/#tasks`);
  const log = store.auditList(100).map((a) => a.action);
  for (const t of ["list_devices", "get_agent_status", "waiting_for_approval", "list_tasks"]) assert.ok(log.includes(`mcp-${t}`), t);
  hub.setPaused(true);
  assert.equal((await tool(hub, access, "list_devices")).isError, true, "a paused hub answers nothing");
});

test("send_task: sealed by the hub to the PC that opted in, opened by the PC with the hub's key, never stored in plain form", async () => {
  const { hub, store, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  assert.match((await tool(hub, access, "send_task", { title: "Fix the build" })).text, /No PC takes/);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", busy: false, optIn: { appear: true, acceptTasks: true, acceptAntigravity: true }, agents: [] }));
  assert.match((await tool(hub, access, "send_task", { title: "Run it", executor: "pc-local" })).text, /No PC takes/, "local tasks need their own opt-in");
  assert.equal((await tool(hub, access, "send_task", { title: "x", executor: "shell" })).isError, true);
  assert.equal((await tool(hub, access, "send_task", { title: "x", spec: "y".repeat(8001) })).isError, true);
  const sent = await tool(hub, access, "send_task", { title: "Fix the build", spec: "pnpm -s typecheck fails in apps/hub", device: "Desk" });
  assert.equal(sent.isError, false, sent.text);
  assert.equal(sent.data.delivered, false, "the PC is off: queued");
  assert.equal(sent.data.waitsForRun, true);
  assert.ok(!JSON.stringify(store.auditList(100)).includes("Fix the build"), "no task text in the log");
  assert.ok(!(store.getSetting("connectorTasks") ?? "").includes("Fix the build"), "no task text kept");
  const listed = await tool(hub, access, "list_tasks");
  assert.equal((listed.data.sentByConnector as Array<{ takenByPc: boolean }>)[0]!.takenByPc, false);
  // The PC comes on, gets the envelope, opens it with the hub's key, acks it.
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  const deliver = (sockets.got.get(pc.id) ?? []).find((f): f is Extract<HubFrame, { t: "deliver" }> => f.t === "deliver")!;
  const envOut: SealedEnvelope = deliver.env;
  assert.equal(envOut.from, "hub");
  assert.ok(!envOut.ct.includes("Fix the build") && !Buffer.from(envOut.ct, "base64").toString("latin1").includes("Fix the build"), "sealed");
  const body = await openEnvelope(envOut, pc.keys.privateKey, pc.hubKey);
  assert.ok(body.type === "task" && body.title === "Fix the build" && body.executor === "pc-antigravity" && body.spec.startsWith("pnpm"));
  await hub.onFrame(pc.id, JSON.stringify({ t: "ack", id: envOut.id }));
  assert.equal((((await tool(hub, access, "list_tasks")).data.sentByConnector as Array<{ takenByPc: boolean }>)[0]!).takenByPc, true);
  // The PC's progress back "to the hub" is taken and dropped, unread and unrefused.
  const progress = await sealMessage({ from: pc.id, to: "hub", kind: "progress" }, { type: "progress", taskId: body.taskId, line: "On the board" }, pc.keys.privateKey, pc.hubKey);
  await hub.onFrame(pc.id, JSON.stringify({ t: "send", env: progress }));
  assert.ok(!(sockets.got.get(pc.id) ?? []).some((f) => f.t === "refused"));
  assert.equal(store.queueCount(), 0);
  assert.ok(store.auditList(100).some((a) => a.action === "mcp-send_task"));
});

// ---- the kesher_* tools: asked of the PC, sealed both ways (hub-connector.ts) ----

/** A fake PC on the connector's line: opens each query with the hub's key and answers with `reply` (or not at all). */
function fakePc(hub: Hub, sockets: FakeSockets, pc: { id: string; keys: HubKeyPair; hubKey: string }, reply: (q: Record<string, unknown>) => Record<string, unknown> | undefined) {
  const seen: Array<Record<string, unknown>> = [];
  sockets.onSend = (id, f) => {
    if (id !== pc.id || f.t !== "deliver" || f.env.kind !== "connector_query") return;
    void (async () => {
      const q = (await openEnvelope(f.env, pc.keys.privateKey, pc.hubKey)) as unknown as Record<string, unknown>;
      seen.push(q);
      const a = reply(q);
      if (!a) return;
      const env = await sealMessage({ from: pc.id, to: "hub", kind: "connector_answer" }, { type: "connector_answer", queryId: q.queryId, at: 1, ...a } as never, pc.keys.privateKey, pc.hubKey);
      await hub.onFrame(pc.id, JSON.stringify({ t: "send", env }));
    })();
  };
  return seen;
}

/** Everything the store holds except the activity log (which only gets `mcp-<tool>` rows). */
function storeDump(store: MemoryStore): string {
  return JSON.stringify(Object.entries(store).filter(([k]) => k !== "log").map(([k, v]) => [k, v instanceof Map ? [...v.entries()] : v]));
}

const SAMPLE_TASKS = [
  { taskId: "r-1", title: "Fix the hub page", state: "waiting-run", executor: "antigravity", queuePos: 1, estSteps: 20 },
  { taskId: "r-2", title: "Port the plugin", state: "running", executor: "local", steps: 4, estSteps: 12, model: "Qwen 3 8B" },
];

test("kesher_* tools: refused until the PC opts in; then asked sealed, answered sealed, and nothing is stored", async () => {
  const { hub, store, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", version: "0.6.497", busy: false, optIn: { appear: true }, agents: [] }));
  // Off: the hub says so before asking, and nothing goes to the PC.
  const off = await tool(hub, access, "kesher_tasks");
  assert.equal(off.isError, true);
  assert.match(off.text, /Claude connector may read and run/);
  assert.ok(!(sockets.got.get(pc.id) ?? []).some((f) => f.t === "deliver"), "no query while the opt-in is off");
  // On (the PC still checks it itself: a PC that answers "refused" is shown as an error).
  await hub.onFrame(pc.id, JSON.stringify({ t: "beat", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  let refuse = true;
  const seen = fakePc(hub, sockets, pc, (q) =>
    refuse ? { ok: false, text: "This PC does not let the Claude connector in." } : q.op === "tasks" ? { ok: true, tasks: SAMPLE_TASKS } : q.op === "action" ? { ok: true, text: "Started on the PC." } : { ok: true },
  );
  const before = storeDump(store);
  const refused = await tool(hub, access, "kesher_tasks", { filter: "open" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /does not let/);
  refuse = false;
  const listed = await tool(hub, access, "kesher_tasks", { filter: "open" });
  assert.equal(listed.isError, false, listed.text);
  assert.deepEqual((listed.data.tasks as unknown[]).length, 2);
  assert.equal(listed.data.pc, "Desk");
  assert.match(listed.text, /r-1 \[waiting-run\] Fix the hub page \(antigravity, #1 in line\)/);
  assert.equal(seen.at(-1)!.op, "tasks");
  assert.equal(seen.at(-1)!.filter, "open");
  const run = await tool(hub, access, "kesher_task_action", { taskId: "r-1", action: "run" });
  assert.equal(run.text, "Started on the PC.");
  assert.deepEqual({ op: seen.at(-1)!.op, action: seen.at(-1)!.action, taskId: seen.at(-1)!.taskId }, { op: "action", action: "run", taskId: "r-1" });
  // Token savers: a batch of actions in one call (one line each), and the summary view of the list.
  const batch = await tool(hub, access, "kesher_task_batch", { actions: [{ taskId: "r-1", action: "queue" }, { taskId: "r-2", action: "unqueue" }] });
  assert.equal(batch.isError, false, batch.text);
  assert.match(batch.text, /^All 2 done\.\nr-1 queue: ok/);
  assert.equal((await tool(hub, access, "kesher_task_batch", { actions: [] })).isError, true);
  assert.match((await tool(hub, access, "kesher_tasks", { summary: true })).text, /^2 tasks: /);
  // since: a point in the far future leaves nothing; a bad value is refused.
  assert.match((await tool(hub, access, "kesher_tasks", { since: 9_999_999_999_999 })).text, /^Changed since .*: 0 of 2 tasks\. now=\d+ .*\nNothing changed\.$/);
  assert.equal((await tool(hub, access, "kesher_tasks", { since: "soon" })).isError, true);
  // fields: only the chosen columns; an unknown name is refused with the valid list.
  assert.match((await tool(hub, access, "kesher_tasks", { fields: ["id", "state"] })).text, /^id \| state\nr-1 \| waiting-run\n/);
  const badField = await tool(hub, access, "kesher_tasks", { fields: ["id", "colour"] });
  assert.equal(badField.isError, true);
  assert.match(badField.text, /Unknown field: colour\. Valid fields: id, state, title/);
  assert.equal((await tool(hub, access, "kesher_task", { taskId: "r-1", fields: ["nope"] })).isError, true);
  assert.equal((await tool(hub, access, "kesher_task", { taskId: "r-1", since: "soon" })).isError, true);
  assert.match((await tool(hub, access, "kesher_tasks", { fields: ["id", "updatedAt"] })).text, /^id \| updatedAt\nr-1 \|/);
  // The query was sent to the open socket only, sealed; nothing was queued or kept (KV/D1 stand-in unchanged).
  const q = (sockets.got.get(pc.id) ?? []).find((f): f is Extract<HubFrame, { t: "deliver" }> => f.t === "deliver" && f.env.kind === "connector_query")!;
  assert.equal(q.env.from, "hub");
  assert.ok(!Buffer.from(q.env.ct, "base64").toString("latin1").includes("\"r-1\"") && !q.env.ct.includes("\"r-1\""), "sealed");
  assert.equal(storeDump(store), before, "nothing stored");
  assert.equal(store.queueCount(), 0);
  assert.ok(!JSON.stringify(store.auditList(200)).includes("Fix the hub page"), "no task text in the log");
  assert.ok(store.auditList(200).some((a) => a.action === "mcp-kesher_tasks"));
});

test("kesher_tasks kind filter, kesher_research_move and kesher_cancel: checked on the hub, sent as their own ops", async () => {
  const { hub, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", version: "0.6.497", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  const seen = fakePc(hub, sockets, pc, (q) => (q.op === "tasks" ? { ok: true, tasks: [{ taskId: "r-9", title: "Map", state: "waiting", executor: "gemini", kind: "deep-research" }] } : { ok: true, text: "done" }));
  const list = await tool(hub, access, "kesher_tasks", { kind: "deep-research" });
  assert.equal(seen.at(-1)!.taskKind, "deep-research");
  assert.match(list.text, /r-9 \[waiting\] Map \(deep-research, gemini\)/);
  const bad = await tool(hub, access, "kesher_tasks", { kind: "evil" });
  assert.equal(bad.isError, false, "an unknown kind is dropped, not sent");
  assert.equal(seen.at(-1)!.taskKind, undefined);
  await tool(hub, access, "kesher_research_move", { taskId: "15", deep: true });
  assert.deepEqual({ op: seen.at(-1)!.op, taskId: seen.at(-1)!.taskId, deep: seen.at(-1)!.deep }, { op: "research-move", taskId: "15", deep: true });
  const before = seen.length;
  assert.equal((await tool(hub, access, "kesher_research_move", { taskId: "15" })).isError, true, "deep is required");
  assert.equal((await tool(hub, access, "kesher_cancel", { taskId: "../x" })).isError, true);
  assert.equal(seen.length, before, "nothing sealed for a bad request");
  await tool(hub, access, "kesher_cancel", { taskId: "r-1", confirm: true });
  assert.deepEqual({ op: seen.at(-1)!.op, taskId: seen.at(-1)!.taskId, confirm: seen.at(-1)!.confirm }, { op: "cancel", taskId: "r-1", confirm: true });
});

test("kesher_ask: one quick answer from the PC, checked on the hub; a timeout comes back as error timeout", async () => {
  const { hub, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", version: "0.6.636", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  const seen = fakePc(hub, sockets, pc, (q) => (q.prompt === "slow" ? { ok: true, ask: { error: "timeout", ms: 90000 } } : { ok: true, ask: { text: "READY", model: "freecloud/auto", ms: 1200 } }));
  const r = await tool(hub, access, "kesher_ask", { prompt: "Reply with the word READY", maxTokens: 20 });
  assert.equal(r.isError, false);
  assert.deepEqual(r.data, { text: "READY", model: "freecloud/auto", ms: 1200 });
  assert.deepEqual({ op: seen.at(-1)!.op, prompt: seen.at(-1)!.prompt, maxTokens: seen.at(-1)!.maxTokens, prefer: seen.at(-1)!.prefer }, { op: "ask", prompt: "Reply with the word READY", maxTokens: 20, prefer: "phone" });
  const slow = await tool(hub, access, "kesher_ask", { prompt: "slow" });
  assert.equal(slow.isError, true);
  assert.equal(slow.data.error, "timeout");
  const before = seen.length;
  assert.equal((await tool(hub, access, "kesher_ask", { prompt: "x".repeat(8001) })).isError, true);
  assert.equal((await tool(hub, access, "kesher_ask", { prompt: "x", prefer: "GPU!" })).isError, true);
  assert.equal(seen.length, before, "nothing sealed for a bad request");
});

test("kesher_* tools: disallowed requests are refused before sealing; another PC's answer and a device's query are not taken", async () => {
  const { hub, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  const other = await pair(hub, "pc", "Laptop");
  for (const d of [pc, other]) {
    sockets.on.add(d.id);
    await hub.onOpen(d.id);
  }
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  await hub.onFrame(other.id, JSON.stringify({ t: "hello", busy: false, optIn: { appear: true }, agents: [] }));
  // An action the hub page does not offer, a bad id, an assign without who: refused here, nothing sent.
  for (const args of [{ taskId: "r-1", action: "approve" }, { taskId: "../x", action: "run" }, { taskId: "r-1", action: "assign" }]) {
    const r = await tool(hub, access, "kesher_task_action", args);
    assert.equal(r.isError, true, JSON.stringify(args));
  }
  assert.ok(!(sockets.got.get(pc.id) ?? []).some((f) => f.t === "deliver"));
  assert.match((await tool(hub, access, "kesher_quotas", { device: "Laptop" })).text, /does not let the Claude connector in/);
  // The asked PC never answers; the other PC's answer with the same id is dropped; the call times out in words.
  const seen: string[] = [];
  sockets.onSend = (id, f) => {
    if (id !== pc.id || f.t !== "deliver" || f.env.kind !== "connector_query") return;
    void (async () => {
      const q = (await openEnvelope(f.env, pc.keys.privateKey, pc.hubKey)) as unknown as { queryId: string };
      seen.push(q.queryId);
      const env = await sealMessage({ from: other.id, to: "hub", kind: "connector_answer" }, { type: "connector_answer", queryId: q.queryId, ok: true, at: 1, quotas: [] } as never, other.keys.privateKey, other.hubKey);
      await hub.onFrame(other.id, JSON.stringify({ t: "send", env }));
    })();
  };
  const r = await hub.connectorAsk({ op: "quotas" }, "g1", "", 200);
  assert.ok("error" in r && /^busy: .*did not answer quotas.*\(tried twice\)/.test(r.error), JSON.stringify(r));
  // A read is tried once more with a new query id (the first answer, from the other PC, was dropped).
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  // A write is never repeated by the hub: the first try may have been done.
  seen.length = 0;
  const w = await hub.connectorAsk({ op: "add", title: "x", goal: "y" }, "g1", "", 200);
  assert.ok("error" in w && /^busy: /.test(w.error) && !/tried twice/.test(w.error), JSON.stringify(w));
  assert.equal(seen.length, 1);
  // ...and it says "sent, not yet confirmed" (it reached the PC's socket), never a plain failure.
  assert.equal("error" in w && w.sent, true);
  const viaTool = await tool(hub, access, "kesher_add_code", { title: "x", goal: "y", executor: "claude" });
  assert.equal(viaTool.isError, true);
  assert.match(viaTool.text, /^Sent to the PC, not yet confirmed as received/);
  assert.match(viaTool.text, /Do not repeat it yet/);
  // A device cannot send the connector's query kind to a PC.
  const forged = await sealMessage({ from: other.id, to: pc.id, kind: "connector_query" }, { type: "connector_query", queryId: "q1", op: "tasks" } as never, other.keys.privateKey, pc.keys.publicKey);
  await hub.onFrame(other.id, JSON.stringify({ t: "send", env: forged }));
  assert.ok((sockets.got.get(other.id) ?? []).some((f) => f.t === "refused" && f.code === "not-allowed"));
  assert.ok(!(sockets.got.get(pc.id) ?? []).some((f) => f.t === "deliver" && f.env.id === forged.id));
});

test("kesher_* tools: answers are scrubbed again on the hub (keys, e-mails, home folders, hub tokens)", async () => {
  const { hub, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  const leak = `see /home/someone/kesher, C:\\Users\\someone\\x, mail owner@example.com, key sk-ant-${"b".repeat(30)}, token kh_abc.def`;
  fakePc(hub, sockets, pc, () => ({ ok: true, task: { taskId: "r-3", title: "Research", state: "failed", executor: "gemini", result: leak, stepLog: [{ tool: "read_file", target: "/home/someone/.ssh/id", at: 5 }] } }));
  const r = await tool(hub, access, "kesher_task", { taskId: "r-3" });
  const all = JSON.stringify(r);
  for (const bad of ["/home/someone", "someone\\\\x", "owner@example.com", "sk-ant-", "kh_abc"]) assert.ok(!all.includes(bad), `${bad} hidden: ${all}`);
  assert.match(r.text, /r-3 \[failed\] Research/);
  // since on one task: stamped and not newer -> Nothing changed; older -> only the newer steps.
  fakePc(hub, sockets, pc, () => ({ ok: true, at: 9000, task: { taskId: "r-3", title: "Research", state: "running", executor: "gemini", updatedAt: 6000, stepLog: [{ tool: "read_file", target: "a.ts", at: 1000 }, { tool: "edit_file", target: "b.ts", at: 6000 }] } }));
  assert.match((await tool(hub, access, "kesher_task", { taskId: "r-3", since: 6000 })).text, /^Nothing changed since 1970-01-01T00:00:06\.000Z\. now=9000 /);
  const delta = (await tool(hub, access, "kesher_task", { taskId: "r-3", since: 2000 })).text;
  assert.match(delta, /^Changed since .*: 1 of 2 latest steps are newer\. now=9000 /);
  assert.ok(delta.includes("edit_file b.ts") && !delta.includes("read_file"), delta);
});

test("kesher_approvals and kesher_approve: asked of the PC, sealed, scrubbed; bad ids and decisions never leave the hub", async () => {
  const { hub, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  const card = { conversationId: "c-1", requestId: "q-1", title: "Fix the build", tool: "run_command", preview: "rm -rf /home/someone/x # token kh_abc.def", reason: "Runs a command.", forWhile: true };
  const seen = fakePc(hub, sockets, pc, (q) => (q.op === "approvals" ? { ok: true, approvals: [card], canAnswer: true } : { ok: true, text: "Allowed once." }));
  const list = await tool(hub, access, "kesher_approvals");
  assert.equal(list.isError, false, list.text);
  assert.equal((list.data.approvals as unknown[]).length, 1);
  assert.equal(list.data.canAnswer, true);
  assert.equal(list.data.pc, "Desk");
  assert.match(list.text, /q-1 \(chat c-1\) run_command/);
  assert.ok(!JSON.stringify(list).includes("/home/someone") && !JSON.stringify(list).includes("kh_abc"), "scrubbed on the hub too");
  const ok = await tool(hub, access, "kesher_approve", { conversationId: "c-1", requestId: "q-1", decision: "allow", forMinutes: 10 });
  assert.equal(ok.text, "Allowed once.");
  assert.deepEqual({ op: seen.at(-1)!.op, d: seen.at(-1)!.decision, m: seen.at(-1)!.forMinutes, c: seen.at(-1)!.conversationId }, { op: "approve", d: "allow", m: 10, c: "c-1" });
  await tool(hub, access, "kesher_approve", { conversationId: "c-1", requestId: "q-1", decision: "edit", edited: "https://b.example/" });
  assert.deepEqual([seen.at(-1)!.decision, seen.at(-1)!.edited], ["edit", "https://b.example/"]);
  const sent = seen.length;
  for (const args of [{ conversationId: "c-1", requestId: "q-1", decision: "edit" }, { conversationId: "c-1", requestId: "q-1", decision: "always" }, { conversationId: "../x", requestId: "q-1", decision: "allow" }, { conversationId: "c-1", decision: "deny" }]) {
    assert.equal((await tool(hub, access, "kesher_approve", args)).isError, true, JSON.stringify(args));
  }
  assert.equal(seen.length, sent, "nothing was sent to the PC");
});

test("MCP Apps: tools name their views; resources/list and resources/read serve small self-contained HTML", async () => {
  const { hub } = setup();
  const { access } = await connect(hub);
  const init = (await rpc(hub, access, "initialize", { protocolVersion: "2025-11-25" })).data.result as { capabilities: Record<string, unknown> };
  assert.ok(init.capabilities.resources);
  const tools = ((await rpc(hub, access, "tools/list")).data.result as { tools: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }> }).tools;
  const uriOf = (n: string) => tools.find((t) => t.name === n)?._meta?.ui?.resourceUri;
  assert.equal(uriOf("kesher_tasks"), "ui://kesher/board");
  assert.equal(uriOf("kesher_quotas"), "ui://kesher/quotas");
  assert.equal(uriOf("kesher_task"), "ui://kesher/task");
  assert.equal(uriOf("kesher_approvals"), "ui://kesher/approvals");
  assert.equal(uriOf("kesher_jobs"), "ui://kesher/jobs");
    assert.equal(uriOf("kesher_updates"), "ui://kesher/updates");
  const list = ((await rpc(hub, access, "resources/list")).data.result as { resources: Array<{ uri: string; mimeType: string }> }).resources;
  assert.deepEqual(list.map((r) => r.uri), ["ui://kesher/board", "ui://kesher/quotas", "ui://kesher/task", "ui://kesher/jobs", "ui://kesher/approvals", "ui://kesher/updates"]);
  assert.ok(list.every((r) => r.mimeType === "text/html;profile=mcp-app"));
  for (const { uri } of list) {
    const read = (await rpc(hub, access, "resources/read", { uri })).data.result as { contents: Array<{ uri: string; mimeType: string; text: string }> };
    const html = read.contents[0]!.text;
    assert.equal(read.contents[0]!.mimeType, "text/html;profile=mcp-app");
    assert.match(html, /^<!DOCTYPE html>/);
    assert.ok(html.length < 40_000, `${uri} is small`);
    assert.ok(!/<script[^>]+src=|<link[^>]+href=|@import|https?:\/\//i.test(html), `${uri} loads nothing from outside`);
    assert.ok(!/innerHTML/.test(html), `${uri} never writes data as HTML`);
    assert.match(html, /ui\/initialize/);
    assert.match(html, /[\u0590-\u05FF]/, "Hebrew text too");
  }
  assert.equal(((await rpc(hub, access, "resources/read", { uri: "ui://kesher/nope" })).data.error as { code: number }).code, -32002);
});

test("r-20261218-40: a PC's connector answer is taken even when its frame budget is spent; page, urgent and a bad area", async () => {
  const { hub, sockets } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", version: "0.6.660", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  // Live activity uses up the PC's 120 frames a minute.
  for (let i = 0; i < 130; i++) await hub.onFrame(pc.id, JSON.stringify({ t: "beat", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  assert.ok((sockets.got.get(pc.id) ?? []).some((f) => f.t === "refused" && (f as { code?: string }).code === "rate-limited"), "the budget is spent");
  const seen = fakePc(hub, sockets, pc, (q) => (q.op === "tasks" ? { ok: true, tasks: SAMPLE_TASKS, text: "62 task(s) match; page 2 of 3. Older ones: page 3." } : { ok: true, text: "Added." }));
  const list = await tool(hub, access, "kesher_tasks", { page: 2 });
  assert.equal(list.isError, false, "the answer was not dropped");
  assert.equal(seen.at(-1)!.page, 2);
  assert.match(list.text, /page 2 of 3/);
  await tool(hub, access, "kesher_add_task", { title: "Now", goal: "Do it now", urgent: true });
  assert.equal(seen.at(-1)!.urgent, true);
  const before = seen.length;
  const bad = await tool(hub, access, "kesher_tools", { area: "Nope" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /No such area "nope"/);
  assert.equal(seen.length, before, "nothing asked of the PC");
});

test("connector_answer frames are rate-limited too, even while a question is pending", async () => {
  const { hub, sockets, tick } = setup();
  const { access } = await connect(hub);
  const pc = await pair(hub, "pc", "Desk");
  sockets.on.add(pc.id);
  await hub.onOpen(pc.id);
  await hub.onFrame(pc.id, JSON.stringify({ t: "hello", version: "0.6.660", busy: false, optIn: { appear: true, connector: true }, agents: [] }));
  const refused = () => (sockets.got.get(pc.id) ?? []).filter((f) => f.t === "refused" && (f as { code?: string }).code === "rate-limited").length;
  let flood = 0;
  sockets.onSend = (id, f) => {
    if (id !== pc.id || f.t !== "deliver" || f.env.kind !== "connector_query") return;
    void (async () => {
      const q = (await openEnvelope(f.env, pc.keys.privateKey, pc.hubKey)) as unknown as { queryId: string };
      const answer = async (queryId: string) => JSON.stringify({ t: "send", env: await sealMessage({ from: pc.id, to: "hub", kind: "connector_answer" }, { type: "connector_answer", queryId, at: 1, ok: true, tasks: SAMPLE_TASKS } as never, pc.keys.privateKey, pc.hubKey) });
      const junk = await answer("nobody-asked");
      for (let i = 0; i < 400; i++) await hub.onFrame(pc.id, junk);
      flood = refused();
      tick(60_000);
      await hub.onFrame(pc.id, await answer(q.queryId));
    })();
  };
  assert.equal((await tool(hub, access, "kesher_tasks")).isError, false, "a real answer is taken once the count refills");
  assert.ok(flood > 0, "400 answer frames in no time are not all taken");
});
