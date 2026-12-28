import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anywhereRequest,
  cityMonthRequest,
  cityName,
  parseAnywhere,
  calendarPrices,
  defaultCurrencyMode,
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
  mayLeave,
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
  assert.equal(it.id, "TLV-FCO");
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

// --- The date grid -------------------------------------------------------------------------------------------------

import { GRID_HEAD, GRID_MAX_CELL, GRID_MIN_CELL, addDays as addDay, gridKey, gridLayout, gridRange, gridRequest, monthRequest, parseGrid, safeFlightUrl, shiftView, tripDays, viewOf, withAdults, withSpread, withTripLength, type FlightGridData } from "./flights-surface";

const GRID: FlightGridData = {
  mode: "around",
  departDates: ["2027-03-09", "2027-03-10", "2027-03-11"],
  returnDates: ["2027-03-16", "2027-03-17", "2027-03-18"],
  cells: {
    "2027-03-09|2027-03-16": { price: 300, source: "travelpayouts", transfers: 0, airline: "W6" },
    "2027-03-10|2027-03-17": { price: 240, source: "google" },
    "2027-03-11|2027-03-18": { price: 480, source: "travelpayouts" },
  },
  sources: ["travelpayouts", "google"],
  chosen: { depart: "2027-03-10", back: "2027-03-17" },
};

test("grid data: cells off the axes or without a price are dropped; a grid with no days is not a grid", () => {
  const g = parseGrid({ ...GRID, cells: { ...GRID.cells, "2027-04-01|2027-04-09": { price: 10, source: "x" }, "2027-03-09|2027-03-17": { price: 0, source: "x" }, "2027-03-09|2027-03-18": { source: "x" } } });
  assert.deepEqual(Object.keys(g!.cells).sort(), Object.keys(GRID.cells).sort());
  assert.equal(parseGrid({ ...GRID, departDates: [] }), undefined);
  assert.equal(parseGrid({ ...GRID, mode: "week" }), undefined);
  assert.equal(parseGrid(null), undefined);
  assert.deepEqual(parseGrid(GRID)!.chosen, GRID.chosen);
});

test("grid heat: the cheapest cell and the range follow the passengers; an empty grid has no cheapest", () => {
  assert.deepEqual(gridRange(GRID), { lo: 240, hi: 480, cheapest: { depart: "2027-03-10", back: "2027-03-17", price: 240 } });
  assert.deepEqual(gridRange(GRID, 3).cheapest, { depart: "2027-03-10", back: "2027-03-17", price: 720 });
  assert.deepEqual(gridRange({ ...GRID, cells: {} }), { lo: 0, hi: 0 });
  // The step of each cell uses the same heat steps as the month calendar: cheapest green, dearest red.
  const { lo, hi } = gridRange(GRID);
  assert.deepEqual([240, 300, 480].map((p) => heatStep(p, lo, hi)), [0, 1, 4]);
});

test("phone layout: wide room grows the cells to the cap, a 390 px phone keeps a minimum width and scrolls sideways", () => {
  assert.deepEqual(gridLayout(7, 1000), { cell: Math.min(GRID_MAX_CELL, Math.floor((1000 - GRID_HEAD) / 7)), scroll: false });
  assert.deepEqual(gridLayout(3, 390), { cell: Math.min(GRID_MAX_CELL, Math.floor((390 - GRID_HEAD) / 3)), scroll: false });
  assert.deepEqual(gridLayout(7, 390), { cell: GRID_MIN_CELL, scroll: true });
  assert.deepEqual(gridLayout(31, 390), { cell: GRID_MIN_CELL, scroll: true });
  assert.equal(gridLayout(0, 390).scroll, false);
});

