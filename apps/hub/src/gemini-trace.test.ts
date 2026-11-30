import { test } from "node:test";
import assert from "node:assert/strict";
import { connectorOwnerRoute, connectorRoute } from "./connector.js";
import { pathKind, safeText, TRACE_MAX, TRACE_WRITE_GAP_MS, type TraceLookup } from "./gemini-trace.js";
import { Hub, type DeviceSockets } from "./hub.js";
import { pkceS256 } from "./oauth.js";
import { MemoryStore } from "./store.js";

// The Gemini trace (30.11): only Gemini's requests are kept, as shapes; no token, secret, code, state or verifier.

const ORIGIN = "https://hub.example";
const RELAY = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-abc";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(20) + "-._~" + "A1".repeat(20);
const STATE = "AXq1w2-e3_r4.t5~SECRETSTATEVALUE";
const GOOGLE_UA = "Google-Gemini-MCP/1.0 (+https://gemini.google.com)";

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

function setup() {
  const store = new MemoryStore();
  const clock = { t: 5_000_000 };
  const hub = new Hub({ store, sockets: new Sockets(), config: { allowedEmail: "owner@example.com" }, verifyIdToken: async () => Promise.reject(new Error("unused")), fireClaude: async () => ({ ok: true as const }), now: () => clock.t });
  const lookup: TraceLookup = { clientAudience: (id) => hub.connector.clientAudienceOf(id), tokenAudience: (b) => hub.connector.tokenAudience(b) };
  /** One connector request through the recorder, as the Durable Object routes it. */
  const call = async (method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}) => {
    const req = new Request(`${ORIGIN}${path}`, { method, headers: init.headers ?? {}, ...(init.body !== undefined ? { body: init.body } : {}), redirect: "manual" });
    const r = await hub.geminiTrace.around(req, lookup, async () => (await connectorRoute(req, hub, "iphash"))!);
    const text = await r.text();
    return { status: r.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  };
  const decide = async (body: Record<string, unknown>) => {
    const req = new Request(`${ORIGIN}/api/oauth/decide`, { method: "POST" });
    const r = await hub.geminiTrace.around(req, lookup, async () => (await connectorOwnerRoute("/api/oauth/decide", body, hub, ORIGIN))!, body);
    return (await r.json()) as Record<string, unknown>;
  };
  return { hub, store, call, decide, clock };
}

const form = (fields: Record<string, string>) => ({ body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
const register = (call: ReturnType<typeof setup>["call"], uris: string[]) => call("POST", "/oauth/register", { body: JSON.stringify({ client_name: "x", redirect_uris: uris, token_endpoint_auth_method: "none" }), headers: { "content-type": "application/json" } });

test("safeText and pathKind never keep a token or the secret address", () => {
  assert.equal(safeText("Bearer kc_abcDEF123", 80), "Bearer kc_…");
  assert.equal(safeText("x".repeat(30), 80), "…");
  assert.equal(pathKind("/mcp/gemini/s3cr3t-value"), "/mcp/gemini/<secret>");
  assert.equal(pathKind("/.well-known/oauth-protected-resource/mcp/gemini/s3cr3t"), "/.well-known/oauth-protected-resource/mcp/gemini/<secret>");
  assert.equal(pathKind("/mcp"), "/mcp");
});

test("a Gemini connection's steps are traced as shapes, with no secret values stored", async () => {
  const { hub, store, call, decide } = setup();
  const reg = await register(call, [RELAY]);
  const clientId = String(reg.data.client_id);
  const params = { response_type: "code", client_id: clientId, redirect_uri: RELAY, code_challenge: await pkceS256(VERIFIER), code_challenge_method: "S256", state: STATE, resource: `${ORIGIN}/mcp/gemini` };
  await call("GET", `/oauth/authorize?${new URLSearchParams(params)}`);
  const back = new URL(String((await decide({ params, allow: true })).redirect));
  const code = back.searchParams.get("code")!;
  const tok = await call("POST", "/oauth/token", form({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: RELAY, code_verifier: VERIFIER, resource: `${ORIGIN}/mcp/gemini` }));
  const access = String(tok.data.access_token);
  const refresh = String(tok.data.refresh_token);
  await call("POST", "/mcp", { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }), headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "user-agent": GOOGLE_UA } });

  const t = hub.geminiTrace.list();
  assert.deepEqual(t.map((e) => e.step), ["register", "authorize", "consent", "token", "mcp"]);
  assert.equal(t[0]!.why, "gemini-client");
  assert.match(t[2]!.params!, /allow=yes/);
  assert.match(t[2]!.redirect!, /^oauth-redirect\.googleusercontent\.com \?code,state$/);
  assert.match(t[3]!.params!, /grant_type=authorization_code .*code_verifier=yes .*resource=mcp-gemini/);
  assert.equal(t[3]!.status, 200);
  assert.equal(t[4]!.why, "gemini-token");
  assert.equal(t[4]!.auth, "bearer kc_");
  assert.equal(t[4]!.rpc, "initialize");
  assert.equal(t[4]!.mcpVersion, "2025-06-18");

  const kept = store.getSetting("geminiTrace")!;
  for (const secret of [access, refresh, code, STATE, VERIFIER, clientId, params.code_challenge]) assert.ok(!kept.includes(secret), "no secret value is stored");
});

test("Claude's connector traffic and unknown non-Google callers are not traced", async () => {
  const { hub, call } = setup();
  await register(call, [CLAUDE]);
  await call("POST", "/mcp", { body: "{}", headers: { "content-type": "application/json" } });
  await call("GET", "/.well-known/oauth-authorization-server");
  assert.equal(hub.geminiTrace.list().length, 0);
  // The same call to /mcp without a token is kept when it looks like Google; the secret address always.
  await call("POST", "/mcp", { body: "{}", headers: { "content-type": "application/json", "user-agent": GOOGLE_UA } });
  await call("POST", "/mcp/gemini/not-the-secret", { body: "{}", headers: { "content-type": "application/json" } });
  const t = hub.geminiTrace.list();
  assert.deepEqual(t.map((e) => [e.why, e.path, e.status]), [["google-caller", "/mcp", 401], ["gemini-path", "/mcp/gemini/<secret>", 404]]);
  assert.equal(t[0]!.wwwAuth, "challenge");
  assert.ok(!JSON.stringify(t).includes("not-the-secret"));
});

test("the ring keeps only the last TRACE_MAX attempts, and a flood writes storage at most once per gap", async () => {
  const { hub, store, call, clock } = setup();
  let writes = 0;
  const set = store.setSetting.bind(store);
  store.setSetting = (k: string, v: string | undefined) => {
    if (k === "geminiTrace") writes++;
    set(k, v);
  };
  for (let i = 0; i < TRACE_MAX + 5; i++) await call("GET", "/.well-known/oauth-protected-resource");
  assert.equal(hub.geminiTrace.list().length, TRACE_MAX);
  assert.equal(writes, 1, "the open metadata path cannot use up the hub's row writes");
  clock.t += TRACE_WRITE_GAP_MS;
  await call("GET", "/.well-known/oauth-protected-resource");
  assert.equal(writes, 2);
  assert.equal((JSON.parse(store.getSetting("geminiTrace")!) as unknown[]).length, TRACE_MAX);
});
