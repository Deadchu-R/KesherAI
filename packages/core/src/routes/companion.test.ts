import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { commandArg, companionRoutes, readCompanionInfo, readCompanionStatus } from "./companion.js";

const TOKEN = "a".repeat(64);

test("the Companion's file is read only when it is well formed", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-comp-route-"));
  assert.equal(await readCompanionInfo(root), undefined);
  await writeFile(join(root, "companion.json"), JSON.stringify({ port: 47831, token: "short" }));
  assert.equal(await readCompanionInfo(root), undefined);
  await writeFile(join(root, "companion.json"), JSON.stringify({ port: 47831, token: TOKEN }));
  assert.deepEqual(await readCompanionInfo(root), { port: 47831, token: TOKEN });
});

test("calls are passed to the Companion with its key; a missing Companion is a 503 in both languages", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-comp-route-"));
  const seen: Array<{ url: string; auth: string | null; body?: unknown }> = [];
  const call = (async (url: string, init: RequestInit) => {
    seen.push({ url, auth: new Headers(init.headers).get("authorization"), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  const app = Fastify();
  await companionRoutes(app, root, call);
  const none = await app.inject({ method: "GET", url: "/api/companion/status" });
  assert.equal(none.statusCode, 503);
  assert.match(none.json().error, /Companion/);
  await writeFile(join(root, "companion.json"), JSON.stringify({ port: 47831, token: TOKEN }));
  assert.equal((await app.inject({ method: "GET", url: "/api/companion/status" })).statusCode, 200);
  const r = await app.inject({ method: "POST", url: "/api/companion/command", payload: { name: "repair", extra: "ignored" } });
  assert.equal(r.statusCode, 200);
  assert.equal(seen[0]!.url, "http://127.0.0.1:47831/api/companion/status");
  assert.equal(seen[0]!.auth, `Bearer ${TOKEN}`);
  assert.deepEqual(seen[1]!.body, { name: "repair" });
  await app.close();
});

test("readCompanionStatus sends the key and gives undefined when the Companion is missing or fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-comp-route-"));
  assert.equal(await readCompanionStatus(root), undefined);
  await writeFile(join(root, "companion.json"), JSON.stringify({ port: 47831, token: TOKEN }));
  let auth: string | null = null;
  const ok = (async (_u: string, init: RequestInit) => {
    auth = new Headers(init.headers).get("authorization");
    return new Response(JSON.stringify({ app: { running: true } }), { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await readCompanionStatus(root, ok), { app: { running: true } });
  assert.equal(auth, `Bearer ${TOKEN}`);
  assert.equal(await readCompanionStatus(root, (async () => new Response("{}", { status: 500 })) as typeof fetch), undefined);
  assert.equal(await readCompanionStatus(root, (async () => { throw new Error("down"); }) as typeof fetch), undefined);
});

test("commandArg passes a boolean or a small plain object and drops everything else", () => {
  assert.deepEqual(commandArg(true), { arg: true });
  assert.deepEqual(commandArg({ text: "hi", folder: "/p" }), { arg: { text: "hi", folder: "/p" } });
  assert.deepEqual(commandArg("x"), {});
  assert.deepEqual(commandArg([1]), {});
  assert.deepEqual(commandArg(null), {});
  assert.deepEqual(commandArg({ text: "x".repeat(8000) }), {});
});

test("the connection route gives the address, never the key; the key goes only to this computer and is not cached", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-comp-route-"));
  const app = Fastify();
  await companionRoutes(app, root);
  const none = await app.inject({ method: "GET", url: "/api/companion/connection" });
  assert.deepEqual(none.json(), { available: false, canReveal: true });
  assert.equal((await app.inject({ method: "POST", url: "/api/companion/connection/key" })).statusCode, 503);
  await writeFile(join(root, "companion.json"), JSON.stringify({ port: 47831, token: TOKEN }));
  const info = await app.inject({ method: "GET", url: "/api/companion/connection" });
  assert.deepEqual(info.json(), { available: true, address: "http://127.0.0.1:47831", canReveal: true });
  assert.ok(!info.body.includes(TOKEN), "the key is not in the address answer");
  assert.equal(info.headers["cache-control"], "no-store");
  const key = await app.inject({ method: "POST", url: "/api/companion/connection/key" });
  assert.deepEqual(key.json(), { key: TOKEN });
  assert.equal(key.headers["cache-control"], "no-store");
  // Through a tunnel (remote): the address may show, the key is refused.
  const remote = { "x-forwarded-for": "203.0.113.9" };
  assert.equal((await app.inject({ method: "GET", url: "/api/companion/connection", headers: remote })).json().canReveal, false);
  const refused = await app.inject({ method: "POST", url: "/api/companion/connection/key", headers: remote });
  assert.equal(refused.statusCode, 403);
  assert.ok(!refused.body.includes(TOKEN));
  await app.close();
});
