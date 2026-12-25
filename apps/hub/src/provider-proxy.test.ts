import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { CfWebSocket, DurableObjectState, HubEnvBindings, SqlStorage } from "./cf.js";
import { HubObject } from "./hub-do.js";
import { Hub, isHubError } from "./hub.js";
import { sha256Hex } from "../../../packages/shared/src/hub-crypto.js";
import { DEFAULT_OPT_IN, HUB_FORWARDED_HEADER, type HubDeviceKind } from "../../../packages/shared/src/hub.js";
import { SqlStore } from "./sql-store.js";

const ORIGIN = "https://hub.example";
// Built in pieces so no scanner takes these test values for real keys.
const API_KEY = ["sk", "proj", "Zq8vN2kLm4TxR7wYb3HcJ6dF9sGp1aUe"].join("-");
const PASTED = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");

/** The Durable Object's SQL on node:sqlite. */
function fakeSql(db: DatabaseSync): SqlStorage {
  return {
    exec(query: string, ...bindings: unknown[]) {
      if (bindings.length === 0 && /^\s*CREATE/i.test(query)) {
        db.exec(query);
        return { toArray: () => [], rowsWritten: 0 };
      }
      const rows = db.prepare(query).all(...(bindings as never[])) as Record<string, unknown>[];
      return { toArray: () => rows, rowsWritten: 0 };
    },
  };
}

