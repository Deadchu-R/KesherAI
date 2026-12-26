/** The speech, voice and translate routes ask kesherd first and answer the same with it on and off (K77). */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import Fastify from "fastify";
import { askKesherdRefusal, sendJsonRefusal, type KesherdServices } from "./kesherd-port.js";

const TOKEN = "test-token-0123456789";

/** A fake kesherd on a free loopback port; `answer` decides each request. It records what it was sent. */
async function fakeKesherd(answer: (path: string, body: string) => { status: number; body: string }) {
  const seen: Array<{ method?: string; path?: string; type?: string; auth?: string; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      seen.push({ method: req.method, path: req.url, type: req.headers["content-type"], auth: req.headers.authorization, body });
      const a = answer(req.url ?? "", body);
      res.writeHead(a.status, { "content-type": "application/json" }).end(a.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url, seen, close: () => server.close() };
}

/** Services with kesherd on or off; only what the helper reads. */
const services = (url: string, enabled: boolean): KesherdServices =>
  ({ config: { kesherd: { enabled } }, paths: { root: "data-folder" }, kesherd: { target: async () => ({ url, token: TOKEN }) } }) as unknown as KesherdServices;

/** The translate route's refusal, as a tiny app: kesherd first, then the app's own answer. */
function app(s: KesherdServices) {
  const f = Fastify();
  f.post<{ Body: { text?: unknown } }>("/api/translate", async (req, reply) => {
    if (await sendJsonRefusal(s, req, reply)) return reply;
    return reply.code(400).send({ error: "Nothing to translate." });
  });
  return f;
}

test("kesherd's 400 reaches the page as the app's own answer would (K77)", async (t) => {
  const k = await fakeKesherd(() => ({ status: 400, body: JSON.stringify({ error: "Nothing to translate." }) }));
  t.after(k.close);
  const request = { method: "POST", url: "/api/translate", payload: { text: "  " } } as const;
  const on = await app(services(k.url, true)).inject(request);
  const off = await app(services(k.url, false)).inject(request);
  assert.equal(on.statusCode, off.statusCode);
  assert.equal(on.body, off.body);
  assert.equal(k.seen.length, 1, "only the request with kesherd on was sent");
  assert.deepEqual(k.seen[0], { method: "POST", path: "/api/translate", type: "application/json", auth: `Bearer ${TOKEN}`, body: JSON.stringify({ text: "  " }) });
});

test("a declined route is answered by the app (K77)", async (t) => {
  for (const status of [503, 404, 500, 502]) {
    const k = await fakeKesherd(() => ({ status, body: JSON.stringify({ error: "left to the app" }) }));
    t.after(k.close);
    const r = await app(services(k.url, true)).inject({ method: "POST", url: "/api/translate", payload: { text: "hello" } });
    assert.equal(r.statusCode, 400, String(status));
    assert.equal(r.body, JSON.stringify({ error: "Nothing to translate." }));
  }
});

test("a recording goes to kesherd as it came, with its own type (K77)", async (t) => {
  const k = await fakeKesherd(() => ({ status: 400, body: JSON.stringify({ error: "Send a WAV recording as audio/wav." }) }));
  t.after(k.close);
  const asked = await askKesherdRefusal("/api/speech/transcribe", services(k.url, true), { method: "POST", body: Buffer.alloc(10, 1), contentType: "audio/wav" });
  assert.deepEqual(asked, { status: 400, body: JSON.stringify({ error: "Send a WAV recording as audio/wav." }) });
  assert.equal(k.seen[0]?.type, "audio/wav");
  assert.equal(k.seen[0]?.body.length, 10);
});

test("kesherd off or not answering means no answer (K77)", async () => {
  const send = { method: "PUT", body: "{}", contentType: "application/json" } as const;
  assert.equal(await askKesherdRefusal("/api/speech/tts/hebrew", services("http://127.0.0.1:9", false), send), undefined);
  assert.equal(await askKesherdRefusal("/api/speech/tts/hebrew", services("http://127.0.0.1:9", true), send), undefined);
});
