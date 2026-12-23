import assert from "node:assert/strict";
import { test } from "node:test";
import { groupPlaces, mapsUrl, toSave } from "./places-view";

const p = (id: string, country: string, city: string, kind: string) => ({ id, name: id, kind, city, country, note: "", source: "" });

test("places are grouped by country, city and kind, unnamed last", () => {
  const g = groupPlaces([p("a", "", "", "food"), p("b", "Italy", "Rome", "sight"), p("c", "Italy", "Rome", "food"), p("d", "Italy", "Bari", "food")]);
  assert.deepEqual(g.map((c) => c.country), ["Italy", ""]);
  assert.deepEqual(g[0]!.cities.map((c) => c.city), ["Bari", "Rome"]);
  assert.deepEqual(g[0]!.cities[1]!.kinds.map((k) => k.kind), ["food", "sight"]);
});

test("open in Maps and saving only the ticked places", () => {
  assert.equal(mapsUrl({ name: "A & B", city: "Rome", country: "" }), "https://www.google.com/maps/search/?api=1&query=A%20%26%20B%2C%20Rome");
  assert.match(mapsUrl({ name: "x", city: "", country: "", lat: 1.5, lon: 2 }), /query=1\.5%2C2$/);
  assert.deepEqual(toSave([{ name: "x", kind: "food", city: "c", country: "", sure: true }, { name: "y", kind: "cafe", city: "", country: "", sure: false }], new Set([1]), "https://a"), [{ name: "y", kind: "cafe", city: "", country: "", note: "", source: "https://a" }]);
});