test("navigation: ‹ › move a month grid by a month and a grid around days by a week; the request is the route, never the chat", () => {
  const month = viewOf({ ...GRID, mode: "month", chosen: undefined, departDates: ["2027-03-01"], returnDates: ["2027-04-01"] }, "TLV", "ROM", { currency2: "ILS" });
  assert.deepEqual([month.mode, month.month, month.returnMonth], ["month", "2027-03", "2027-04"]);
  assert.equal(gridRequest(month), "/api/travel/flights/grid?from=TLV&to=ROM&month=2027-03&returnMonth=2027-04&currency2=ILS");
  const next = shiftView(month, 1);
  assert.deepEqual([next.month, next.returnMonth], ["2027-04", "2027-05"]);
  assert.deepEqual([shiftView(month, -1).month, shiftView({ ...month, month: "2027-01", returnMonth: "2027-01" }, -1).month], ["2027-02", "2026-12"]);
  const around = viewOf(GRID, "TLV", "ROM");
  assert.deepEqual([around.mode, around.depart, around.back, around.spread], ["around", "2027-03-10", "2027-03-17", 1]);
  assert.equal(gridRequest(around), "/api/travel/flights/grid?from=TLV&to=ROM&depart=2027-03-10&back=2027-03-17&spread=1");
  const moved = shiftView(around, 1);
  assert.deepEqual([moved.depart, moved.back], ["2027-03-17", "2027-03-24"]);
  for (const v of [month, next, around, moved]) {
    assert.ok(gridRequest(v).startsWith("/api/travel/flights/grid?"));
    assert.ok(!gridRequest(v).includes("/api/conversations"));
  }
});

test("navigation: the month calendar's ‹ › call the prices route with the same query, and keep the second currency; no chat message", () => {
  const r = monthRequest({ from: "TLV", to: "ROM", month: "2027-03", returnMonth: "2027-03", second: { currency: "ILS", rate: 3.6, date: "2026-11-27", stale: false } }, 1);
  assert.equal(r.path, "/api/travel/search/flight-prices");
  assert.deepEqual(r.body, { from: "TLV", to: "ROM", month: "2027-04", return_month: "2027-04", currency2: "ILS" });
  assert.ok(!r.path.includes("conversations"));
  assert.deepEqual(monthRequest({ from: "TLV", to: "ROM", month: "2027-12" }, 1).body, { from: "TLV", to: "ROM", month: "2028-01" });
});

test("grid header: trip length, spread and passengers stay in range and keep the rest of the view", () => {
  const v = viewOf(GRID, "TLV", "ROM", { spread: 3 });
  assert.equal(tripDays(v.depart!, v.back!), 7);
  assert.equal(withTripLength(v, 10).back, "2027-03-20");
  assert.equal(withTripLength(v, 0).back, "2027-03-11");
  assert.equal(withTripLength(v, 99).back, addDay("2027-03-10", 60));
  assert.equal(withTripLength({ ...v, mode: "month" }, 10).back, v.back);
  assert.equal(withSpread(v, 20).spread, 7);
  assert.equal(withSpread(v, 0).spread, 3);
  assert.equal(withAdults(v, 12).adults, 9);
  assert.equal(withAdults(v, -1).adults, 1);
  assert.equal(gridKey("a", "b"), "a|b");
});

test("opened pages: only Aviasales and the three flight sites, over https", () => {
  assert.ok(safeFlightUrl("https://www.aviasales.com/search/TLV1003FCO1"));
  assert.ok(safeFlightUrl("https://www.google.com/travel/flights?q=x"));
  assert.ok(safeFlightUrl("https://www.kayak.com/flights/TLV-FCO/2027-03-10"));
  assert.equal(safeFlightUrl("http://www.kayak.com/x"), undefined);
  assert.equal(safeFlightUrl("https://kayak.com.evil.example/x"), undefined);
  assert.equal(safeFlightUrl("https://user:pw@www.kayak.com/x"), undefined);
  assert.equal(safeFlightUrl(undefined), undefined);
});

