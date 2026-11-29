import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calendarPrices,
  cheapestDay,
  cheapestDirect,
  filterOptions,
  flightsFromResult,
  heatStep,
  kindCounts,
  legUrl,
  monthGrid,
  optionPath,
  parseFlightData,
  priceText,
  safeFareUrl,
  searchUrl,
  shiftMonth,
  type FlightOption,
  type OptionKind,
} from "./flights-surface";

const leg = (from: string, to: string, date: string, price: number, url?: string) => ({ from, to, date, departAt: `${date}T06:10:00+02:00`, price, airline: "W6", flightNumber: "123", transfers: 0, ...(url ? { url } : {}) });
const options: FlightOption[] = [
  { kind: "self-transfer", total: 41, direct: false, legs: [leg("TLV", "BUD", "2027-03-09", 19), leg("BUD", "FCO", "2027-03-11", 22)], hub: "BUD", gapDays: 2, warnings: ["self-transfer", "check-visa", "recheck-bags", "min-connection"] },
  { kind: "connection", total: 54, direct: false, legs: [{ ...leg("TLV", "FCO", "2027-03-10", 54), transfers: 1 }], warnings: [] },
  { kind: "direct", total: 68, direct: true, legs: [leg("TLV", "FCO", "2027-03-16", 68, "https://www.aviasales.com/search/TLV1603FCO1?t=x")], warnings: [] },
];
const raw = {
  from: "TLV", to: "FCO", month: "2027-03", currency: "USD",
  second: { currency: "ILS", rate: 3.6, date: "2026-11-27", stale: false },
  calendar: { out: [
    { date: "2027-03-09", price: 41, direct: null, airline: "W6", transfers: 1 },
    { date: "2027-03-10", price: 54, direct: 90, airline: "A3", transfers: 1 },
    { date: "2027-03-16", price: 68, direct: 68, airline: "LY", transfers: 0 },
    { date: "bad", price: 1 },
  ], roundTrip: [{ date: "2027-03-09", price: 120, direct: null, airline: "W6", transfers: 1 }] },
  options: [...options, { kind: "teleport", total: 1, legs: [] }],
  hubs: ["BUD"], fetchedAt: 1_800_000_000_000, stale: false, errors: [], source: "Travelpayouts",
};

test("parseFlightData keeps the route, good days and options, and drops the rest", () => {
  const d = parseFlightData(raw)!;
  assert.equal(d.calendar.out.length, 3);
  assert.equal(d.options.length, 3);
  assert.equal(d.second?.currency, "ILS");
  assert.equal(parseFlightData({ ...raw, from: "tel aviv" }), undefined);
  assert.equal(parseFlightData({ ...raw, month: "2027-13" }), undefined);
  assert.equal(parseFlightData(null), undefined);
  assert.equal(parseFlightData({ ...raw, second: null })!.second, null);
});

test("flightsFromResult makes one item from a flight_prices step with surface data only", () => {
  const it = flightsFromResult("flight_prices", true, { surface: { kind: "flight-prices", data: raw } })!;
  assert.equal(it.kind, "flights");
  assert.equal(it.id, "TLV-FCO-2027-03-1800000000000");
  assert.equal(parseFlightData(JSON.parse(it.data))!.options.length, 3);
  assert.equal(flightsFromResult("flight_prices", false, { surface: { kind: "flight-prices", data: raw } }), undefined);
  assert.equal(flightsFromResult("flight_prices", true), undefined);
  assert.equal(flightsFromResult("travel_search", true, { surface: { kind: "flight-prices", data: raw } }), undefined);
  assert.equal(flightsFromResult("flight_prices", true, { surface: { kind: "other", data: raw } }), undefined);
});

test("heatStep spreads prices over 5 steps from cheapest to dearest", () => {
  assert.equal(heatStep(41, 41, 172), 0);
  assert.equal(heatStep(172, 41, 172), 4);
  assert.equal(heatStep(110, 41, 172), 2);
  assert.equal(heatStep(50, 50, 50), 0);
  assert.equal(heatStep(10, 41, 172), 0);
});

