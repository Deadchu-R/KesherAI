/** R172: what `cleanSaved` answers, recorded for the Rust port. Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanSaved } from "./travel/saved.js";

const card = { name: "  Made\u0007 Air  ", source: "google", price: 327.5, currency: "USD", ils: 1184.4, people: 2.6 };
const flight = { from: "tlv", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 2 };
const bodies: unknown[] = [
  null,
  { kind: "car" },
  { kind: "flight", query: { from: "TLV" }, card },
  ...[[8, "1"], [1, "x"], [18], "3, 5", 4, "", [0, 1, 1]].map((child_ages) => ({ kind: "flight", query: { ...flight, child_ages }, card })),
  { kind: "flight", query: { ...flight, child_ages: null, childAges: [3], cabin: "first", return: "2027-03-01" }, card },
  { kind: "flight", query: flight, card: { ...card, out: { stops: 1.4, depart: "06:10", arrive: "9:05", minutes: 295.5, layovers: [{ at: "ATH", minutes: 70.5 }, { at: "bad" }] }, back: { stops: 9 }, bags: false, perPerson: true, nights: 3.2, rating: 8.7, hours: 2.25, weather: 71.6, url: "https://www.example.com/x?q=1" } },
  ...["http://example.com", "https://", "javascript:alert(1)", "https://ex ample.com", "HTTPS://Example.com:443/a"].map((url) => ({ kind: "flight", query: flight, card: { ...card, url } })),
  { kind: "tour", query: { city: `  ${"א".repeat(70)}`, date: "2027-03-10" }, card },
  { kind: "tour", query: {}, card },
  { kind: "stay", query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-12", guests: 40 }, card },
  { kind: "stay", query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-10" }, card },
  { kind: "stay", query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-12" }, card: { ...card, price: 0 } },
];

test("R172: cleanSaved cases", async () => {
  const cases = bodies.map((body) => ({ body, out: cleanSaved(body) }));
  if (process.env.KESHER_GOLDEN_WRITE === "1") await writeGolden("travel_saved", cases);
  assert.deepEqual((await readGolden("travel_saved")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
