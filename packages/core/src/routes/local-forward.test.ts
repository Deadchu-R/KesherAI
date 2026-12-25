import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { forwardToLocal } from "./local-forward.js";

test("forwards method, body and query, drops who asked, keeps redirects under the prefix", async (t) => {
  const other = createServer((req, res) => {
    if (req.url === "/go") return void res.writeHead(302, { location: "/there" }).end();
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => res.writeHead(201, { "content-type": "text/plain", "x-seen": "1" }).end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body })));
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const app = Fastify();
  await forwardToLocal(app, "/comfy-ui", () => `http://127.0.0.1:${(other.address() as AddressInfo).port}`, async (req, reply) => {
    if (req.headers["x-no"]) return reply.code(401).send("no");
  });
  // Routes of the app itself still get their JSON body parsed.
  app.post("/api/x", async (req) => req.body);
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(async () => {
    await app.close();
    other.closeAllConnections();
    other.close();
  });

  const res = await fetch(`${url}/comfy-ui/a/b?x=%20y`, { method: "POST", headers: { "content-type": "application/json", cookie: "k=1", authorization: "Bearer t", origin: "http://a" }, body: '{"a":1}' });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("x-seen"), "1");
  const seen = (await res.json()) as { method: string; url: string; headers: Record<string, string>; body: string };
  assert.deepEqual([seen.method, seen.url, seen.body], ["POST", "/a/b?x=%20y", '{"a":1}']);
  assert.deepEqual([seen.headers.cookie, seen.headers.authorization, seen.headers.origin], [undefined, undefined, undefined]);

  for (const path of ["/comfy-ui", "/comfy-ui/", "/comfy-ui//elsewhere.example/p"]) {
    const got = (await (await fetch(`${url}${path}`)).json()) as { url: string };
    assert.equal(got.url, path.slice("/comfy-ui".length) || "/");
  }

  const moved = await fetch(`${url}/comfy-ui/go`, { redirect: "manual" });
  assert.equal(moved.headers.get("location"), "/comfy-ui/there");
  assert.equal((await fetch(`${url}/comfy-ui/a`, { headers: { "x-no": "1" } })).status, 401);
  const own = await fetch(`${url}/api/x`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"b":2}' });
  assert.deepEqual(await own.json(), { b: 2 });
});

test("answers 502 when the other server is not there", async (t) => {
  const app = Fastify();
  await forwardToLocal(app, "/comfy-ui", () => "http://127.0.0.1:1", async () => undefined);
  t.after(() => app.close());
  assert.equal((await app.inject({ url: "/comfy-ui/" })).statusCode, 502);
});
