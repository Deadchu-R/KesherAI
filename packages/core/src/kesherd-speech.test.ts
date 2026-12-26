/** The voice and translate refusals asked of kesherd (K77): its answer while it is on, the app's own when it is off or declines. */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { FastifyReply } from "fastify";
import type { KesherdServices } from "./kesherd-port.js";
import { refusalFromKesherd } from "./kesherd-speech.js";

process.env.KESHERD_TOKEN = "test-token-0123456789";

/** A stand-in for kesherd that answers every request with one status and body, and keeps what it was sent. */
async function fake(status: number, body: string): Promise<{ server: Server; url: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let got = "";
    req.on("data", (c) => (got += c));
    req.on("end", () => {
      seen.push(`${req.method} ${req.url} ${got}`);
      res.writeHead(status, { "content-type": "application/json" }).end(body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const services = (enabled: boolean, url: string): KesherdServices => ({ config: { kesherd: { enabled, url } }, paths: { root: "." }, kesherd: undefined }) as unknown as KesherdServices;

/** A reply that records what was sent. */
function reply(): { r: FastifyReply; sent: { code?: number; body?: string } } {
  const sent: { code?: number; body?: string } = {};
  const r = {
    code: (c: number) => ((sent.code = c), r),
    type: () => r,
    send: (b: string) => ((sent.body = b), r),
  } as unknown as FastifyReply;
  return { r, sent };
}

test("a refusal of kesherd is sent with its status and body", async (t) => {
  const f = await fake(400, JSON.stringify({ error: "Say something first." }));
  t.after(() => f.server.close());
  const { r, sent } = reply();
  assert.equal(await refusalFromKesherd("/api/voice/c1/turn", services(true, f.url), { text: " " }, r), true);
  assert.deepEqual(sent, { code: 400, body: '{"error":"Say something first."}' });
  assert.equal(f.seen[0], 'POST /api/voice/c1/turn {"text":" "}');
});

test("the empty summary and the translate refusals are passed on", async (t) => {
  const f = await fake(200, '{"say":""}');
  t.after(() => f.server.close());
  const a = reply();
  assert.equal(await refusalFromKesherd("/api/voice/c1/summary", services(true, f.url), { text: "" }, a.r), true);
  assert.deepEqual(a.sent, { code: 200, body: '{"say":""}' });
  const long = await fake(400, JSON.stringify({ error: "The text is too long (at most 20000 characters)." }));
  t.after(() => long.server.close());
  const b = reply();
  assert.equal(await refusalFromKesherd("/api/translate", services(true, long.url), { text: "x" }, b.r), true);
  assert.equal(b.sent.code, 400);
});

test("kesherd off, declining, or giving another answer leaves the route to the app", async (t) => {
  const f = await fake(400, JSON.stringify({ error: "Say something first." }));
  const declined = await fake(503, '{"error":"declined"}');
  const other = await fake(400, '{"error":"bad request"}');
  t.after(() => [f, declined, other].forEach((x) => x.server.close()));
  const off = reply();
  assert.equal(await refusalFromKesherd("/api/voice/c1/turn", services(false, f.url), {}, off.r), false);
  assert.equal(f.seen.length, 0, "off makes no request");
  assert.equal(await refusalFromKesherd("/api/voice/c1/turn", services(true, declined.url), {}, reply().r), false);
  assert.equal(await refusalFromKesherd("/api/translate", services(true, other.url), {}, reply().r), false);
  assert.equal(off.sent.code, undefined);
});
