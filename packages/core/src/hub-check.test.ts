import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { checkHub } from "./hub-check.js";
import { hubRoutes } from "./routes/hub.js";
import type { HubClient } from "./hub-client.js";

const answer = (status: number, body: unknown) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

test("checkHub: settings yes/no, an older hub, switched off, not a hub, no answer, a bad address", async () => {
  const setup = { allowedEmail: true, googleClientId: false };
  assert.deepEqual(await checkHub("https://hub.example.com/", answer(200, { googleClientId: "", setup })), { url: "https://hub.example.com", state: "ok", setup });
  assert.equal((await checkHub("https://h.example", answer(200, { googleClientId: "x" }))).state, "old");
  assert.equal((await checkHub("https://h.example", answer(503, {}))).state, "off");
  assert.equal((await checkHub("https://h.example", answer(404, "no"))).state, "not-a-hub");
  assert.equal((await checkHub("https://h.example", answer(200, "<html>"))).state, "not-a-hub");
  assert.equal((await checkHub("https://h.example", (async () => { throw new Error("down"); }) as unknown as typeof fetch)).state, "unreachable");
  let asked = 0;
  const count = (async () => { asked++; return new Response("{}"); }) as unknown as typeof fetch;
  for (const bad of ["", "http://hub.example.com", "file:///etc/passwd", "https://u:p@hub.example.com"]) assert.equal((await checkHub(bad, count)).state, "bad-url", bad);
  assert.equal(asked, 0, "a bad address is never asked");
});

test("GET /api/hub/check asks only the hub's /api/config, with no credentials", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const app = Fastify();
  await hubRoutes(app, {} as HubClient, (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ googleClientId: "id", setup: { allowedEmail: true, googleClientId: true } }));
  }) as unknown as typeof fetch);
  const r = await app.inject({ method: "GET", url: "/api/hub/check?url=https%3A%2F%2Fhub.example.com" });
  assert.equal(r.json().state, "ok");
  assert.equal(seen[0]!.url, "https://hub.example.com/api/config");
  assert.deepEqual(seen[0]!.init.headers, { accept: "application/json" });
});
