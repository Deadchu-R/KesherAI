import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { registerRemoteAuth } from "./auth.js";
import { installRustForward, type RustForwardGroup } from "./rust-forward.js";
import { createKesherServer } from "./server.js";

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A kesherd that notes what it was asked and answers what it was told to (`status` 0: never answers). */
async function fakeKesherd() {
  const seen: Seen[] = [];
  const answer: { status: number; body: string; location?: string } = { status: 200, body: '{"from":"kesherd"}' };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (!answer.status) return;
      res.writeHead(answer.status, { "content-type": "application/json", ...(answer.location ? { location: answer.location } : {}) }).end(answer.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done())));
  return { url, seen, answer, close };
}

const GROUPS: readonly RustForwardGroup[] = [
  {
    id: "demo",
    routes: [
      { method: "GET", url: "/api/demo/:id", allow: "hooks", headers: (req) => ({ "x-kesher-folder": "a b", authorization: "no", "x-kesher-data": String(req.method) }) },
      { method: "POST", url: "/api/demo", allow: "hooks", timeoutMs: 300 },
      { method: "GET", url: "/api/only-here", allow: (req) => req.ip === "127.0.0.1" },
    ],
  },
];

/** The server's auth hook, a later app preHandler and a route's own preHandler, as in the real server. */
async function makeApp(kesherdUrl: string, kesherd: { enabled: boolean; owners?: Record<string, string> } = { enabled: true, owners: { demo: "kesherd" } }) {
  const app = Fastify();
  const own: string[] = [];
  installRustForward(app, { settings: () => kesherd, where: () => ({ target: { url: kesherdUrl, token: "kesherd-token" } }), dataDir: "/data", groups: GROUPS });
  registerRemoteAuth(app, () => "remote-token");
  app.get<{ Params: { id: string } }>("/api/demo/:id", { preHandler: async (req, reply) => (req.params.id === "forbidden" ? reply.code(403).send({ error: "route" }) : undefined) }, async (req) => (own.push(req.url), { from: "app" }));
  app.post("/api/demo", async (req) => (own.push(req.url), { from: "app" }));
  app.get("/api/only-here", async (req) => (own.push(req.url), req.ip === "127.0.0.1" ? { from: "app" } : { from: "app, its own check" }));
  app.addHook("preHandler", async (req, reply) => {
    if (req.headers["x-block"]) return reply.code(403).send({ error: "app hook" });
  });
  await app.ready();
  return { app, own, kesherd };
}

