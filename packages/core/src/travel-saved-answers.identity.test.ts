/** R341: what `GET`, `POST` and `DELETE /api/travel/saved` answer, recorded for the Rust port. Made-up data only.
 *  `KESHER_GOLDEN_WRITE=1` writes the fixture; every run compares it with what the routes answer now. The store's ids
 *  and timestamps are made up per run, so they are normalized to fixed values before the comparison. */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { travelSavedRoutes } from "./routes/travel-saved.js";
import { SavedTravel } from "./travel/saved.js";
import { TravelWatches } from "./travel/watches.js";

const FLIGHT = { kind: "flight", query: { from: "TLV", to: "FCO", depart: "2030-03-10", adults: 1 }, card: { name: "Wizz Air", source: "google", price: 300, currency: "USD", ils: 1100, people: 1 } };
const STAY = { kind: "stay", query: { city: "Rome", checkin: "2030-03-10", checkout: "2030-03-14", guests: 2 }, card: { name: "Hotel Roma", source: "booking", price: 420, currency: "EUR", people: 2 } };
const TOUR = { kind: "tour", query: { city: "Rome", date: "2030-03-11" }, card: { name: "Colosseum", source: "viator", price: 50, currency: "USD", people: 1 } };

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-saved-answers-"));
  const watches = new TravelWatches(join(dir, "w.json"), { price: async () => ({ ils: 1100, who: "W6" }), notify: async () => undefined, rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }) });
  const app = Fastify();
  travelSavedRoutes(app, new SavedTravel(join(dir, "s.json")), watches);
  await app.ready();
  return app;
}

test("R341: the saved routes' answers", async () => {
  const app = await setup();
  const ids = new Map<string, string>();
  const placeholder = (id: string) => {
    let p = ids.get(id);
    if (!p) {
      p = `id${ids.size + 1}`;
      ids.set(id, p);
    }
    return p;
  };
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, value] of Object.entries(v as Record<string, unknown>)) {
        out[k] = k === "id" && typeof value === "string" ? placeholder(value) : k === "savedAt" && typeof value === "number" ? 1000 : normalize(value);
      }
      return out;
    }
    return v;
  };
  const cases: Array<Record<string, unknown>> = [];
  const record = async (name: string, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
    const out = normalize(r.json()) as Record<string, unknown>;
    const saved = out.saved as { id?: string } | undefined;
    if (saved?.id) placeholder(saved.id);
    const fixed = url.startsWith("/api/travel/saved/") ? `/api/travel/saved/${placeholder(url.slice("/api/travel/saved/".length))}` : url;
    cases.push({ name, method, url: fixed, ...(payload === undefined ? {} : { body: payload }), status: r.statusCode, out });
    return r.json() as { saved?: { id: string } };
  };
  await record("empty list", "GET", "/api/travel/saved");
  await record("bad kind", "POST", "/api/travel/saved", { kind: "car" });
  await record("flight without a day", "POST", "/api/travel/saved", { kind: "flight", query: { from: "TLV", to: "FCO" }, card: FLIGHT.card });
  await record("save a flight", "POST", "/api/travel/saved", FLIGHT);
  await record("save the same flight again", "POST", "/api/travel/saved", FLIGHT);
  await record("save a stay", "POST", "/api/travel/saved", STAY);
  await record("save a tour", "POST", "/api/travel/saved", TOUR);
  await record("save a stay with a bad day", "POST", "/api/travel/saved", { kind: "stay", query: { city: "Rome", checkin: "2030-03-10", checkout: "2030-03-10" }, card: STAY.card });
  await record("list after saving", "GET", "/api/travel/saved");
  const flightId = (await record("save a flight again", "POST", "/api/travel/saved", FLIGHT)).saved!.id;
  await record("delete a saved option", "DELETE", `/api/travel/saved/${flightId}`);
  await record("delete it again", "DELETE", `/api/travel/saved/${flightId}`);
  await record("delete a missing option", "DELETE", "/api/travel/saved/nope");
  await record("list after deleting", "GET", "/api/travel/saved");
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_saved_answers", cases);
  assert.deepEqual((await readGolden("travel_saved_answers")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
