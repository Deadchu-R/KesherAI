import assert from "node:assert/strict";
import { test } from "node:test";
import { secondFrom, airlinesOf, applyFilters, cardOf, dayPartOf, detailsOf, durationText, filtersOn, longestHours, noFilters, parseFlightRows, pricesOf, sortRows, stopsOf, totalMinutes, type FlightFilters, type FlightRowData } from "./flight-filters";

const row = (id: string, over: Partial<FlightRowData> = {}): FlightRowData => ({ id, source: "google", airline: "Wizz Air", out: { depart: "06:10", arrive: "09:05", stops: 0, minutes: 235 }, price: 200, currency: "USD", ils: 720, ...over });
const ROWS = [
  row("a"),
  row("b", { airline: "Israir", out: { depart: "13:00", arrive: "19:30", stops: 1, minutes: 390 }, price: 150, ils: 540 }),
  row("c", { airline: "El Al LY", source: "amadeus", out: { depart: "22:30", arrive: "01:20", stops: 0, minutes: 230 }, back: { depart: "10:00", arrive: "13:00", stops: 0, minutes: 240 }, price: 700, currency: "EUR", ils: 2700 }),
  row("d", { airline: "Ryanair", source: "kayak", out: { stops: 2 }, price: 90, ils: 324 }),
];
const f = (p: Partial<FlightFilters>): FlightFilters => ({ ...noFilters(), ...p });
const ids = (rows: FlightRowData[]) => rows.map((r) => r.id);

test("filters: direct only, up to N connections; a row's worst leg counts", () => {
  assert.deepEqual(ids(applyFilters(ROWS, f({ direct: true }))), ["a", "c"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ maxStops: 1 }))), ["a", "b", "c"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ maxStops: 2 }))), ["a", "b", "c", "d"]);
  assert.equal(stopsOf(row("x", { back: { stops: 2 } })), 2);
  // "Direct only" wins over a larger limit.
  assert.deepEqual(ids(applyFilters(ROWS, f({ direct: true, maxStops: 2 }))), ["a", "c"]);
});

test("filters: total duration (out and back together); a row that does not say is kept", () => {
  assert.equal(totalMinutes(ROWS[2]!), 470);
  assert.equal(totalMinutes(ROWS[3]!), undefined);
  assert.deepEqual(ids(applyFilters(ROWS, f({ maxHours: 5 }))), ["a", "d"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ maxHours: 8 }))), ["a", "b", "c", "d"]);
  assert.equal(longestHours(ROWS), 8);
  assert.equal(longestHours([ROWS[3]!]), 0);
});

test("filters: time windows by part of the day for the outbound leg", () => {
  assert.deepEqual(["00:00", "04:59", "05:00", "11:59", "12:00", "17:59", "18:00", "23:59"].map(dayPartOf), ["night", "night", "morning", "morning", "afternoon", "afternoon", "evening", "evening"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ departParts: ["morning"] }))), ["a", "d"], "d does not say its time, so it stays");
  assert.deepEqual(ids(applyFilters(ROWS, f({ departParts: ["afternoon", "evening"] }))), ["b", "c", "d"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ arriveParts: ["night"] }))), ["c", "d"]);
});

test("filters: airlines in and out by name or code, and the sources", () => {
  assert.deepEqual(ids(applyFilters(ROWS, f({ include: ["wizz"] }))), ["a"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ include: ["LY"] }))), ["c"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ include: ["Israir", "Ryanair"] }))), ["b", "d"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ exclude: ["ryanair", "wizz air"] }))), ["b", "c"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ include: ["Israir"], exclude: ["Israir"] }))), []);
  assert.deepEqual(ids(applyFilters(ROWS, f({ sources: ["google", "kayak"] }))), ["a", "b", "d"]);
  assert.deepEqual(ids(applyFilters(ROWS, f({ include: [" "] }))), [], "a blank name matches nothing");
  assert.deepEqual(airlinesOf([...ROWS, row("e")]), [{ name: "Wizz Air", count: 2 }, { name: "El Al LY", count: 1 }, { name: "Israir", count: 1 }, { name: "Ryanair", count: 1 }]);
});

test("filters: combined, and the count of filters on", () => {
  assert.deepEqual(ids(applyFilters(ROWS, f({ maxStops: 1, maxHours: 8, exclude: ["israir"] }))), ["a", "c"]);
  assert.equal(filtersOn(noFilters()), 0);
  assert.equal(filtersOn(f({ direct: true, maxStops: 1, maxHours: 5, include: ["x"] })), 3, "direct covers the stops limit");
});