/** A hub with a paired PC and phone and a signed-in owner; the provider is a fake `fetch`. */
async function setup(t: { after(fn: () => void): void }, secret: string | undefined = "s".repeat(40)) {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init: RequestInit) => {
    sent.push({ url: String(url), init });
    return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  t.after(() => void (globalThis.fetch = real));
  (globalThis as Record<string, unknown>).WebSocketRequestResponsePair = class {};

  const db = new DatabaseSync(":memory:");
  const store = new SqlStore(fakeSql(db));
  const device = async (id: string, kind: HubDeviceKind) => {
    const token = `kh_${id}testtokentesttokentest`;
    store.putDevice({ id, name: id, kind, publicKey: "k", tokenHash: await sha256Hex(token), tokenIssuedAt: Date.now(), createdAt: Date.now(), busy: false, optIn: { ...DEFAULT_OPT_IN }, agents: [] });
    return token;
  };
  const pc = await device("dpc1", "pc");
  const phone = await device("dphone1", "phone");
  const session = "owner-session";
  store.putSession({ hash: await sha256Hex(session), createdAt: Date.now(), lastUsed: Date.now() });
  const ctx = { storage: { sql: fakeSql(db) }, acceptWebSocket() {}, getWebSockets: () => [] as CfWebSocket[], setWebSocketAutoResponse() {} } as unknown as DurableObjectState;
  const obj = new HubObject(ctx, { HUB_KEYS_SECRET: secret } as HubEnvBindings);

  const owner = (path: string, body?: unknown, cookie = `__Host-kh_s=${session}`, origin = ORIGIN) =>
    obj.fetch(new Request(`${ORIGIN}${path}`, { method: body ? "POST" : "GET", headers: { cookie, origin }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const ask = (token: string | undefined, body: unknown = { messages: [] }, path = "/api/provider/openai/chat/completions") =>
    obj.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));
  const save = () => owner("/api/provider-keys", { provider: "openai", key: API_KEY, confirm: true });
  const allow = (deviceId: string, perMinute = 10, perDay = 100) => owner("/api/provider-keys/device", { deviceId, perMinute, perDay });
  return { db, store, sent, pc, phone, owner, ask, save, allow };
}

test("without the secret the feature does not exist", async (t) => {
  const h = await setup(t, "");
  assert.equal((await h.save()).status, 404);
  assert.equal((await h.owner("/api/provider-keys")).status, 404);
  assert.equal((await h.ask(h.pc)).status, 404);
  assert.equal(h.sent.length, 0);
});

test("an unpaired device, a device without a grant and a stranger's browser get nothing", async (t) => {
  const h = await setup(t);
  assert.equal((await h.save()).status, 200);
  await h.allow("dpc1");
  for (const token of [undefined, "kh_nobodynobodynobodynobody", "kh2_dpc1.pc.abc." + "A".repeat(43)]) assert.equal((await h.ask(token)).status, 401);
  assert.equal((await h.ask(h.phone)).status, 403);
  for (const cookie of ["", "__Host-kh_s=forged"]) {
    assert.equal((await h.owner("/api/provider-keys", undefined, cookie)).status, 401);
    assert.equal((await h.owner("/api/provider-keys", { provider: "openai", key: null }, cookie)).status, 401);
    assert.equal((await h.owner("/api/provider-keys/device", { deviceId: "dphone1", perMinute: 1, perDay: 1 }, cookie)).status, 401);
  }
  assert.equal((await h.owner("/api/provider-keys/device", { deviceId: "dphone1", perMinute: 1, perDay: 1 }, undefined, "https://evil.example")).status, 403);
  assert.equal(h.sent.length, 0);
});

test("another account cannot sign in, so it reaches no key route", async () => {
  const store = new SqlStore(fakeSql(new DatabaseSync(":memory:")));
  const hub = new Hub({ store, sockets: { send: () => false, isOnline: () => false, close: () => undefined, closeAll: () => undefined }, config: { allowedEmail: "owner@example.com" }, verifyIdToken: async () => ({ sub: "2", email: "other@example.com", email_verified: true }) as never, fireClaude: async () => ({ ok: true as const }) });
  assert.ok(isHubError(await hub.signIn("their-token", "1.2.3.4")));
});

test("the key is encrypted, never returned, and sent only to the provider's fixed address", async (t) => {
  const h = await setup(t);
  await h.save();
  await h.allow("dpc1");
  const list = await (await h.owner("/api/provider-keys")).text();
  assert.ok(!list.includes(API_KEY.slice(-8)) && list.includes('"hasKey":true'));
  const stored = JSON.stringify(h.db.prepare("SELECT * FROM settings").all());
  assert.ok(stored.includes("providerKey:openai") && !stored.includes(API_KEY) && !stored.includes(API_KEY.slice(-8)));

  const res = await h.ask(h.pc, { messages: [{ role: "user", content: `use ${PASTED} for me` }] });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get(HUB_FORWARDED_HEADER), "1");
  assert.equal(h.sent[0]!.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(h.sent[0]!.init.redirect, "manual");
  assert.equal((h.sent[0]!.init.headers as Record<string, string>).authorization, `Bearer ${API_KEY}`);
  // The leak guard ran before the request left.
  assert.ok(!String(h.sent[0]!.init.body).includes(PASTED) && String(h.sent[0]!.init.body).includes("[key hidden]"));
  for (const path of ["/api/provider/openai/files", "/api/provider/openai/chat/completions/../../x", "/api/provider/ghostcli/chat/completions", "/api/provider/nope/chat/completions"]) assert.equal((await h.ask(h.pc, {}, path)).headers.get(HUB_FORWARDED_HEADER), null);
  assert.equal(h.sent.length, 1);
});

test("a provider error that quotes the key comes back without it", async (t) => {
  const h = await setup(t);
  await h.save();
  await h.allow("dpc1");
  globalThis.fetch = (async () => new Response(`{"message":"bad key ${API_KEY}"}`, { status: 401 })) as typeof fetch;
  const res = await h.ask(h.pc);
  assert.equal(res.status, 401);
  assert.ok(!(await res.text()).includes(API_KEY));
});

test("sign-in tokens, a middleman-refusing provider and an unconfirmed key are refused", async (t) => {
  const h = await setup(t);
  for (const body of [
    { provider: "anthropic", key: "sk-ant-oat01-abcdefgh", confirm: true },
    { provider: "gemini", key: "ya29.abcdefghijk", confirm: true },
    { provider: "openai", key: "eyJabc.def.ghi", confirm: true },
    { provider: "ghostcli", key: API_KEY, confirm: true },
    { provider: "openai", key: API_KEY },
  ])
    assert.equal((await h.owner("/api/provider-keys", body)).status, 400, body.provider);
});

test("each device has its own limits and is taken away alone", async (t) => {
  const h = await setup(t);
  await h.save();
  await h.allow("dpc1", 10, 2);
  await h.allow("dphone1", 1, 100);
  assert.deepEqual([(await h.ask(h.pc)).status, (await h.ask(h.pc)).status, (await h.ask(h.pc)).status], [200, 200, 429]);
  assert.deepEqual([(await h.ask(h.phone)).status, (await h.ask(h.phone)).status], [200, 429]);

  await h.allow("dpc1", 10, 50);
  await h.owner("/api/provider-keys/device", { deviceId: "dpc1", perDay: null });
  assert.equal((await h.ask(h.pc)).status, 403);
  assert.ok((await (await h.owner("/api/provider-keys")).text()).includes("dphone1"));

  assert.equal((await h.owner("/api/devices/dphone1/revoke", {})).status, 200);
  assert.equal((await h.ask(h.phone)).status, 401);
  assert.ok(!(await (await h.owner("/api/provider-keys")).text()).includes("dphone1"));
});

test("revoke everything deletes the keys", async (t) => {
  const h = await setup(t);
  await h.save();
  assert.equal((await h.owner("/api/kill", { what: "everything" })).status, 200);
  assert.ok(!JSON.stringify(h.db.prepare("SELECT * FROM settings").all()).includes("providerKey:"));
});
