import assert from "node:assert/strict";
import { test } from "node:test";
import { addLeg, buildMulti, parseMulti, removeLeg, startLegs } from "./multi-city-surface";
import { flightsFromResult } from "./flights-surface";

test("multi-city form: add and remove legs within 2-5", () => {
  let legs = startLegs("TLV", "ATH");
  assert.deepEqual(removeLeg(legs, 0), legs);
  for (let i = 0; i < 9; i++) legs = addLeg(legs);
  assert.equal(legs.length, 5);
  assert.equal(removeLeg(legs, 4).length, 4);
});

test("multi-city form: the body, and what is wrong", () => {
  const legs = [{ from: "", to: "ath", date: "2027-03-10" }, { from: "ATH", to: "TLV", date: "2027-03-14" }];
  assert.deepEqual(buildMulti(legs, 2, "TLV", "2026-12-23"), { ok: true, body: { legs: [{ from: "TLV", to: "ATH", date: "2027-03-10" }, { from: "ATH", to: "TLV", date: "2027-03-14" }], adults: 2 } });
  assert.deepEqual(buildMulti([legs[1]!, { from: "TLV", to: "ATH", date: "2027-03-10" }], 1, "TLV", "2026-12-23"), { ok: false, error: "date-order" });
  assert.deepEqual(buildMulti([{ from: "TLV", to: "", date: "" }, legs[1]!], 1, "TLV", "2026-12-23"), { ok: false, error: "from-to" });
});

test("multi-city answer: checked, and it makes a flights card from the search tool", () => {
  const data = { multi: true, legs: [{ from: "TLV", to: "ATH", date: "2027-03-10", price: 50 }, { from: "ATH", to: "TLV", date: "2027-03-14" }], adults: 1, warnings: ["separate-tickets"], links: [], errors: [] };
  assert.equal(parseMulti(data)?.legs.length, 2);
  assert.equal(parseMulti({ ...data, legs: [] }), undefined);
  assert.equal(flightsFromResult("travel_search_flights", true, { surface: { kind: "flight-multi", data } })?.title, "TLV → ATH → TLV");
  assert.equal(flightsFromResult("travel_search_flights", true, { surface: { kind: "flight-offers", data } }), undefined);
});
