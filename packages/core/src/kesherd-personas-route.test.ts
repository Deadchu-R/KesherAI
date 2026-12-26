import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { PERSONA_TEMPLATES } from "./personas.js";
import { personaRoutes } from "./routes/personas.js";
import type { KesherServices } from "./services.js";

/** The route over a fake services whose own list is `own`, with the given kesherd answer. */
async function appWith(own: Array<{ id: string; name: string }>, kesherd?: (url: string) => Promise<string | undefined>) {
  const app = Fastify();
  await personaRoutes(app, { personas: { list: async () => own } } as unknown as KesherServices, kesherd);
  return app;
}

test("GET /api/personas: kesherd's list is sorted by the app and gets the templates", async () => {
  const asked: string[] = [];
  const app = await appWith([], async (url) => (asked.push(url), JSON.stringify({ personas: [{ id: "2", name: "b" }, { id: "1", name: "A" }] })));
  const body = (await app.inject({ method: "GET", url: "/api/personas" })).json();
  assert.deepEqual(asked, ["/api/personas"]);
  assert.deepEqual(body.personas.map((p: { id: string }) => p.id), ["1", "2"]);
  assert.equal(body.templates.length, PERSONA_TEMPLATES.length);
});

test("GET /api/personas: no kesherd, no answer or an odd answer: the app's own list", async () => {
  const own = [{ id: "x", name: "Own" }];
  for (const kesherd of [undefined, async () => undefined, async () => "not json", async () => '{"personas":[1]}', async () => '{"personas":[{"id":"1"}]}', async () => "{}"]) {
    const app = await appWith(own, kesherd);
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/personas" })).json().personas, own);
  }
});
