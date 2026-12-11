import { test } from "node:test";
import assert from "node:assert/strict";
import { BEST_DATA_KIND, bestFromResult } from "./travel-best-surface";
import { parseBest } from "./travel-best";

const DATA = {
  from: "TLV",
  options: [
    { to: "ATH", depart: "2027-05-01", rank: 2, score: 60, reasons: ["fastest"], price: { amount: 200, currency: "USD", ils: 740 } },
    { to: "ROM", depart: "2027-05-01", return: "2027-05-06", rank: 1, score: 80, reasons: ["cheapest"], price: { amount: 180, currency: "USD", ils: 666 } },
  ],
  errors: [],
  weatherCredit: "Weather data by Open-Meteo.com",
};

test("best surface: a travel_best_option step is a card item with the ranking kept, best first", () => {
  const item = bestFromResult("travel_best_option", true, { surface: { kind: BEST_DATA_KIND, data: DATA } });
  assert.ok(item);
  assert.equal(item.kind, "travel-best");
  assert.equal(item.title, "Best of 2");
  assert.match(item.id, /^best-/);
  const kept = parseBest(JSON.parse(item.data));
  assert.equal(kept?.from, "TLV");
  assert.deepEqual(kept?.options.map((o) => o.to), ["ROM", "ATH"]);
});

test("best surface: other tools, failed steps, other kinds and a ranking of one are no item", () => {
  const extra = { surface: { kind: BEST_DATA_KIND, data: DATA } };
  assert.equal(bestFromResult("travel_compare", true, extra), undefined);
  assert.equal(bestFromResult("travel_best_option", false, extra), undefined);
  assert.equal(bestFromResult("travel_best_option", true, { surface: { kind: "flight-offers", data: DATA } }), undefined);
  assert.equal(bestFromResult("travel_best_option", true, { surface: { kind: BEST_DATA_KIND, data: { ...DATA, options: DATA.options.slice(0, 1) } } }), undefined);
  // A bad origin is dropped, not shown.
  assert.equal(parseBest({ ...DATA, from: "<b>" })?.from, undefined);
});
