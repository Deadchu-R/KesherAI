import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { kesherdSender, type KesherdServices } from "./kesherd-port.js";
import { webImageRoutes } from "./routes/web-image.js";

/** The real kesherd refuses a local server, so a fake one stands in; the fetch is tested in port/web_image.rs. */
test("a web picture comes from kesherd only while it is on, and the app fetches when kesherd declines", async (t) => {
  const asked: string[] = [];
  const kesherd = Fastify();
  t.after(() => kesherd.close());
  kesherd.get("/v1/version", async () => ({ name: "kesherd", version: "0.1.0" }));
  kesherd.get("/v1/health", async () => ({ ok: true }));
  let declines = false;
  kesherd.get<{ Querystring: { url: string } }>("/api/web/image", async (req, reply) => {
    asked.push(req.query.url);
    return declines ? reply.code(404).send() : reply.type("image/png").send(Buffer.from("PNG"));
  });
  const url = await kesherd.listen({ port: 0, host: "127.0.0.1" });
  const config = { kesherd: { enabled: true, url, token: "t" } };
  process.env.KESHERD_TOKEN = "t";
  t.after(() => delete process.env.KESHERD_TOKEN);

  // The app's own fetch to the web; requests to the fake kesherd go through.
  const real = globalThis.fetch;
  const fetched: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL | string, init?: RequestInit) => {
    if (String(input).startsWith(url)) return real(input, init);
    fetched.push(String(input));
    return new Response("OWN", { headers: { "content-type": "image/png" } });
  });
  const app = Fastify();
  t.after(() => app.close());
  await webImageRoutes(app, kesherdSender({ config, paths: { root: "/nowhere" } } as unknown as KesherdServices));
  // A public address as written, so the route's DNS lookup needs no network.
  const ask = () => app.inject(`/api/web/image?url=${encodeURIComponent("https://93.184.215.14/a b.png")}`);

  const moved = await ask();
  assert.deepEqual([moved.body, moved.headers["content-type"], moved.headers["cache-control"]], ["PNG", "image/png", "max-age=3600"]);
  assert.deepEqual(asked, ["https://93.184.215.14/a%20b.png"]);
  assert.deepEqual(fetched, []);

  declines = true;
  const own = await ask();
  assert.deepEqual([own.body, own.headers["content-type"], own.headers["cache-control"]], ["OWN", "image/png", "max-age=3600"]);

  // Off (the default): kesherd is not asked. A private address never leaves the app's own check.
  config.kesherd.enabled = false;
  assert.equal((await ask()).body, "OWN");
  assert.equal((await app.inject("/api/web/image?url=https%3A%2F%2F127.0.0.1%2Fa.png")).statusCode, 400);
  assert.equal(asked.length, 2);
});
