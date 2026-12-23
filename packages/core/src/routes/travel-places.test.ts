import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { travelPlacesRoutes } from "./travel-places.js";
import { MAX_PLACES, TravelPlaces } from "../travel/places.js";

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-places-"));
  const file = join(dir, "travel-places.json");
  const app = Fastify();
  travelPlacesRoutes(app, new TravelPlaces(file));
  await app.ready();
  return { app, file };
}
const OK = { name: "Roscioli", kind: "restaurant", city: "Rome", country: "Italy", note: "book ahead", link: "https://example.com/r", lat: 41.89, lng: 12.47 };

test("places routes: add, list, edit, delete", async () => {
  const { app, file } = await setup();
  const add = await app.inject({ method: "POST", url: "/api/travel/places", payload: OK });
  assert.equal(add.statusCode, 200);
  const id = (add.json() as { place: { id: string } }).place.id;
  assert.equal(((await app.inject({ method: "GET", url: "/api/travel/places" })).json() as { places: unknown[] }).places.length, 1);
  const ed = await app.inject({ method: "PATCH", url: `/api/travel/places/${id}`, payload: { note: "closed Sundays" } });
  assert.equal((ed.json() as { place: { note: string; name: string; lat: number } }).place.note, "closed Sundays");
  assert.equal((ed.json() as { place: { name: string } }).place.name, "Roscioli");
  assert.match(await readFile(file, "utf8"), /closed Sundays/);
  assert.equal((await app.inject({ method: "PATCH", url: "/api/travel/places/nope", payload: { note: "x" } })).statusCode, 404);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/travel/places/${id}` })).statusCode, 200);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/travel/places/${id}` })).statusCode, 404);
});

test("places routes: every field is checked", async () => {
  const { app } = await setup();
  const bad = async (patch: Record<string, unknown>) => (await app.inject({ method: "POST", url: "/api/travel/places", payload: { ...OK, ...patch } })).statusCode;
  assert.equal(await bad({ name: "" }), 400);
  assert.equal(await bad({ name: "x".repeat(121) }), 400);
  assert.equal(await bad({ kind: 5 }), 400);
  assert.equal(await bad({ note: "x".repeat(1001) }), 400);
  assert.equal(await bad({ link: "javascript:alert(1)" }), 400);
  assert.equal(await bad({ link: "ftp://example.com" }), 400);
  assert.equal(await bad({ link: "not a link" }), 400);
  assert.equal(await bad({ lat: 91 }), 400);
  assert.equal(await bad({ lng: -181 }), 400);
  assert.equal(await bad({ lat: "41" }), 400);
  assert.equal(await bad({ lng: undefined }), 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/travel/places", payload: [] })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/travel/places", payload: { name: "A", kind: "sight" } })).statusCode, 200);
});

test("places store: at most 500", async () => {
  const { app } = await setup();
  for (let i = 0; i < MAX_PLACES; i++) assert.equal((await app.inject({ method: "POST", url: "/api/travel/places", payload: { name: `p${i}`, kind: "sight" } })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/travel/places", payload: { name: "one more", kind: "sight" } })).statusCode, 400);
});