test("a request that passes every check is answered by kesherd, written anew", async () => {
  const fake = await fakeKesherd();
  const { app, own } = await makeApp(fake.url);
  try {
    const r = await app.inject({ method: "GET", url: "/api/demo/7?q=1&token=remote-token&%74oken=x", remoteAddress: "10.0.0.5", headers: { authorization: "Bearer remote-token", cookie: "c=1", "x-kesher-projects": "forged", origin: "http://pc.test", host: "pc.test" } });
    assert.deepEqual([r.statusCode, r.json()], [200, { from: "kesherd" }]);
    assert.deepEqual(own, []);
    const [asked] = fake.seen;
    assert.equal(asked!.url, "/api/demo/7?q=1");
    assert.equal(asked!.headers.authorization, "Bearer kesherd-token");
    assert.equal(asked!.headers["x-kesher-data"], encodeURIComponent("/data"));
    assert.equal(asked!.headers["x-kesher-folder"], "a%20b");
    for (const name of ["cookie", "x-kesher-projects", "origin"]) assert.equal(asked!.headers[name], undefined, name);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a refused request is never forwarded", async () => {
  const fake = await fakeKesherd();
  const { app, own } = await makeApp(fake.url);
  try {
    const remoteAddress = "10.0.0.9";
    const cases = [
      { url: "/api/demo/1", remoteAddress },
      { url: "/api/demo/1?token=wrong", remoteAddress },
      { url: "/api/demo/1", headers: { origin: "https://evil.example" } },
      { url: "/api/demo/forbidden" },
      { url: "/api/demo/1", headers: { "x-block": "1" } },
      { url: "/api/demo/forbidden", remoteAddress, headers: { authorization: "Bearer remote-token" } },
    ];
    for (const c of cases) {
      const r = await app.inject({ method: "GET", ...c });
      assert.ok(r.statusCode === 401 || r.statusCode === 403, `${c.url}: ${r.statusCode}`);
    }
    // Too many wrong tokens: locked out, and still nothing forwarded.
    for (let i = 0; i < 25; i++) await app.inject({ method: "POST", url: "/api/demo", remoteAddress, payload: {} });
    assert.equal((await app.inject({ method: "POST", url: "/api/demo", remoteAddress, payload: {} })).statusCode, 429);
    assert.equal(fake.seen.length, 0);
    assert.deepEqual(own, []);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("off unless the main toggle is on and the group is kesherd's", async () => {
  const fake = await fakeKesherd();
  try {
    for (const settings of [{ enabled: false, owners: { demo: "kesherd" } }, { enabled: true }, { enabled: true, owners: { demo: "app", other: "kesherd" } }]) {
      const { app } = await makeApp(fake.url, settings);
      assert.deepEqual((await app.inject({ method: "GET", url: "/api/demo/1" })).json(), { from: "app" });
      await app.close();
    }
    // Turned off while running: back to the app at once. A new owner waits for the next start.
    const { app, kesherd } = await makeApp(fake.url);
    kesherd.enabled = false;
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/demo/1" })).json(), { from: "app" });
    await app.close();
    assert.equal(fake.seen.length, 0);
  } finally {
    await fake.close();
  }
});

test("the handler's own check and a path that could be read two ways stay with the app", async () => {
  const fake = await fakeKesherd();
  const { app } = await makeApp(fake.url);
  try {
    const r = await app.inject({ method: "GET", url: "/api/only-here", remoteAddress: "10.0.0.5", headers: { authorization: "Bearer remote-token" } });
    assert.deepEqual(r.json(), { from: "app, its own check" });
    for (const url of ["/api/demo/a%2Fb", "/api/demo/x%2E%2E", "/api/%64emo/1", "/api/demo/a%5Cb"]) {
      assert.deepEqual((await app.inject({ method: "GET", url })).json(), { from: "app" }, url);
    }
    assert.equal(fake.seen.length, 0);
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/only-here" })).json(), { from: "kesherd" });
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a change: the body goes on, and the app makes it only when kesherd surely did not", async () => {
  const fake = await fakeKesherd();
  const { app, own } = await makeApp(fake.url);
  const post = async () => {
    const r = await app.inject({ method: "POST", url: "/api/demo", payload: { a: 1 } });
    return [r.statusCode, (r.json() as { from?: string }).from];
  };
  try {
    assert.deepEqual(await post(), [200, "kesherd"]);
    assert.equal(fake.seen[0]!.body, '{"a":1}');
    for (const [status, expected] of [[409, [409, "kesherd"]], [404, [200, "app"]], [501, [200, "app"]], [500, [502, undefined]], [0, [502, undefined]]] as const) {
      fake.answer.status = status;
      own.length = 0;
      assert.deepEqual(await post(), expected, String(status));
      assert.equal(own.length, expected[1] === "app" ? 1 : 0, String(status));
    }
    // A redirect is not followed with the token.
    Object.assign(fake.answer, { status: 307, location: "/elsewhere" });
    fake.seen.length = 0;
    assert.deepEqual(await post(), [502, undefined]);
    assert.equal(fake.seen.length, 1);
    // A body that is not JSON is the app's.
    fake.seen.length = 0;
    await app.inject({ method: "POST", url: "/api/demo", payload: "text", headers: { "content-type": "text/plain" } });
    assert.equal(fake.seen.length, 0);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("kesherd down: the app answers reads and changes", async () => {
  const fake = await fakeKesherd();
  await fake.close();
  const { app } = await makeApp(fake.url);
  try {
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/demo/1" })).json(), { from: "app" });
    assert.deepEqual((await app.inject({ method: "POST", url: "/api/demo", payload: {} })).json(), { from: "app" });
  } finally {
    await app.close();
  }
});

test("routes with their own keys or for guests may not be listed, and no route twice", () => {
  const install = (groups: RustForwardGroup[]) => () => installRustForward(Fastify(), { settings: () => ({ enabled: false }), where: () => ({ target: { url: "" } }), dataDir: "", groups });
  for (const url of ["/api/pair", "/api/guest/x", "/api/join/:token", "/api/quick-run/:code", "/api/google/callback", "/api/engines/app/key", "/api/engines/app/load", "/api/plugin-files/:token/*", "/api/x/*", "/v1/models", "/mcp", "/comfy-ui/x"]) {
    assert.throws(install([{ id: "demo", routes: [{ method: "GET", url, allow: "hooks" }] }]), /may not be forwarded/, url);
  }
  const twice = { method: "GET" as const, url: "/api/x", allow: "hooks" as const };
  assert.throws(install([{ id: "a", routes: [twice] }, { id: "b", routes: [twice] }]), /listed twice/);
});

test("in the real server: forwarded after its auth hook only, and only for an owned group", async () => {
  const fake = await fakeKesherd();
  const groups: RustForwardGroup[] = [{ id: "demo", routes: [{ method: "GET", url: "/api/plugins", allow: "hooks" }] }];
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-forward-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: true, owners: { demo: "kesherd" } }, remote: { token: "remote-token" } }));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], rustForwards: groups, kesherd: { target: async () => ({ url: fake.url, token: "kesherd-token" }) } });
  try {
    const asked = () => fake.seen.filter((s) => s.url === "/api/plugins").length;
    const refused = await server.app.inject({ method: "GET", url: "/api/plugins", remoteAddress: "10.0.0.5" });
    assert.equal(refused.statusCode, 401);
    const site = await server.app.inject({ method: "GET", url: "/api/plugins", headers: { origin: "https://evil.example" } });
    assert.equal(site.statusCode, 403);
    assert.equal(asked(), 0);
    const ok = await server.app.inject({ method: "GET", url: "/api/plugins" });
    assert.deepEqual(ok.json(), { from: "kesherd" });
    assert.equal(asked(), 1);
  } finally {
    await server.app.close();
    await fake.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
});
