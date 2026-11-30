import { test } from "node:test";
import assert from "node:assert/strict";
import { flightSaveBody, staySaveBody, tourSaveBody } from "./travel-save-body";
import { checkDeltas, compareSaved, parseSaved, savedName, sparkPath, totalOf, trackBody, travelMinutes, type SavedData } from "./travel-saved";
import { compareFromResult } from "./travel-compare-surface";

const s = (id: string, card: Partial<SavedData["card"]>, kind: SavedData["kind"] = "flight"): SavedData => ({ id, kind, savedAt: 0, title: `T${id}`, card: { name: id, source: "google", price: 100, currency: "USD", people: 1, ...card } });

test("saved: save bodies for a flight row (per-person source, layovers, bags) and a stay (total in USD)", () => {
  const b = flightSaveBody({ id: "r", source: "google", airline: "Wizz Air", out: { stops: 1, minutes: 300, layovers: [{ at: "ATH", minutes: 70 }] }, price: 150, currency: "USD", ils: 555, bags: false, url: "https://www.google.com/x" }, { query: { from: "TLV", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 2, cabin: "economy" } });
  assert.deepEqual(b.query, { from: "TLV", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 2, cabin: "economy" });
  assert.equal((b.card as { perPerson: boolean }).perPerson, true);
  assert.equal((b.card as { people: number }).people, 2);
  assert.equal((b.card as { bags: boolean }).bags, false);
  const st = staySaveBody({ id: "h", site: "booking", name: "Hotel", kind: "hotel", room: "private", perNight: 80, rating: 8.4, url: "https://www.booking.com/h" }, { query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-13", nights: 3, guests: 2, type: "any" } });
  assert.equal((st!.card as { price: number }).price, 240);
  assert.equal(staySaveBody({ id: "h", site: "booking", name: "H", kind: "hotel", room: "unknown", url: "https://www.booking.com/h" }, { query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-13", nights: 3, guests: 2, type: "any" } }), undefined);
});

test("saved: the list is checked; bad items are dropped; the tracking and its history are kept", () => {
  const list = parseSaved([
    { id: "a", kind: "flight", savedAt: 5, title: "TLV → FCO", card: { name: "Wizz", source: "google", price: 1, currency: "USD", people: 1, out: { stops: 0 } }, tracking: { id: "w", title: "x", when: "every 6 hours", due: 9, paused: false, history: [{ at: 1, ils: 1000 }, { at: 2 }] } },
    { id: "b", kind: "car", card: {} },
    { id: "c", kind: "stay", card: { price: "x" } },
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0]!.tracking?.history, [{ at: 1, ils: 1000 }]);
  assert.deepEqual(parseSaved(null), []);
});

test("compare: every row with the best value marked; ties all marked; rows nobody knows are left out", () => {
  const items = [
    s("A", { ils: 1000, perPerson: true, people: 2, out: { depart: "06:00", arrive: "10:00", stops: 0, minutes: 240 }, back: { depart: "12:00", stops: 0, minutes: 250 }, bags: true, weather: 80 }),
    s("B", { ils: 1500, people: 2, out: { depart: "08:00", stops: 1, minutes: 400, layovers: [{ at: "ATH", minutes: 90 }] }, back: { stops: 1, minutes: 420, layovers: [{ at: "IST", minutes: 200 }] }, bags: false, weather: 60 }),
    s("C", { ils: 1500, people: 2, out: { stops: 1, layovers: [{ at: "VIE" }] } }),
  ];
  const rows = compareSaved(items);
  const row = (k: string) => rows.find((r) => r.key === k)!;
  assert.deepEqual(rows.map((r) => r.key), ["total", "person", "out", "back", "time", "stops", "waits", "longest", "bags", "airline", "source", "weather"]);
  assert.deepEqual(row("total").values, [2000, 1500, 1500]);
  assert.deepEqual(row("total").best, [1, 2], "a tie marks both");
  assert.deepEqual(row("person").values, [1000, 750, 750]);
  assert.deepEqual(row("time").values, [490, 820, undefined]);
  assert.deepEqual(row("time").best, [0]);
  assert.deepEqual(row("stops").best, [0]);
  assert.deepEqual(row("longest").values, [0, 200, undefined]);
  assert.deepEqual(row("bags").best, [0]);
  assert.deepEqual(row("weather").best, [0]);
  assert.deepEqual(row("source").best, []);
  assert.equal(totalOf(items[0]!.card), 2000);
  assert.equal(travelMinutes(items[2]!.card), undefined);
  // Stays: the rating row appears, the flight rows do not.
  const stays = compareSaved([s("H1", { rating: 8.1, nights: 3 }, "stay"), s("H2", { rating: 9, nights: 3, price: 300 }, "stay")]);
  assert.ok(stays.some((r) => r.key === "rating" && r.best[0] === 1));
  assert.ok(!stays.some((r) => r.key === "stops"));
});

test("sparkline: a falling price draws a falling line; fewer than two prices draw nothing", () => {
  assert.equal(sparkPath([{ ils: 5 }]), "");
  const p = sparkPath([{ ils: 1200 }, { ils: 1100 }, { ils: 1000 }], 80, 24);
  assert.equal(p, "M0,2 L40,12 L80,22");
  assert.equal(sparkPath([{ ils: 5 }, { ils: 5 }], 10, 20), "M0,10 L10,10");
});

test("tracking body: every N hours or daily at a time, until, target and drop share are checked", () => {
  const base = { mode: "every" as const, hours: 6, time: "09:00", until: "", target: "", percent: "" };
  assert.deepEqual(trackBody(base, "2027-01-01"), { ok: true, body: { when: "every 6 hours" } });
  assert.deepEqual(trackBody({ ...base, mode: "daily", time: "07:30", until: "2027-02-01", target: "999.6", percent: "10" }, "2027-01-01"), { ok: true, body: { when: "daily 07:30", until: "2027-02-01", maxIls: 1000, dropPercent: 10 } });
  assert.deepEqual(trackBody({ ...base, hours: 0 }, "2027-01-01"), { ok: false, error: "hours" });
  assert.deepEqual(trackBody({ ...base, mode: "daily", time: "25:00" }, "2027-01-01"), { ok: false, error: "time" });
  assert.deepEqual(trackBody({ ...base, until: "2026-12-31" }, "2027-01-01"), { ok: false, error: "until" });
  assert.deepEqual(trackBody({ ...base, target: "-5" }, "2027-01-01"), { ok: false, error: "target" });
  assert.deepEqual(trackBody({ ...base, percent: "95" }, "2027-01-01"), { ok: false, error: "percent" });
});

test("compare surface: a travel_compare step with two or more items becomes the chat card; anything else does not", () => {
  const item = compareFromResult("travel_compare", true, { surface: { kind: "travel-compare", data: { items: [{ id: "a" }, { id: "b" }] } } });
  assert.equal(item?.kind, "travel-compare");
  assert.equal(item?.id, "cmp-a-b");
  assert.equal(compareFromResult("travel_compare", true, { surface: { kind: "travel-compare", data: { items: [{ id: "a" }] } } }), undefined);
  assert.equal(compareFromResult("stay_search", true, { surface: { kind: "travel-compare", data: { items: [{}, {}] } } }), undefined);
  assert.equal(compareFromResult("travel_compare", false, { surface: { kind: "travel-compare", data: { items: [{}, {}] } } }), undefined);
});

test("saved: tours, the user's name and the trip's dates; compare has a dates row and a tour length row", () => {
  const body = tourSaveBody({ id: "t1", site: "viator", name: "Colosseum", rating: 4.7, durationH: 3, price: 55, url: "https://www.viator.com/x" }, { query: { city: "Rome", date: "2027-03-11", interests: [] } });
  assert.deepEqual(body?.query, { city: "Rome", date: "2027-03-11" });
  assert.equal((body?.card as { rating: number }).rating, 9.4);
  assert.equal(tourSaveBody({ id: "t2", site: "viator", name: "No price", url: "https://www.viator.com/y" }, { query: { city: "Rome", interests: [] } }), undefined);
  const list = parseSaved([
    { id: "a", kind: "flight", title: "TLV → FCO", label: "Rome with the kids", query: { from: "TLV", to: "FCO", depart: "2027-03-10", return: "2027-03-17" }, card: { name: "Wizz", source: "google", price: 1000, currency: "ILS", ils: 1000, people: 1 } },
    { id: "b", kind: "tour", title: "Rome · 2027-03-11", query: { city: "Rome", date: "2027-03-11" }, card: { name: "Colosseum", source: "viator", price: 55, currency: "USD", ils: 204, people: 1, hours: 3 } },
  ]);
  assert.equal(list.length, 2);
  assert.equal(savedName(list[0]!), "Rome with the kids");
  assert.equal(savedName(list[1]!), "Colosseum");
  assert.equal(list[0]!.dates, "2027-03-10 – 2027-03-17");
  const rows = compareSaved(list);
  assert.deepEqual(rows.find((r) => r.key === "dates")?.values, ["2027-03-10 – 2027-03-17", "2027-03-11"]);
  assert.deepEqual(rows.find((r) => r.key === "hours")?.values, [undefined, 3]);
});

test("last checks: each price's change against the look before it with a price; failed looks have none", () => {
  assert.deepEqual(checkDeltas([{ at: 4, ils: 900 }, { at: 3, error: "x" }, { at: 2, ils: 1100 }, { at: 1, ils: 1100 }]), [-200, undefined, 0, undefined]);
  const t = parseSaved([{ id: "a", kind: "stay", title: "x", card: { price: 1, currency: "USD" }, tracking: { id: "w", when: "every 6 hours", due: 1, history: [], checks: [{ at: 2, ils: 900, alert: "drop" }, { at: 1, error: "no key" }, { nope: 1 }] } }])[0]!.tracking!;
  assert.deepEqual(t.checks, [{ at: 2, ils: 900, alert: "drop" }, { at: 1, error: "no key" }]);
});
