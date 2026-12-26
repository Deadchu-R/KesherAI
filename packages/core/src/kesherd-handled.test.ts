/** A route kesherd answered does none of its own work: a sent reply is a thenable, so awaiting it gives undefined. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { askKesherdFor, kesherdSender, sendFromKesherd } from "./kesherd-port.js";
import { Pages } from "./pages.js";
import { canvasRoutes } from "./routes/canvas.js";
import { civitaiRoutes } from "./routes/civitai.js";
import { comfyRoutes } from "./routes/comfy.js";
import { pagesRoutes } from "./routes/pages.js";

/**
 * A fake kesherd that answers everything, an app that uses it, and a count of what the app did itself: requests to the
 * web, to ComfyUI's queue, and Fastify's "Reply was already sent" warnings.
 */
async function setup(t: TestContext) {
  const own: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === "/queue") own.push("comfy queue");
    const body = '{"from":"kesherd"}';
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) }).end(body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (to: string | URL | Request, init?: RequestInit) => {
    if (String(to).startsWith(url)) return real(to, init);
    own.push(`web ${String(to)}`);
    return new Response(null, { status: 500 });
  });
  const warnings: string[] = [];
  const app = Fastify({ logger: { level: "warn", stream: { write: (line: string) => void warnings.push(line) } } });
  const dir = await mkdtemp(join(tmpdir(), "kesherd-handled-"));
  t.after(async () => {
    await app.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const s = {
    config: { kesherd: { enabled: true }, comfyui: {}, civitai: {} },
    paths: { root: dir },
    kesherd: { target: async () => ({ url, token: "test-token-0123456789" }) },
    comfy: { status: () => ({ url, installed: true, managed: false, running: false }) },
  } as never;
  /** The route gives kesherd's answer, once. */
  const answered = async (path: string) => {
    const r = await app.inject({ url: path });
    assert.equal(r.statusCode, 200, `${path}: ${r.body}`);
    assert.equal(r.body, '{"from":"kesherd"}', path);
  };
  const clean = () => {
    assert.deepEqual(own, [], "the app did the work again");
    assert.deepEqual(warnings.filter((w) => /already sent/i.test(w)), []);
  };
  return { app, s, dir, url, own, answered, clean };
}

test("the send helpers say whether kesherd handled the request", async (t) => {
  const { app, s } = await setup(t);
  const said: unknown[] = [];
  app.get("/read", async (req, reply) => {
    said.push(await sendFromKesherd(async () => "{}", req.url, reply));
    return reply;
  });
  app.get("/bytes", async (req, reply) => {
    said.push(await kesherdSender(s)(req.url, reply));
    return reply;
  });
  app.get("/none", async (req, reply) => {
    said.push(await sendFromKesherd(undefined, req.url, reply), await sendFromKesherd(async () => undefined, req.url, reply));
    return {};
  });
  for (const url of ["/read", "/bytes", "/none"]) await app.inject({ url });
  assert.deepEqual(said, [true, true, false, false]);
});

test("a route with a fallback after ?? does not read the store when kesherd answered", async (t) => {
  const { app, s, dir, answered, clean } = await setup(t);
  const pages = new Pages(join(dir, "pages"));
  const list = t.mock.method(pages, "list");
  const get = t.mock.method(pages, "get");
  await pagesRoutes(app, s, pages, (u) => askKesherdFor(u, s));
  await answered("/api/pages");
  await answered("/api/pages/abc");
  assert.equal(list.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 0);
  clean();
});

test("a route that returns early does not go on when kesherd answered", async (t) => {
  const { app, s, answered, clean } = await setup(t);
  let reads = 0;
  await canvasRoutes(app, { get: async () => void reads++ } as never, () => undefined, (u) => askKesherdFor(u, s));
  await civitaiRoutes(app, s);
  await comfyRoutes(app, s);
  await answered("/api/canvases/abc");
  await answered("/api/civitai/loras?q=a");
  await answered("/api/civitai/image?url=https%3A%2F%2Fimage.civitai.com%2Fa%2Fwidth%3D450%2Fb.jpeg");
  await answered("/api/comfy/live");
  await answered("/api/comfy");
  assert.equal(reads, 0);
  clean();
});

test("no route takes a send helper's answer as a value to fall back from", async () => {
  const dir = join(import.meta.dirname, "routes");
  const wrong: string[] = [];
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".ts"))) {
    (await readFile(join(dir, name), "utf8")).split("\n").forEach((line, i) => {
      if (/(sendFromKesherd\(|await fromKesherd\??\.?\(|await kesherdFile\??\.?\()/.test(line) && !/kesherdOr\(|if \(.*await /.test(line)) wrong.push(`${name}:${i + 1}`);
    });
  }
  assert.deepEqual(wrong, []);
});
