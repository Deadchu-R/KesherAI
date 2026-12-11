import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPrefill, PREFILL_KEY, PREFILL_TTL_MS, prefillFromBest, prefillFromFlights, prefillFromStays, prefillFromTours, savePrefill, takePrefill, travelOpenTarget, TRAVEL_PAGE_ITEM, type PrefillStore } from "./travel-prefill";
import { parsePageRef } from "./page-surface";

/** sessionStorage stand-in. */
function store(): PrefillStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

const NOW = Date.parse("2026-12-06T12:00:00Z");

test("flights: the calendar's route and month open the flexible month search; a round trip keeps its return month", () => {
  assert.deepEqual(prefillFromFlights({ from: "tlv", to: "LIS", month: "2027-03", returnMonth: "2027-04" }), { tab: "flights", flights: { from: "TLV", to: "LIS", depart: "2027-03", back: "2027-04", flexible: true } });
  assert.deepEqual(prefillFromFlights({ from: "TLV", to: "ROM", month: "2027-03" }).tab, "flights");
  assert.deepEqual(prefillFromFlights({ from: "TLV", to: "ROM", month: "2027-03" }), { tab: "flights", flights: { from: "TLV", to: "ROM", depart: "2027-03", back: "", flexible: true } });
  // Anything odd is left out, so the form keeps its own default.
  assert.deepEqual(prefillFromFlights({ from: "Tel Aviv", to: 5, month: "March" }), { tab: "flights", flights: { back: "", flexible: true } });
});

test("stays and tours: the query becomes the form, the price as the form's text, unknown types dropped", () => {
  assert.deepEqual(prefillFromStays({ city: "רומא", near: "הקולוסיאום", checkin: "2027-03-10", checkout: "2027-03-14", guests: 2, type: "hostel", maxPrice: 80.4 }), {
    tab: "stays", stays: { city: "רומא", near: "הקולוסיאום", checkin: "2027-03-10", checkout: "2027-03-14", guests: 2, type: "hostel", maxPrice: "80" },
  });
  assert.deepEqual(prefillFromStays({ city: "Rome", checkin: "10.3", checkout: "", guests: 40, type: "castle" }), { tab: "stays", stays: { city: "Rome" } });
  assert.deepEqual(prefillFromTours({ city: "Lisbon", date: "2027-03-11", interests: ["food", "tiles", 3], maxPrice: 60 }), { tab: "tours", tours: { city: "Lisbon", date: "2027-03-11", interests: "food, tiles", maxPrice: "60" } });
  assert.equal((prefillFromStays({ city: "x".repeat(500), checkin: "", checkout: "", guests: 1, type: "any" }) as { stays: { city: string } }).stays.city.length, 120);
});

test("the hand-off is read once, and only while fresh", () => {
  const s = store();
  const p = prefillFromTours({ city: "Lisbon", interests: ["food"] });
  savePrefill(p, s, NOW);
  assert.deepEqual(takePrefill(s, NOW + 1000), p);
  assert.equal(takePrefill(s, NOW + 1000), undefined, "taken once");
  savePrefill(p, s, NOW);
  assert.equal(takePrefill(s, NOW + PREFILL_TTL_MS + 1), undefined, "too old");
  assert.equal(s.map.size, 0, "an old one is removed too");
  savePrefill(p, s, NOW + 60_000);
  assert.equal(takePrefill(s, NOW), undefined, "from the future");
  s.setItem(PREFILL_KEY, "{not json");
  assert.equal(takePrefill(s, NOW), undefined);
  assert.equal(takePrefill(s, NOW), undefined, "nothing waiting");
});

test("a stored value is checked field by field: unknown tabs and fields go, bad values go", () => {
  assert.equal(cleanPrefill({ tab: "settings", flights: {} }), undefined);
  assert.equal(cleanPrefill(null), undefined);
  assert.deepEqual(cleanPrefill({ tab: "flights", flights: { from: "tlv", to: "<img>", depart: "2027-03-10", back: "javascript:", flexible: "yes", hubs: "ATH", evil: 1 } }), { tab: "flights", flights: { from: "TLV", depart: "2027-03-10" } });
  assert.deepEqual(cleanPrefill({ tab: "stays", stays: { city: "Rome", maxPrice: "120", type: "hotel", guests: 3, extra: "x" } }), { tab: "stays", stays: { city: "Rome", maxPrice: "120", type: "hotel", guests: 3 } });
  assert.deepEqual(cleanPrefill({ tab: "tours", tours: { city: "Rome", interests: "food", maxPrice: "-5" } }), { tab: "tours", tours: { city: "Rome", interests: "food" } });
  // The round trip from the panel's own hand-off is unchanged.
  const p = prefillFromStays({ city: "Rome", checkin: "2027-03-10", checkout: "2027-03-12", guests: 2, type: "any", maxPrice: 90 });
  assert.deepEqual(cleanPrefill(JSON.parse(JSON.stringify(p))), p);
});

test("in a chat the Travel page opens in the side panel; elsewhere the app moves to it", () => {
  assert.deepEqual(travelOpenTarget("#/c/abc123"), { panel: { surface: "page", kind: "app", id: "#/travel", convId: "abc123" } });
  assert.deepEqual(travelOpenTarget("#/c/abc123?x=1"), { panel: { surface: "page", kind: "app", id: "#/travel", convId: "abc123" } });
  assert.deepEqual(travelOpenTarget("#/apps"), { hash: "#/travel" });
  assert.deepEqual(travelOpenTarget(""), { hash: "#/travel" });
  // The panel item is the one the page surface itself makes for #/travel.
  const ref = parsePageRef("#/travel");
  assert.deepEqual({ surface: "page", kind: ref?.kind, id: ref?.ref }, { ...TRAVEL_PAGE_ITEM });
});

test("prefill: a best-option trip opens the flights tab on its set days, and survives the storage check", () => {
  const p = prefillFromBest({ from: "tlv", to: "ath", depart: "2027-05-01", back: "2027-05-06" });
  assert.deepEqual(p, { tab: "flights", flights: { from: "TLV", to: "ATH", depart: "2027-05-01", back: "2027-05-06", flexible: false } });
  assert.deepEqual(cleanPrefill(JSON.parse(JSON.stringify(p))), p);
  // One way, no origin named, a bad day dropped rather than trusted.
  assert.deepEqual(prefillFromBest({ to: "ROM", depart: "May 1" }), { tab: "flights", flights: { to: "ROM", back: "", flexible: false } });
});
