/** The speech, voice and translate refusals with kesherd (K77): what is sent to it, and that it answers as the app does. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { speechRoutes } from "./routes/speech.js";
import { translateRoutes } from "./routes/translate.js";
import { voiceRoutes } from "./routes/voice.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A server on a free loopback port. */
async function listen(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

/** The three route files over services that have only what a refusal reads. */
async function app(enabled: boolean, url: string, data = "data-folder") {
  const s = {
    config: { kesherd: { enabled }, speech: { stt: "local", language: "auto", ttsHebrew: "system" }, providers: [] },
    paths: { root: data },
    kesherd: { target: async () => ({ url, token: TOKEN }) },
  } as unknown as KesherServices;
  const f = Fastify();
  await speechRoutes(f, s);
  await translateRoutes(f, s);
  voiceRoutes(f, s);
  return f;
}

type Method = "PUT" | "POST";
/** Each refusal kesherd is asked about: the request, and the body the app sends on. */
const ASKED: ReadonlyArray<[Method, string, object, string, object]> = [
  ["POST", "/api/speech/tts", {}, "/api/speech/tts", { text: "" }],
  ["POST", "/api/speech/tts", { text: "שלום פרטי", provider: "hebrew", voice: "v" }, "/api/speech/tts", { text: "x", provider: "hebrew" }],
  ["PUT", "/api/speech/tts/hebrew", { engine: "my own words" }, "/api/speech/tts/hebrew", { engine: "" }],
  ["PUT", "/api/speech/tts/hebrew", { engine: "zonos" }, "/api/speech/tts/hebrew", { engine: "zonos" }],
  ["POST", "/api/voice/chat-17/turn", { text: "   ", cutOff: "words said" }, "/api/voice/-/turn", { text: "" }],
  ["POST", "/api/voice/chat-17/summary", { text: "\n", he: true }, "/api/voice/-/summary", { text: "" }],
  ["POST", "/api/translate", { text: " ", to: "en" }, "/api/translate", { text: "" }],
];

test("kesherd is asked with no text or chat id, and the app answers when it is off or declines (K77)", async (t) => {
  const seen: string[] = [];
  const fake = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push(`${req.method} ${req.url} ${body}`);
      res.writeHead(503, { "content-type": "application/json" }).end(`{"error":"declined"}`);
    });
  });
  const url = `http://127.0.0.1:${await listen(fake)}`;
  t.after(() => fake.close());
  const on = await app(true, url);
  const off = await app(false, url);
  for (const [method, path, payload, asked, sent] of ASKED) {
    const own = await off.inject({ method, url: path, payload });
    assert.equal(seen.length, 0, "off makes no request");
    const r = await on.inject({ method, url: path, payload });
    assert.deepEqual([r.statusCode, r.body], [own.statusCode, own.body], path);
    assert.deepEqual(seen.splice(0), [`${method} ${asked} ${JSON.stringify(sent)}`]);
  }
  // What the app does not refuse is not put to kesherd.
  await on.inject({ method: "POST", url: "/api/translate", payload: { text: "private words" } });
  assert.equal(seen.length, 0);
});

test("kesherd refuses speech, voice and translate requests as the app does (K77)", { skip }, async (t) => {
  const free = createServer();
  const port = await listen(free);
  free.close();
  const dir = await mkdtemp(join(tmpdir(), "kesherd-speech "));
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) };
  await writeFile(join(dir, "config.json"), JSON.stringify({ speech: { ttsHebrew: "system" } }));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const real = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = real;
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 1200 && !(await real(url).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
  const answered: number[] = [];
  globalThis.fetch = async (input, init) => {
    const r = await real(input, init);
    answered.push(r.status);
    return r;
  };
  const off = await app(false, url, dir);
  const on = await app(true, url, dir);
  const direct = (method: Method, path: string, type: string, body: string | Uint8Array) =>
    real(`${url}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(dir), "content-type": type }, body });
  for (const [method, path, payload] of ASKED) {
    const own = await off.inject({ method, url: path, payload });
    const r = await on.inject({ method, url: path, payload });
    assert.deepEqual([r.statusCode, r.body], [own.statusCode, own.body], path);
    assert.deepEqual(answered.splice(0), [own.statusCode], `${path}: kesherd's answer`);
    // The request as it arrived gets the same answer from kesherd.
    const k = await direct(method, path, "application/json", JSON.stringify(payload));
    assert.deepEqual([k.status, await k.text()], [own.statusCode, own.body], path);
  }
  // The refusals the app keeps (they would send audio or a long text), on the same input.
  const kept: ReadonlyArray<[string, string, Buffer]> = [
    ["/api/speech/transcribe", "audio/wav", Buffer.alloc(999)],
    ["/api/translate", "application/json", Buffer.from(JSON.stringify({ text: "a".repeat(20_001) }))],
  ];
  for (const [path, type, body] of kept) {
    const own = await off.inject({ method: "POST", url: path, headers: { "content-type": type }, payload: body });
    const k = await direct("POST", path, type, new Uint8Array(body));
    assert.deepEqual([k.status, await k.text()], [own.statusCode, own.body], path);
  }
});
