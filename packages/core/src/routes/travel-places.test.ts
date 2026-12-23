import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { travelPlacesRoutes } from "./travel-places.js";
import { PLACES_MAX, SavedPlaces } from "../travel/places.js";

test("places routes: add, list, edit, delete; fields are checked on the server", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "places-")), "travel-places.json");
  const app = Fastify();
  travelPlacesRoutes(app, new SavedPlaces(file));
  const post = (places: unknown) => app.inject({ method: "POST", url: "/api/travel/places", payload: { places } });
  assert.equal((await post([])).statusCode, 400);
  assert.equal((await post([{ city: "Rome" }])).statusCode, 400);
  const made = (await post([{ name: " Roscioli ", kind: "palace", city: "Rome", country: "Italy", source: "javascript:alert(1)", lat: 200, lon: 1 }, { name: "roscioli", city: "rome" }])).json() as { added: Array<Record<string, unknown>> };
  assert.equal(made.added.length, 1);
  const p = made.added[0]!;
  assert.deepEqual([p.name, p.kind, p.source, p.lat], ["Roscioli", "other", "", undefined]);
  const patched = await app.inject({ method: "PATCH", url: `/api/travel/places/${p.id}`, payload: { kind: "food", note: "carbonara" } });
  assert.equal((patched.json() as { place: { kind: string } }).place.kind, "food");
  assert.equal((await app.inject({ method: "PATCH", url: `/api/travel/places/${p.id}`, payload: { name: "" } })).statusCode, 400);
  const list = (await app.inject("/api/travel/places")).json() as { places: unknown[] };
  assert.equal(list.places.length, 1);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/travel/places/${p.id}` })).statusCode, 200);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/travel/places/${p.id}` })).statusCode, 404);
});

test("places store: never more than the limit", async () => {
  const s = new SavedPlaces();
  const many = Array.from({ length: PLACES_MAX + 3 }, (_, i) => ({ name: `n${i}`, kind: "other" as const, city: "", country: "", note: "", source: "" }));
  const r = await s.add(many);
  assert.equal(r.added.length, PLACES_MAX);
  assert.equal(r.full, 3);
});