test("priceText shows USD, USD with the second currency, or the second alone", () => {
  const s = { currency: "ILS", rate: 3.6, date: "", stale: false };
  assert.deepEqual(priceText(41, "usd", s, "en"), { main: "$41" });
  assert.deepEqual(priceText(41, "both", s, "en"), { main: "$41", sub: "₪148" });
  assert.deepEqual(priceText(41, "second", s, "en"), { main: "₪148" });
  assert.deepEqual(priceText(41, "both", null, "en"), { main: "$41" });
  assert.equal(priceText(1234, "usd", s, "en").main, "$1,234");
  assert.equal(priceText(12_500, "usd", s, "en", true).main, "$12.5K");
  // Hebrew: the same digits, the shekel sign per the Hebrew locale.
  assert.match(priceText(41, "second", s, "he").main, /148/);
  assert.match(priceText(41, "second", s, "he").main, /₪/);
});

test("filterOptions keeps the chips' kinds and the picked day, in rank order", () => {
  const none = new Set<OptionKind>();
  assert.equal(filterOptions(options, none).length, 3);
  assert.deepEqual(filterOptions(options, new Set<OptionKind>(["direct", "self-transfer"])).map((o) => o.kind), ["self-transfer", "direct"]);
  assert.deepEqual(filterOptions(options, none, "2027-03-10").map((o) => o.kind), ["connection"]);
  assert.deepEqual(kindCounts(options), { direct: 1, connection: 1, "round-trip": 0, "one-ways": 0, "self-transfer": 1 });
});

test("calendarPrices follows the chips: direct only, round trip only, else the cheapest", () => {
  const d = parseFlightData(raw)!;
  assert.deepEqual([...calendarPrices(d, new Set()).entries()], [["2027-03-09", 41], ["2027-03-10", 54], ["2027-03-16", 68]]);
  assert.deepEqual([...calendarPrices(d, new Set<OptionKind>(["direct"])).entries()], [["2027-03-10", 90], ["2027-03-16", 68]]);
  assert.deepEqual([...calendarPrices(d, new Set<OptionKind>(["round-trip"])).entries()], [["2027-03-09", 120]]);
  assert.equal(cheapestDay(d.calendar.out)!.date, "2027-03-09");
  assert.deepEqual(cheapestDirect(d.calendar.out), { date: "2027-03-16", price: 68 });
});

test("monthGrid starts on Sunday; shiftMonth crosses years", () => {
  const g = monthGrid("2027-03");
  assert.equal(g.lead, 1); // 1 March 2027 is a Monday.
  assert.equal(g.days.length, 31);
  assert.equal(monthGrid("2028-02").days.length, 29);
  assert.equal(shiftMonth("2027-01", -1), "2026-12");
  assert.equal(shiftMonth("2027-12", 1), "2028-01");
});

test("only Aviasales pages open; a day's search page is built from the route", () => {
  assert.equal(safeFareUrl("https://www.aviasales.com/search/X"), "https://www.aviasales.com/search/X");
  assert.equal(safeFareUrl("https://evil.example/aviasales.com"), undefined);
  assert.equal(safeFareUrl("http://www.aviasales.com/x"), undefined);
  assert.equal(safeFareUrl("javascript:alert(1)"), undefined);
  assert.equal(searchUrl("TLV", "FCO", "2027-03-09"), "https://www.aviasales.com/search/TLV0903FCO1");
  assert.equal(searchUrl("TLV", "FCO", "2027-03-09", "2027-03-16"), "https://www.aviasales.com/search/TLV0903FCO16031");
  assert.equal(searchUrl("TLV", "fco/../x", "2027-03-09"), undefined);
  assert.equal(legUrl(options[2]!.legs[0]!), "https://www.aviasales.com/search/TLV1603FCO1?t=x");
  assert.equal(legUrl(leg("TLV", "BUD", "2027-03-09", 1, "https://other.example/")), "https://www.aviasales.com/search/TLV0903BUD1");
  assert.equal(optionPath(options[0]!), "TLV → BUD → FCO");
  assert.equal(optionPath(options[2]!), "TLV → FCO");
});
