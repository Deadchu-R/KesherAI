import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { HomeNet, type HomeSend } from "./home-net.js";
import { homeNetRoutes } from "./routes/home-net.js";
import { markPairedDevice } from "./request-origin.js";
import { registerRemoteAuth } from "./auth.js";
import type { KesherServices } from "./services.js";

const names: Record<string, string[]> = { "public.example": ["93.184.216.34"], "nas.example": ["192.168.1.9"], "rebind.example": ["93.184.216.34"] };
const resolve = async (host: string) => names[host] ?? [];

/** A fake network: redirects by address, and the connection's own check of what the name answers. */
function network(redirects: Record<string, string> = {}) {
  const opened: string[] = [];
  const send: HomeSend = async (url, _init, look, refused) => {
    if ((await look(url.hostname)).some(refused)) throw new Error("refused at connect");
    opened.push(url.href);
    const to = redirects[url.href];
    return to ? new Response(null, { status: 302, headers: { location: to } }) : new Response("ok");
  };
  return { opened, send };
}

test("home addresses are blocked until allowed, for that scheme, host and port only", async () => {
  const net = network();
  const guard = new HomeNet(undefined, { resolve, send: net.send });
  const saved = ["http://192.168.1.5:8080/a", "http://nas.example/b"];
  for (const url of saved) await assert.rejects(guard.fetch(url), /blocked|נחסמה/);
  assert.deepEqual(net.opened, []);
  assert.deepEqual(guard.waiting(saved).map((w) => w.origin), ["http://192.168.1.5:8080", "http://nas.example"]);
  await guard.approve("http://192.168.1.5:8080");
  assert.equal(await (await guard.fetch(saved[0]!)).text(), "ok");
  for (const other of ["https://192.168.1.5:8080/a", "http://192.168.1.5/a", "http://192.168.1.6:8080/a"]) await assert.rejects(guard.fetch(other));
  await guard.remove("http://192.168.1.5:8080");
  await assert.rejects(guard.fetch(saved[0]!));
});

test("redirects are checked at every hop; a public page never leads home, allowed or not", async () => {
  const net = network({ "http://public.example/": "http://192.168.1.5/admin", "http://192.168.1.5/": "https://192.168.1.5/", "https://192.168.1.5/": "http://192.168.1.7/" });
  const guard = new HomeNet(undefined, { resolve, send: net.send });
  await guard.approve("http://192.168.1.5");
  await assert.rejects(guard.fetch("http://public.example/"), /redirects|מפנה/);
  assert.ok(!net.opened.includes("http://192.168.1.5/admin"));
  // From an allowed home address on: the next home address waits, and is listed.
  await assert.rejects(guard.fetch("http://192.168.1.5/"), /https:\/\/192\.168\.1\.5/);
  await guard.approve("https://192.168.1.5");
  await assert.rejects(guard.fetch("http://192.168.1.5/"), /192\.168\.1\.7/);
  assert.deepEqual(guard.waiting(["http://192.168.1.5/"]), [{ origin: "http://192.168.1.7", url: "http://192.168.1.5/" }]);
});

test("a name that answers differently the second time is looked up once, so the checked address is the one used", async () => {
  let asked = 0;
  const flip = async () => (asked++ ? ["127.0.0.1"] : ["93.184.216.34"]);
  const got: string[][] = [];
  const guard = new HomeNet(undefined, { resolve: flip, send: async (url, _i, look, refused) => { const ips = await look(url.hostname); got.push(ips); assert.ok(refused("127.0.0.1")); return new Response("ok"); } });
  await guard.fetch("http://rebind.example/");
  assert.deepEqual(got, [["93.184.216.34"]]);
  assert.equal(asked, 1);
  // The next fetch sees the home address and is blocked.
  await assert.rejects(guard.fetch("http://rebind.example/"), /blocked|נחסמה/);
});

test("KesherAI's own port on this computer is never opened", async () => {
  const net = network();
  const guard = new HomeNet(undefined, { resolve, send: net.send, ownPort: 4321 });
  await guard.approve("http://127.0.0.1:4321");
  await assert.rejects(guard.fetch("http://127.0.0.1:4321/api/x"));
  assert.deepEqual(net.opened, []);
});

test("routes: only the owner allows; a saved address is kept and listed; the choice survives a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "homenet-"));
  const file = join(dir, "home-net.json");
  const urls = ["http://router.local/page"];
  const s = { homeNet: new HomeNet(file), knowledge: { list: async () => [{ urls }], reindexAll: async () => undefined }, routines: { list: async () => [{ schedule: { kind: "page", url: "http://10.0.0.2/" } }] } } as unknown as KesherServices;
  const app = Fastify();
  app.addHook("onRequest", async (req) => { if (req.headers["x-test-phone"]) markPairedDevice(req.raw, "Phone", "p1"); });
  await homeNetRoutes(app, s);
  try {
    const listed = (await app.inject({ url: "/api/home-net" })).json() as { waiting: Array<{ origin: string }> };
    assert.deepEqual(listed.waiting.map((w) => w.origin), ["http://router.local", "http://10.0.0.2"]);
    const approve = (headers: Record<string, string>, origin = "http://router.local", remoteAddress = "127.0.0.1") =>
      app.inject({ method: "POST", url: "/api/home-net/approve", headers, payload: { origin }, remoteAddress });
    // A tool or program on this computer (no Origin), and someone over the network without a device key.
    assert.equal((await approve({})).statusCode, 403);
    assert.equal((await approve({ origin: "http://x" }, "http://router.local", "192.168.1.30")).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/api/home-net/remove", payload: {} })).statusCode, 403);
    assert.equal((await approve({ origin: "http://127.0.0.1" }, "http://not-saved.local")).statusCode, 404);
    assert.equal((await approve({ origin: "http://127.0.0.1" })).statusCode, 200);
    assert.equal((await approve({ "x-test-phone": "1" }, "http://10.0.0.2", "100.64.0.2")).statusCode, 200);
    assert.deepEqual(new HomeNet(file).list(), ["http://10.0.0.2", "http://router.local"]);
    assert.equal(urls.length, 1);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a guest key cannot list, allow or remove", async () => {
  const app = Fastify();
  registerRemoteAuth(app, () => "secret-token-123", {}, undefined, { find: (k) => (k === "kd_guest" ? { id: "g1", name: "Dani (guest)", scope: "project:p1:edit" } : undefined), seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  await homeNetRoutes(app, {} as KesherServices);
  const outside = { remoteAddress: "203.0.113.9", headers: { host: "kesher.example", authorization: "Bearer kd_guest", origin: "https://kesher.example" } };
  for (const url of ["/api/home-net/approve", "/api/home-net/remove"]) assert.equal((await app.inject({ method: "POST", url, payload: { origin: "http://router.local" }, ...outside })).statusCode, 403);
  assert.equal((await app.inject({ url: "/api/home-net", ...outside })).statusCode, 403);
  await app.close();
});
