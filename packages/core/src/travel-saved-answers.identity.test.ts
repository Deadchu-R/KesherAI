/**
 * R341: what `GET`, `POST` and `DELETE /api/travel/saved` answer, recorded for the Rust port
 * (`travel_saved_answers.rs`). Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture.
 * The ids and `savedAt` are made up by the stores, so they are named by order and fixed to `NOW`
 * before the compare: the Rust test replays the same cases on a fixed clock.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { travelSavedRoutes } from "./routes/travel-saved.js";
import { SavedTravel } from "./travel/saved.js";
import { TravelWatches } from "./travel/watches.js";

const NOW = 1_795_867_200_000;
const CARD = { kind: "flight", query: { from: "tlv", to: "FCO", depart: "2030-03-10", return: "2030-03-17", adults: 2 }, card: { name: "Wizz Air", source: "google", price: 327.5, currency: "USD", ils: 1184.4, people: 2 } };
const STAY = { kind: "stay", query: { city: "Rome", checkin: "2030-03-10", checkout: "2030-03-12", guests: 2 }, card: { name: "Hotel Roma", source: "booking", price: 200, currency: "EUR", people: 2 } };
const TOUR = { kind: "tour", query: { city: "Rome", date: "2030-03-10" }, card: { name: "Colosseum", source: "viator", price: 50, currency: "USD", people: 1 } };

/** Names the ids of saved items by order of first sight and fixes their `savedAt` to `NOW`. */
const seen = new Map<string, string>();

/** The two files as they are before the first call: every shape a tracking's view can take. */
const item = (id: string, savedAt: number, from: Record<string, unknown>) => ({ id, savedAt, title: `Saved ${id}`, ...from });
const SEED_SAVED = JSON.stringify({ saved: [item("s-tour", 1, TOUR), item("s-flight", 3, CARD), item("s-stay", 2, STAY), item("s-bare", 4, CARD), item("s-quiet", 5, STAY)] });
const watch = (id: string, savedId: string, over: Record<string, unknown> = {}) => ({ id, savedId, kind: "flight", query: CARD.query, createdAt: NOW - 9_000, paused: false, history: [], ...over });
const points = Array.from({ length: 33 }, (_, n) => ({ at: NOW + n, ils: 1000 + n, who: "W6" }));
const SEED_WATCHES = JSON.stringify({
  watches: [
    watch("w-old", "s-flight", { expired: true }),
    watch("w-plan", "s-flight", { title: "רומא · TLV → FCO", schedule: "daily 09:00", nextAt: NOW + 5_000, until: "2030-03-01", maxIls: 900, dropPercent: 5, lastPollAt: NOW - 1_000, history: [...points, { at: NOW + 40, ils: 1234567.25, who: "Wizz Air" }], checks: [{ at: 1, ils: 5 }, { at: 2, error: "x", alerted: true }] }),
    watch("w-stay", "s-stay", { kind: "stay", query: STAY.query, paused: true, lastError: "", until: "", lastPollAt: NOW - 2_000, history: [{ at: NOW, ils: 987.5 }] }),
    watch("w-err", "s-tour", { expired: true, schedule: "daily 10:00", lastError: "no price found", history: [{ at: NOW, ils: 12 }] }),
    watch("w-quiet", "s-quiet", { query: { from: "TLV", to: "FCO", depart: "2030-03-10" } }),
  ],
});
function normalize(body: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== "object" || v === null) return v;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      // The seeded ids (s-…, w-…) are the files' own; only the ones the stores make are named.
      if (k === "id" && typeof val === "string" && !/^[sw]-/.test(val)) {
        if (!seen.has(val)) seen.set(val, `id${seen.size + 1}`);
        out[k] = seen.get(val);
      } else if (k === "savedAt") {
        out[k] = NOW;
      } else {
        out[k] = walk(val);
      }
    }
    return out;
  };
  return walk(body);
}

test("R341: the saved routes answer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-saved-answers-"));
  t.after(async () => await rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "w.json"), SEED_WATCHES);
  await writeFile(join(dir, "s.json"), SEED_SAVED);
  const watches = new TravelWatches(join(dir, "w.json"), { price: async () => ({ ils: 1100, who: "W6" }), notify: async () => undefined, rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }) });
  const app = Fastify();
  travelSavedRoutes(app, new SavedTravel(join(dir, "s.json")), watches);
  await app.ready();
  t.after(async () => await app.close());

  const cases: unknown[] = [];
  const record = async (name: string, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
    const c: Record<string, unknown> = { name, status: r.statusCode, body: normalize(r.json()) };
    if (payload !== undefined) c.input = payload;
    if (method === "DELETE") {
      const id = url.split("/").pop()!;
      c.id = seen.get(id) ?? id;
    }
    cases.push(c);
  };

  cases.push({ name: "seed", saved: SEED_SAVED, watches: SEED_WATCHES });
  await record("get-seeded", "GET", "/api/travel/saved");
  await record("delete-tracked", "DELETE", "/api/travel/saved/s-flight");
  const left = (JSON.parse(await readFile(join(dir, "w.json"), "utf8")) as { watches: { id: string }[] }).watches.map((w) => w.id);
  cases.push({ name: "watches-left", ids: left });
  for (const id of ["s-stay", "s-tour", "s-bare", "s-quiet"]) await record(`delete-${id}`, "DELETE", `/api/travel/saved/${id}`);
  await record("get-empty", "GET", "/api/travel/saved");
  await record("post-bad-kind", "POST", "/api/travel/saved", { kind: "car" });
  await record("post-bad-card", "POST", "/api/travel/saved", { kind: "flight", query: { from: "TLV", to: "FCO", depart: "2030-03-10" }, card: { name: "x" } });
  await record("post-flight", "POST", "/api/travel/saved", CARD);
  await record("post-flight-again", "POST", "/api/travel/saved", CARD);
  await record("post-stay", "POST", "/api/travel/saved", STAY);
  await record("post-tour", "POST", "/api/travel/saved", TOUR);
  await record("get-with-saved", "GET", "/api/travel/saved");
  await record("delete-missing", "DELETE", "/api/travel/saved/nope");
  const first = [...seen.keys()][0]!;
  await record("delete-again", "DELETE", `/api/travel/saved/${first}`);
  await record("delete-twice", "DELETE", `/api/travel/saved/${first}`);
  await record("get-after-delete", "GET", "/api/travel/saved");

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_saved_answers", cases);
  assert.deepEqual(readGolden("travel_saved_answers").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
