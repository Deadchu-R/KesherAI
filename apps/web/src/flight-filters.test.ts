import assert from "node:assert/strict";
import { test } from "node:test";
import { layoverCitiesOf, layoversOf, stopoverOf, secondFrom, airlinesOf, applyFilters, cardOf, dayPartOf, detailsOf, durationText, filtersOn, longestHours, noFilters, parseFlightRows, pricesOf, sortRows, stopsOf, totalMinutes, type FlightFilters, type FlightRowData, seatsOf } from "./flight-filters";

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

const LAY: FlightRowData[] = [
  { id: "d", source: "amadeus", airline: "El Al", out: { stops: 0, minutes: 240 }, price: 400, currency: "USD", bags: true },
  { id: "short", source: "amadeus", airline: "Aegean", out: { stops: 1, minutes: 400, layovers: [{ at: "ATH", minutes: 70 }] }, price: 250, currency: "USD", bags: false },
  { id: "long", source: "duffel", airline: "Turkish", out: { stops: 1, minutes: 1900, layovers: [{ at: "IST", minutes: 26 * 60 }] }, back: { stops: 1, layovers: [{ at: "VIE", minutes: 120 }] }, price: 230, currency: "USD", bags: true },
  { id: "site", source: "google", airline: "Wizz", out: { stops: 1, minutes: 500 }, price: 150, currency: "USD" },
];
const layIds = (f: Partial<FlightFilters>) => applyFilters(LAY, { ...noFilters(), ...f }).map((r) => r.id);

test("flight filters: checked bag hides rows that say no bag, keeps the unknown ones", () => {
  assert.deepEqual(layIds({ bags: true }), ["d", "long", "site"]);
});

test("flight filters: layover length min/max apply to every known wait; unknown waits are kept", () => {
  assert.deepEqual(layIds({ layoverMin: 2 }), ["d", "long", "site"]);
  assert.deepEqual(layIds({ layoverMax: 3 }), ["d", "short", "site"]);
  assert.deepEqual(layIds({ layoverMin: 1.5, layoverMax: 30 }), ["d", "long", "site"]);
});

test("flight filters: layover city include / exclude", () => {
  assert.deepEqual(layIds({ viaOut: ["IST"] }), ["d", "short", "site"]);
  // Connect only in ATH: the IST/VIE row goes; direct and unknown-city rows stay.
  assert.deepEqual(layIds({ viaIn: ["ATH"] }), ["d", "short", "site"]);
  assert.deepEqual(layIds({ viaIn: ["IST", "VIE"] }), ["d", "long", "site"]);
  assert.deepEqual(layoverCitiesOf(LAY), [{ at: "ATH", count: 1 }, { at: "IST", count: 1 }, { at: "VIE", count: 1 }]);
});

test("flight filters: adventurer shows only rows with a 12-72 h stopover, as a bonus city visit on the card", () => {
  assert.deepEqual(layIds({ adventurer: true }), ["long"]);
  assert.deepEqual(stopoverOf(LAY[2]!), { at: "IST", hours: 26 });
  assert.equal(stopoverOf({ ...LAY[2]!, out: { stops: 1, layovers: [{ at: "IST", minutes: 80 * 60 }] }, back: undefined }), undefined);
  const c = cardOf(LAY[2]!, 1);
  assert.deepEqual(c.stopover, { at: "IST", hours: 26 });
  assert.equal(c.via, "IST 26h00 · VIE 2h00");
  assert.equal(c.bags, true);
  assert.equal(layoversOf(LAY[0]!).length, 0);
  assert.equal(filtersOn({ ...noFilters(), bags: true, layoverMax: 4, viaOut: ["IST"], adventurer: true }), 4);
});

test("flight details: known layovers and bags drop the 'unknown' notes and list the connections per leg", () => {
  const d = detailsOf(LAY[2]!, { query: { from: "TLV", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 1, cabin: "economy" }, links: [] });
  assert.deepEqual(d.notes, ["group-total", "never-books"]);
  assert.deepEqual(d.legs.map((l) => l.via), [["IST 26h00"], ["VIE 2h00"]]);
  assert.ok(detailsOf(LAY[3]!, { query: { from: "TLV", to: "FCO", depart: "2027-03-10", adults: 1, cabin: "economy" }, links: [] }).notes.includes("layover-unknown"));
  // Layovers and bags survive the data check.
  const p = parseFlightRows({ query: { from: "TLV", to: "FCO", depart: "2027-03-10" }, rows: [{ ...LAY[2], out: { ...LAY[2]!.out, layovers: [{ at: "IST", minutes: 1560 }, { at: "bad" }] } }] })!;
  assert.deepEqual(p.rows[0]!.out.layovers, [{ at: "IST", minutes: 1560 }]);
  assert.equal(p.rows[0]!.bags, true);
});

test("seatsOf: adults and children 2+ pay a seat, a lap infant does not", () => {
  assert.equal(seatsOf({ adults: 2, childAges: [8, 1] }), 3);
  assert.equal(seatsOf({ adults: 1 }), 1);
});
