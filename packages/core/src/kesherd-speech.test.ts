import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { askKesherdVerdict, type KesherdServices } from "./kesherd-port.js";
import { speechFromKesherd } from "./kesherd-speech.js";

/** A fake kesherd that answers every POST with one status and body, and keeps what it was sent. */
async function fake(status: number, body: string): Promise<{ server: Server; url: string; seen: Array<{ url?: string; body: string }> }> {
  const seen: Array<{ url?: string; body: string }> = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      seen.push({ ...(req.url ? { url: req.url } : {}), body: text });
      res.writeHead(status, { "content-type": "application/json" }).end(body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${port}`, seen };
}

const services = (url: string | undefined, enabled = true): KesherdServices =>
  ({ config: { kesherd: { enabled } }, paths: { root: "data" }, kesherd: url ? { target: async () => ({ url, token: "tok-0123456789" }) } : undefined }) as unknown as KesherdServices;

const reply = () => {
  const out: { code?: number; type?: string; sent?: string } = {};
  const r = {
    code(c: number) {
      out.code = c;
      return r;
    },
    type(t: string) {
      out.type = t;
      return r;
    },
    send(b: string) {
      out.sent = b;
      return r;
    },
  };
  return { r: r as never, out };
};

test("a refusal of kesherd is sent with its status, and the body is the one the app would send", async () => {
  const f = await fake(400, '{"error":"Nothing to translate."}');
  try {
    const { r, out } = reply();
    assert.equal(await speechFromKesherd("/api/translate", { text: "  " }, services(f.url), r), true);
    assert.deepEqual(out, { code: 400, type: "application/json; charset=utf-8", sent: '{"error":"Nothing to translate."}' });
    assert.deepEqual(f.seen, [{ url: "/api/translate", body: '{"text":"  "}' }]);
  } finally {
    f.server.close();
  }
});

test("a 409 with its code and an empty 200 pass on", async () => {
  const f = await fake(409, '{"error":"x","code":"off"}');
  const g = await fake(200, '{"say":""}');
  try {
    assert.deepEqual(await askKesherdVerdict("/api/speech/tts", services(f.url), { method: "POST", body: {} }), { status: 409, body: '{"error":"x","code":"off"}' });
    assert.deepEqual(await askKesherdVerdict("/api/voice/c1/summary", services(g.url), { method: "POST", body: {} }), { status: 200, body: '{"say":""}' });
  } finally {
    f.server.close();
    g.server.close();
  }
});

test("declined (503), kesherd off or no kesherd: the app answers itself", async () => {
  const f = await fake(503, '{"declined":true}');
  try {
    const { r, out } = reply();
    assert.equal(await speechFromKesherd("/api/speech/tts", { text: "a" }, services(f.url), r), false);
    assert.equal(await speechFromKesherd("/api/speech/tts", { text: "a" }, services(f.url, false), r), false);
    assert.equal(await speechFromKesherd("/api/speech/tts", { text: "a" }, services(undefined), r), false);
    assert.deepEqual(out, {});
    assert.equal(f.seen.length, 1);
  } finally {
    f.server.close();
  }
});
