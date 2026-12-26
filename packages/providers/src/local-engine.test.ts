import { test } from "node:test";
import assert from "node:assert/strict";
import { engineId, LocalEngineProvider, parseEngineUrl, probeEngine, setLocalEngineGate } from "./local-engine.js";

test("parseEngineUrl: this computer and the home network are accepted, /v1 is added", () => {
  assert.deepEqual(parseEngineUrl("127.0.0.1:8080"), { ok: true, url: "http://127.0.0.1:8080/v1", loopback: true });
  assert.deepEqual(parseEngineUrl(" http://localhost:11434/v1/ "), { ok: true, url: "http://localhost:11434/v1", loopback: true });
  assert.deepEqual(parseEngineUrl("http://[::1]:5000"), { ok: true, url: "http://[::1]:5000/v1", loopback: true });
  for (const u of ["http://192.168.1.20:8080", "http://10.0.0.5", "https://172.16.3.4:9000/v1", "172.31.255.1:1"]) assert.equal(parseEngineUrl(u).ok && !(parseEngineUrl(u) as { loopback: boolean }).loopback, true, u);
});

test("parseEngineUrl: cloud, public, wildcard and tricky addresses are refused", () => {
  for (const u of ["https://api.openai.com/v1", "http://8.8.8.8", "http://0.0.0.0:80", "http://172.32.0.1", "http://192.169.1.1", "http://127.0.0.1.evil.com", "http://my-pc.local", "http://[::ffff:127.0.0.1]", "http://100.101.102.103"]) assert.deepEqual(parseEngineUrl(u), { ok: false, why: "not-local" }, u);
  for (const u of ["", "ftp://127.0.0.1", "http://user:pw@127.0.0.1", "http://127.0.0.1/v1?key=1", "http://127.0.0.1#x", "http://", "http://999.1.1.1", "x".repeat(400)]) assert.deepEqual(parseEngineUrl(u), { ok: false, why: "bad-url" }, u);
});

test("engineId is URL-safe and stable", () => {
  assert.equal(engineId("127.0.0.1:8080"), "engine-127-0-0-1-8080");
  assert.match(engineId("http://[::1]:5000"), /^engine-[a-z0-9-]+$/);
});

const reply = (status: number, body?: unknown): typeof fetch => (async () => new Response(body === undefined ? "nope" : JSON.stringify(body), { status })) as typeof fetch;

test("probeEngine: lists models, and names each failure", async () => {
  const ok = await probeEngine("127.0.0.1:8080", "k", reply(200, { data: [{ id: "a" }, { id: "b" }, { nope: 1 }] }));
  assert.deepEqual({ ok: ok.ok, models: ok.models }, { ok: true, models: ["a", "b"] });
  assert.equal((await probeEngine("127.0.0.1:8080", undefined, reply(401))).why, "unauthorized");
  assert.equal((await probeEngine("127.0.0.1:8080", undefined, reply(404))).why, "not-openai");
  assert.equal((await probeEngine("127.0.0.1:8080", undefined, reply(200, { hello: 1 }))).why, "not-openai");
  assert.equal((await probeEngine("127.0.0.1:8080", undefined, reply(200, { data: [] }))).why, "no-models");
  assert.equal((await probeEngine("127.0.0.1:8080", undefined, (async () => { throw new Error("down"); }) as typeof fetch)).why, "unreachable");
  assert.equal((await probeEngine("https://api.openai.com", undefined, reply(200, { data: [{ id: "x" }] }))).why, "not-local");
});

test("probeEngine sends the key only as a bearer header", async () => {
  let seen: RequestInit | undefined;
  await probeEngine("127.0.0.1:8080", "secret", (async (_u: unknown, init?: RequestInit) => { seen = init; return new Response("{}"); }) as typeof fetch);
  assert.deepEqual(seen?.headers, { Authorization: "Bearer secret" });
});

test("LocalEngineProvider: counts as local, refuses cloud addresses, pauses on this PC during a game only", async () => {
  assert.throws(() => new LocalEngineProvider({ id: "e", type: "local-engine", baseUrl: "https://api.openai.com/v1" }), /home-network/);
  const here = new LocalEngineProvider({ id: "e", type: "local-engine", baseUrl: "127.0.0.1:1" });
  const lan = new LocalEngineProvider({ id: "l", type: "local-engine", baseUrl: "http://192.168.1.9:1" });
  assert.equal(here.location, "local");
  assert.equal(here.localEndpoint()?.port, 1);
  setLocalEngineGate(() => true);
  try {
    // Nor is its address handed out, so kesherd does not call it instead.
    assert.equal(here.localEndpoint(), undefined);
    const req = { providerModelId: "m", messages: [] } as never;
    await assert.rejects(async () => { for await (const _ of here.chat!(req)) void _; }, /game is running/);
    await assert.rejects(here.chatWithTools!({ providerModelId: "m", messages: [], tools: [] }), /game is running/);
    // Another computer's engine is not the game's card: it is tried (and fails to connect, not to the gate).
    await assert.rejects(async () => { for await (const _ of lan.chat!(req)) void _; }, (e: Error) => !/game is running/.test(e.message));
  } finally {
    setLocalEngineGate(() => false);
  }
});