test("ranking: cheapest, fastest, fewest connections, and best (price, time and stops together)", () => {
  assert.deepEqual(ids(sortRows(ROWS, "cheapest")), ["d", "b", "a", "c"]);
  assert.deepEqual(ids(sortRows(ROWS, "fastest")), ["a", "b", "c", "d"]);
  assert.deepEqual(ids(sortRows(ROWS, "fewest")), ["a", "c", "b", "d"]);
  const best = ids(sortRows(ROWS, "best"));
  assert.equal(best[0], "a", "cheap and fast and direct wins");
  assert.equal(best.at(-1), "c", "the dearest is last even though it is direct");
  assert.deepEqual(ids(sortRows([ROWS[0]!], "best")), ["a"]);
  assert.deepEqual(ids(sortRows([], "best")), []);
  // The input is not changed.
  assert.deepEqual(ids(ROWS), ["a", "b", "c", "d"]);
});

test("card data: price per person and for the group, by whether the source says per person or for everyone", () => {
  const site = pricesOf(row("s", { price: 168, ils: 605 }), 3);
  assert.deepEqual(site.person, { amount: 168, currency: "USD", ils: 605 });
  assert.deepEqual(site.group, { amount: 504, currency: "USD", ils: 1815 });
  const api = pricesOf(ROWS[2]!, 2);
  assert.deepEqual(api.group, { amount: 700, currency: "EUR", ils: 2700 });
  assert.deepEqual(api.person, { amount: 350, currency: "EUR", ils: 1350 });
  const c = cardOf(ROWS[2]!, 2);
  assert.deepEqual([c.airline, c.times, c.backTimes, c.stops, c.duration, c.perPersonSource], ["El Al LY", "22:30 → 01:20", "10:00 → 13:00", 0, "7h50", false]);
  assert.equal(cardOf(ROWS[3]!, 1).times, "");
  assert.equal(durationText(235), "3h55");
  assert.equal(durationText(undefined), "");
});

test("details sheet: legs, what the source does not say, and only safe pages to open", () => {
  const data = { query: { from: "TLV", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 2, cabin: "economy" }, links: [{ site: "kayak", url: "https://www.kayak.com/flights/x" }, { site: "google", url: "https://evil.example/x" }] };
  const d = detailsOf({ ...ROWS[0]!, back: { depart: "17:30", stops: 1 }, url: "https://www.google.com/travel/flights?q=x" }, data);
  assert.deepEqual(d.legs.map((l) => [l.label, l.depart, l.arrive, l.stops, l.duration]), [["out", "06:10", "09:05", 0, "3h55"], ["back", "17:30", undefined, 1, ""]]);
  assert.deepEqual(d.notes, ["layover-unknown", "bags-unknown", "per-person", "never-books"]);
  assert.deepEqual(d.links.map((l) => l.label), ["Google Flights", "Kayak"]);
  assert.ok(d.links.every((l) => l.url.startsWith("https://")));
  assert.deepEqual(detailsOf(ROWS[2]!, data).notes, ["bags-unknown", "group-total", "never-books"]);
});

test("parse: only rows with a price and a first leg; the data of another shape is not a search", () => {
  const good = { query: { from: "TLV", to: "FCO", depart: "2027-03-10", adults: 2, cabin: "economy" }, rows: [{ id: "a", source: "google", airline: "W", out: { depart: "06:10", stops: 0 }, price: 9, currency: "USD" }, { id: "b", source: "google", out: { stops: 0 }, price: 0, currency: "USD" }, { id: "c", source: "x", out: {}, price: 5, currency: "USD" }, null], links: [], used: ["google"], readNote: "", errors: [], fetchedAt: 1 };
  const p = parseFlightRows(good)!;
  assert.deepEqual(ids(p.rows), ["a"]);
  assert.equal(p.query.adults, 2);
  assert.equal(parseFlightRows({ rows: [] }), undefined);
  assert.equal(parseFlightRows(null), undefined);
});

test("second currency: the shekel rate the rows imply, from a USD row with both prices", () => {
  assert.deepEqual(secondFrom([ROWS[2]!, ROWS[0]!]), { currency: "ILS", rate: 3.6, date: "", stale: false });
  assert.equal(secondFrom([ROWS[2]!]), undefined);
  assert.equal(secondFrom([]), undefined);
});
