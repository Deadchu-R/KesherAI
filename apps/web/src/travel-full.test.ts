import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFull, fullFiltersOn, fullFlightRows, fullStayFilters, noFullFilters } from "./travel-full";
import { cleanPrefill, prefillFull } from "./travel-prefill";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const form = { from: "", to: "fco", depart: "2027-03-10", back: "2027-03-14", city: "Rome", adults: 2 };

test("one trip makes the flights search and the stays search on the same days", () => {
  const b = buildFull(form, "TLV", NOW);
  assert.ok(b.ok);
  assert.deepEqual([b.body.flights.from, b.body.flights.to, b.body.stays?.checkin, b.body.stays?.checkout, b.body.stays?.guests], ["TLV", "FCO", "2027-03-10", "2027-03-14", 2]);
  const oneWay = buildFull({ ...form, back: "" }, "TLV", NOW);
  assert.ok(oneWay.ok && !oneWay.body.stays);
  assert.deepEqual(buildFull({ ...form, to: "" }, "TLV", NOW), { ok: false, error: "from-to" });
});

test("the one filter bar applies to flights and stays", () => {
  const row = (stops: number) => ({ id: String(stops), source: "google", airline: "", out: { stops }, price: 1, currency: "USD" }) as unknown as Parameters<typeof fullFlightRows>[0][number];
  const f = { ...noFullFilters(), directOnly: true, goodRating: true, maxNight: 100 };
  assert.deepEqual(fullFlightRows([row(0), row(1)], f).map((r) => r.id), ["0"]);
  assert.deepEqual(fullStayFilters(f), { room: "all", nearOnly: false, freeCancel: false, maxPrice: 100, minRating: 8 });
  assert.equal(fullFiltersOn(f), 3);
});

test("a flights or stays panel hands the trip to the compare view", () => {
  const p = prefillFull({ from: "tlv", to: "FCO", depart: "2027-03-10", back: "2027-03-14", city: "Rome", adults: 2 });
  assert.deepEqual(p, { tab: "full", full: { from: "TLV", to: "FCO", depart: "2027-03-10", back: "2027-03-14", city: "Rome", adults: 2 } });
  assert.deepEqual(cleanPrefill(JSON.parse(JSON.stringify(p))), p);
  assert.deepEqual(cleanPrefill({ tab: "full", full: { from: "<x>", depart: "soon", adults: 50 } }), { tab: "full", full: {} });
});
