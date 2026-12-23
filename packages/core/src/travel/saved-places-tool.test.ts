import { test } from "node:test";
import assert from "node:assert/strict";
import { SavedPlaces } from "./places.js";
import { placesTool, travelTools } from "./tools.js";

const ctx = { signal: new AbortController().signal, recordChange: () => undefined };

test("saved_places searches by city, country and kind, and asks to mark unsaved suggestions", async () => {
  const store = new SavedPlaces();
  const base = { note: "", source: "" };
  await store.add([{ ...base, name: "Roscioli", kind: "food", city: "Rome", country: "Italy" }, { ...base, name: "Pantheon", kind: "sight", city: "Rome", country: "Italy" }, { ...base, name: "עגלת קפה", kind: "cafe", city: "ירושלים", country: "ישראל" }]);
  const t = placesTool(store);
  const rome = (await t.run({ city: "rome", kind: "food" }, ctx)).output;
  assert.match(rome, /Roscioli/);
  assert.ok(!rome.includes("Pantheon"));
  assert.match(rome, /not saved/);
  assert.match((await t.run({ country: "ישראל" }, ctx)).output, /עגלת קפה/);
  assert.match((await t.run({ city: "Paris" }, ctx)).output, /No saved place matches.*Rome/);
  assert.match((await placesTool(new SavedPlaces()).run({}, ctx)).output, /no saved places/);
});

test("the travel tools offer saved_places when there is a store", () => {
  const deps = { service: { settings: () => ({ origin: "TLV" }) }, watches: {}, places: new SavedPlaces() } as unknown as Parameters<typeof travelTools>[0];
  assert.ok(travelTools(deps).some((t) => t.spec.name === "saved_places"));
});