test("grid: cheaper nearby pairs than the chosen one, cheapest first, with the saving for the passengers", async () => {
  const { cheaperNearby } = await import("./flights-surface");
  const g = { mode: "around" as const, departDates: ["2027-03-09", "2027-03-10"], returnDates: ["2027-03-16", "2027-03-17"], sources: ["travelpayouts"], chosen: { depart: "2027-03-10", back: "2027-03-17" }, cells: {
    "2027-03-10|2027-03-17": { price: 300, source: "travelpayouts" },
    "2027-03-09|2027-03-16": { price: 220, source: "travelpayouts" },
    "2027-03-09|2027-03-17": { price: 260, source: "travelpayouts" },
    "2027-03-10|2027-03-16": { price: 320, source: "travelpayouts" },
  } };
  assert.deepEqual(cheaperNearby(g, 2), [{ depart: "2027-03-09", back: "2027-03-16", price: 440, saving: 160 }, { depart: "2027-03-09", back: "2027-03-17", price: 520, saving: 80 }]);
  assert.deepEqual(cheaperNearby({ ...g, chosen: undefined }), []);
  assert.deepEqual(cheaperNearby(g, 1, 1).length, 1);
});

test("defaultCurrencyMode: shekels first, another currency beside USD, USD alone without a rate", () => {
  const rate = { rate: 3.6, date: "2026-11-27", stale: false };
  assert.equal(defaultCurrencyMode({ currency: "ILS", ...rate }), "second");
  assert.equal(defaultCurrencyMode({ currency: "EUR", ...rate }), "both");
  assert.equal(defaultCurrencyMode(null), "usd");
  assert.equal(defaultCurrencyMode(undefined), "usd");
});

test("anywhere: only whole cities are kept, the card is made, and a tap asks for that city's month", () => {
  const raw = { anywhere: true, from: "TLV", month: "2027-03", cities: [{ city: "ATH", airport: "ATH", date: "2027-03-10", price: 40, airline: "W6", transfers: 0 }, { city: "x", date: "2027-03-10", price: 1 }, { city: "ROM", date: "bad", price: 5 }], fetchedAt: 5, stale: false, source: "s" };
  const d = parseAnywhere(raw)!;
  assert.deepEqual(d.cities.map((c) => c.city), ["ATH"]);
  assert.equal(flightsFromResult("flight_prices", true, { surface: { kind: "flight-prices", data: raw } })?.id, "TLV-anywhere-2027-03-5");
  assert.equal(parseAnywhere({ from: "TLV", cities: [] }), undefined);
  assert.deepEqual(cityMonthRequest(d, d.cities[0]!).body, { from: "TLV", to: "ATH", month: "2027-03" });
  assert.deepEqual(anywhereRequest({ from: "TLV" }).body, { from: "TLV" });
  assert.equal(cityName("ATH", true), "אתונה");
  assert.equal(cityName("QQQ", false), "");
});

test("date limits: parsed, kept by every request of the surface, and days outside them are not allowed", () => {
  const limits = { earliest: "2027-02-26" };
  const d = parseFlightData({ from: "TLV", to: "FCO", month: "2027-02", calendar: { out: [] }, limits, asked: { depart: "2027-02-26" }, nearest: [{ date: "2027-02-27", price: 110 }, { date: "bad", price: 1 }] })!;
  assert.deepEqual([d.limits, d.asked, d.nearest], [limits, { depart: "2027-02-26" }, [{ date: "2027-02-27", price: 110 }]]);
  assert.equal(mayLeave("2027-02-25", d.limits), false);
  assert.equal(mayLeave("2027-02-26", d.limits), true);
  assert.equal(monthRequest(d, 1).body.earliest_depart, "2027-02-26");
  assert.equal(anywhereRequest(d).body.earliest_depart, "2027-02-26");
  assert.match(gridRequest({ from: "TLV", to: "FCO", mode: "month", month: "2027-02", spread: 3, adults: 1, limits }), /earliest=2027-02-26/);
});

test("a repeated search on one route keeps one card id, so the latest replaces it", () => {
  const item = (to: string, month: string, fetchedAt: number) => flightsFromResult("flight_prices", true, { surface: { kind: "flight-prices", data: { from: "TLV", to, month, calendar: { out: [] }, fetchedAt } } })!;
  assert.equal(item("FCO", "2027-02", 1).id, item("FCO", "2027-03", 2).id);
  assert.notEqual(item("FCO", "2027-02", 1).id, item("ATH", "2027-02", 1).id);
});
