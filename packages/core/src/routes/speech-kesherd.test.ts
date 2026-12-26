/** K77: the speech routes ask kesherd for their refusals while it is on, and answer the same when it is off. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import Fastify from "fastify";
import { speechRoutes } from "./speech.js";
import { askKesherdRefusal } from "../kesherd-speech.js";
import type { KesherServices } from "../services.js";

const TOKEN = "test-token-0123456789";

/** A fake kesherd on loopback: answers what it is told, and records what it was asked. */
async function fakeKesherd(status: number, body: string) {
  const seen: Array<{ method?: string; url?: string; type?: string; data?: string; bytes: number }> = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const all = Buffer.concat(chunks);
      seen.push({ method: req.method, url: req.url, type: req.headers["content-type"], data: all.toString(), bytes: all.length });
      res.writeHead(status, { "content-type": "application/json" }).end(body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  return { seen, url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

function services(enabled: boolean, url: string) {
  return {
    config: { kesherd: { enabled }, speech: { stt: "local", language: "auto", ttsHebrew: "system" }, providers: [] },
    paths: { root: "/data" },
    kesherd: { target: async () => ({ url, token: TOKEN }) },
    whisper: { status: async () => ({ engine: true, model: "base" }) },
    saveConfig: async () => undefined,
    f5Hebrew: { stop: () => undefined },
  } as unknown as KesherServices;
}

const refused = { error: "No Hebrew voice on this computer is chosen.", code: "off" };

test("tts: kesherd's refusal is the answer while it is on; the app's own when it is off", async () => {
  const k = await fakeKesherd(409, JSON.stringify(refused));
  try {
    for (const enabled of [true, false]) {
      const app = Fastify();
      await speechRoutes(app, services(enabled, k.url));
      const r = await app.inject({ method: "POST", url: "/api/speech/tts", payload: { text: "שלום", provider: "hebrew" } });
      assert.equal(r.statusCode, 409);
      assert.deepEqual(r.json(), refused);
    }
    assert.equal(k.seen.length, 1, "asked only while on");
    assert.deepEqual([k.seen[0]!.method, k.seen[0]!.url, k.seen[0]!.type], ["POST", "/api/speech/tts", "application/json"]);
    assert.deepEqual(JSON.parse(k.seen[0]!.data!), { text: "שלום", provider: "hebrew" });
  } finally {
    k.close();
  }
});

test("tts: a declined answer (503) leaves the route to the app", async () => {
  const k = await fakeKesherd(503, "{}");
  try {
    const app = Fastify();
    await speechRoutes(app, services(true, k.url));
    const r = await app.inject({ method: "POST", url: "/api/speech/tts", payload: {} });
    assert.equal(r.statusCode, 400);
    assert.deepEqual(r.json(), { error: "No text" });
    assert.equal(k.seen.length, 1);
  } finally {
    k.close();
  }
});

test("the Hebrew voice choice and a short recording ask kesherd, same status and body", async () => {
  const zonos = JSON.stringify({ error: "z", code: "unsupported" });
  const k = await fakeKesherd(409, zonos);
  try {
    const app = Fastify();
    await speechRoutes(app, services(true, k.url));
    const put = await app.inject({ method: "PUT", url: "/api/speech/tts/hebrew", payload: { engine: "zonos" } });
    assert.deepEqual([put.statusCode, put.body], [409, zonos]);
    const short = await app.inject({ method: "POST", url: "/api/speech/transcribe", headers: { "content-type": "audio/wav" }, payload: Buffer.alloc(999) });
    assert.deepEqual([short.statusCode, short.body], [409, zonos]);
    assert.deepEqual([k.seen[1]!.url, k.seen[1]!.type, k.seen[1]!.bytes], ["/api/speech/transcribe", "audio/wav", 999]);
    // A recording of a size the app reads is not put to kesherd.
    await app.inject({ method: "POST", url: "/api/speech/transcribe?partial=1", headers: { "content-type": "audio/wav" }, payload: Buffer.alloc(4000) });
    assert.equal(k.seen.length, 2);
  } finally {
    k.close();
  }
});

test("a 200, a dead kesherd and a bad address are left to the app", async () => {
  const o = (fetchStatus: number) => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: (async () => new Response("{}", { status: fetchStatus })) as typeof fetch });
  assert.equal(await askKesherdRefusal("POST", "/api/speech/tts", "application/json", "{}", "/data", o(200)), undefined);
  assert.deepEqual(await askKesherdRefusal("POST", "/api/speech/tts", "application/json", "{}", "/data", o(400)), { status: 400, body: "{}" });
  assert.equal(await askKesherdRefusal("POST", "/api/speech/tts", "application/json", "{}", "/data", { ...o(400), enabled: false }), undefined);
  assert.equal(await askKesherdRefusal("POST", "/api/speech/tts", "application/json", "{}", "/data", { ...o(400), target: { url: "http://127.0.0.1:1" } }), undefined);
  assert.equal(await askKesherdRefusal("POST", "/api/speech/../x", "application/json", "{}", "/data", o(400)), undefined);
});
