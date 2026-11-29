import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { ignoreQuickBody } from "./quick-body.js";

test("quick buttons: a bodyless POST sent as a form (Android's default) reaches the route; other routes still refuse it", async () => {
  const app = Fastify();
  await app.register(async (scope) => {
    ignoreQuickBody(scope);
    scope.post<{ Params: { code: string } }>("/api/quick-answer/:code", async (req) => ({ code: req.params.code }));
  });
  app.post("/api/other", async () => ({ ok: true }));
  const form = { "content-type": "application/x-www-form-urlencoded" };
  const r = await app.inject({ method: "POST", url: `/api/quick-answer/${"a".repeat(32)}`, headers: form });
  assert.equal(r.statusCode, 200, "the phone's tap reaches the route (was 415)");
  assert.equal(r.json().code, "a".repeat(32));
  assert.equal((await app.inject({ method: "POST", url: `/api/quick-answer/${"b".repeat(32)}`, headers: { "content-type": "application/json" }, payload: "{}" })).statusCode, 200, "the new app's JSON body works too");
  assert.equal((await app.inject({ method: "POST", url: `/api/quick-answer/${"c".repeat(32)}`, headers: form, payload: "x".repeat(5000) })).statusCode, 413, "a big body is not read");
  assert.equal((await app.inject({ method: "POST", url: "/api/other", headers: form, payload: "a=1" })).statusCode, 415, "outside the scope nothing changes");
  await app.close();
});
