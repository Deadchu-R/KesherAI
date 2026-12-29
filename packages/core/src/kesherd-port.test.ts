import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { openHistoryStore } from "./history-db.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { historyRoutes } from "./routes/history.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

test("a moved route: asked only when on, only a 200 is taken, dot segments stay here", async () => {
  const { f, calls } = fakeFetch(() => new Response('{"a":1}'));
  assert.equal(await askKesherdRoute("/api/history?q=%D7%90", "/data & more", { enabled: true, target, fetch: f }), '{"a":1}');
  assert.equal(calls[0]!.url, "http://127.0.0.1:7429/api/history?q=%D7%90");
  assert.deepEqual(calls[0]!.headers, { authorization: `Bearer ${TOKEN}`, "x-kesher-data": "%2Fdata%20%26%20more" });
  assert.equal(await askKesherdRoute("/api/history", "/d", { enabled: false, target, fetch: f }), undefined);
  assert.equal(await askKesherdRoute("/api/history/chat/%2e%2e", "/d", { enabled: true, target, fetch: f }), undefined);
  assert.equal(await askKesherdRoute("/api/history", "/d", { enabled: true, target: { url: "http://192.168.1.2:1", token: TOKEN }, fetch: f }), undefined);
  assert.equal(calls.length, 1);
  for (const status of [204, 404, 503]) {
    assert.equal(await askKesherdRoute("/api/history", "/d", { enabled: true, target, fetch: fakeFetch(() => new Response(null, { status })).f }), undefined);
  }
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the history routes: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-port "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const store = await openHistoryStore(dir);
  t.after(async () => {
    await stopChild(child);
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 1; i <= 5; i++) await store.put({ kind: i % 2 ? "chat" : "task", id: `id ${i}`, title: `Title ${i} 100%`, updatedAt: `2026-03-0${i}T10:00:00.000Z`, text: `${"מילים ".repeat(40)}needle_${i}\n\t"q" \\ 😀`, ...(i > 2 ? { meta: { n: i, x: 0.5, list: [null, true] } } : {}) });
  await store.remove("chat", "id 1");
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  for (let i = 0; i < 100 && (await askKesherdRoute("/api/history", dir, options)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  const app = Fastify();
  await historyRoutes(app, store);
  for (const url of ["/api/history", "/api/history?kind=task&limit=1", "/api/history?q=NEEDLE_3", "/api/history?q=100%25&before=2026-03-04", "/api/history/changes", "/api/history/changes?since=3&limit=2", "/api/history/chat/id%203"]) {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, url);
    assert.equal(await askKesherdRoute(url, dir, options), here.body, url);
  }
});
