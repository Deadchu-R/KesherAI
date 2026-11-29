import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { travelSavedRoutes } from "./travel-saved.js";
import { SavedTravel } from "../travel/saved.js";
import { TravelWatches } from "../travel/watches.js";

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-saved-routes-"));
  const watches = new TravelWatches(join(dir, "w.json"), { price: async () => ({ ils: 1100, who: "W6" }), notify: async () => undefined, rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }) });
  const app = Fastify();
  travelSavedRoutes(app, new SavedTravel(join(dir, "s.json")), watches);
  await app.ready();
  return app;
}
const CARD = { kind: "flight", query: { from: "TLV", to: "FCO", depart: "2030-03-10", adults: 1 }, card: { name: "Wizz Air", source: "google", price: 300, currency: "USD", ils: 1100, people: 1 } };

test("saved routes: save, list, track on a schedule, the Scheduled rows and their actions, remove takes the tracking too", async () => {
  const a = await setup();
  assert.equal((await a.inject({ method: "POST", url: "/api/travel/saved", payload: { kind: "x" } })).statusCode, 400);
  const saved = (await a.inject({ method: "POST", url: "/api/travel/saved", payload: CARD })).json() as { saved: { id: string } };
  const id = saved.saved.id;
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/saved/${id}/track`, payload: { when: "sometimes" } })).statusCode, 400);
  const tr = await a.inject({ method: "POST", url: `/api/travel/saved/${id}/track`, payload: { when: "every 6 hours", maxIls: 1000, dropPercent: 10, until: "2030-03-01" } });
  assert.equal(tr.statusCode, 200);
  const tracking = (tr.json() as { tracking: { id: string; when: string; maxIls: number; title: string } }).tracking;
  assert.equal(tracking.when, "every 6 hours");
  assert.match(tracking.title, /Wizz Air · TLV → FCO/);
  const list = (await a.inject({ method: "GET", url: "/api/travel/saved" })).json() as { saved: Array<{ id: string; tracking?: { id: string } }> };
  assert.equal(list.saved[0]!.tracking?.id, tracking.id);
  // A second tracking replaces the first.
  await a.inject({ method: "POST", url: `/api/travel/saved/${id}/track`, payload: { when: "daily 09:00" } });
  const rows = (await a.inject({ method: "GET", url: "/api/travel/scheduled" })).json() as { items: Array<{ id: string; when: string }> };
  assert.deepEqual(rows.items.map((r) => r.when), ["daily 09:00"]);
  const rid = rows.items[0]!.id;
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/scheduled/${rid}/reschedule`, payload: { when: "every 12 hours" } })).json().when, "every 12 hours");
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/scheduled/${rid}/reschedule`, payload: { when: "x" } })).statusCode, 400);
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/scheduled/${rid}/pause` })).statusCode, 200);
  assert.equal(((await a.inject({ method: "GET", url: "/api/travel/scheduled" })).json() as { items: Array<{ paused: boolean }> }).items[0]!.paused, true);
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/scheduled/${rid}/resume` })).statusCode, 200);
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/scheduled/${rid}/run` })).statusCode, 200);
  const after = ((await a.inject({ method: "GET", url: "/api/travel/scheduled" })).json() as { items: Array<{ history: unknown[]; lastResult: string }> }).items[0]!;
  assert.equal(after.history.length, 1);
  assert.match(after.lastResult, /₪1,100/);
  assert.equal((await a.inject({ method: "POST", url: `/api/travel/scheduled/${rid}/explode` })).statusCode, 400);
  assert.equal((await a.inject({ method: "DELETE", url: `/api/travel/saved/${id}` })).statusCode, 200);
  assert.deepEqual(((await a.inject({ method: "GET", url: "/api/travel/scheduled" })).json() as { items: unknown[] }).items, []);
  assert.equal((await a.inject({ method: "DELETE", url: `/api/travel/scheduled/${rid}` })).statusCode, 404);
  assert.equal((await a.inject({ method: "POST", url: "/api/travel/saved/none/track", payload: { when: "daily 09:00" } })).statusCode, 404);
});
