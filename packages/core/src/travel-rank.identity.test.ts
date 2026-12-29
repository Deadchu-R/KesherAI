import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { GRID_MAX_DAYS, GRID_MAX_SPREAD, addDays, buildGrid, gridAxes, gridKey, monthsOf, type GridAxesInput, type GridEntry } from "./travel/flight-grid.js";
import { BEST_MAX_OPTIONS, bestText, rankBest, type BestInput, type BestResult } from "./travel/best-option.js";

/**
 * Golden cases for the Rust port (apps/kesherd/crates/kesher-core/src/travel_rank.rs): the fixture is what this
 * TypeScript makes of made-up inputs, and the Rust test must make the same. The test fails when the fixture is stale;
 * `KESHER_WRITE_GOLDEN=1` (or a missing file) writes it again.
 */
const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/travel_rank.jsonl", import.meta.url));

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("consts", null, { days: GRID_MAX_DAYS, spread: GRID_MAX_SPREAD, options: BEST_MAX_OPTIONS });

for (const [date, days] of [["2026-12-28", 1], ["2026-12-31", 1], ["2028-02-28", 1], ["2028-02-28", 2], ["2027-03-01", -1], ["2026-01-01", -400], ["2026-06-15", 0], ["2026-03-10", 7000], ["2026-02-30", 1], ["junk", 1]] as const) {
  let out: string | undefined;
  try {
    out = addDays(date, days);
  } catch {
    out = undefined;
  }
  add("addDays", { date, days }, out);
}

const axesInputs: GridAxesInput[] = [
  { depart: "2026-12-28", back: "2027-01-04", spread: 3, today: "2026-01-01" },
  { depart: "2026-12-28", back: "2027-01-04", spread: 3, today: "2026-12-28" },
  { depart: "2026-12-28", back: "2027-01-01", spread: 3, today: "2026-12-27" },
  { depart: "2026-06-10", back: "2026-06-17", spread: 0, today: "2026-01-01" },
  { depart: "2026-06-10", back: "2026-06-17", spread: 0.4, today: "2026-01-01" },
  { depart: "2026-06-10", back: "2026-06-17", spread: 2.5, today: "2026-01-01" },
  { depart: "2026-06-10", back: "2026-06-17", spread: -2, today: "2026-01-01" },
  { depart: "2026-06-10", back: "2026-06-17", spread: 99, today: "2026-01-01" },
  { depart: "2026-06-10", back: "2026-06-17", spread: 3, today: "2027-01-01" },
  { month: "2026-07", returnMonth: "2026-07", today: "2026-01-01" },
  { month: "2026-07", returnMonth: "2026-08", today: "2026-07-20" },
  { month: "2028-02", returnMonth: "2028-03", today: "2028-01-01" },
  { month: "2026-02", returnMonth: "2026-02", today: "2026-02-10" },
  { month: "2026-01", returnMonth: "2026-01", today: "2026-02-10" },
];
for (const input of axesInputs) add("gridAxes", input, gridAxes(input));
assert.throws(() => gridAxes({ depart: "nope", back: "2026-01-01", spread: 3, today: "2026-01-01" }));
add("gridAxes", { depart: "nope", back: "2026-01-01", spread: 3, today: "2026-01-01" }, null);

const around = gridAxes({ depart: "2026-06-10", back: "2026-06-17", spread: 2, today: "2026-01-01" });
const entries: GridEntry[] = [
  { depart: "2026-06-10", back: "2026-06-17", price: 500, source: "travelpayouts" as GridEntry["source"] },
  { depart: "2026-06-10", back: "2026-06-17", price: 450, source: "kayak" as GridEntry["source"], transfers: 1, airline: "XY", url: "https://example.com/a" },
  { depart: "2026-06-10", back: "2026-06-17", price: 460, source: "momondo" as GridEntry["source"] },
  { depart: "2026-06-09", back: "2026-06-18", price: 300, source: "kayak" as GridEntry["source"], transfers: 0 },
  { depart: "2026-06-08", back: "2026-06-15", price: 700, source: "travelpayouts" as GridEntry["source"], airline: "ZZ" },
  { depart: "2026-06-12", back: "2026-06-12", price: 100, source: "kayak" as GridEntry["source"] },
  { depart: "2026-06-12", back: "2026-06-11", price: 100, source: "kayak" as GridEntry["source"] },
  { depart: "2026-06-11", back: "2026-06-16", price: 0, source: "kayak" as GridEntry["source"] },
  { depart: "2026-06-11", back: "2026-06-16", price: -5, source: "kayak" as GridEntry["source"] },
  { depart: "2026-07-11", back: "2026-07-16", price: 50, source: "kayak" as GridEntry["source"] },
  { depart: "2026-6-11", back: "2026-06-16", price: 50, source: "kayak" as GridEntry["source"] },
  { depart: "2026-06-11", back: "2026-06-16", price: 880.5, source: "momondo" as GridEntry["source"], transfers: 2 },
];
add("buildGrid", { axes: around, entries }, buildGrid(around, entries));
add("buildGrid", { axes: around, entries, chosen: { depart: "2026-06-10", back: "2026-06-17" } }, buildGrid(around, entries, { depart: "2026-06-10", back: "2026-06-17" }));
const monthAxes = gridAxes({ month: "2026-07", returnMonth: "2026-08", today: "2026-01-01" });
add("buildGrid", { axes: monthAxes, entries: [{ depart: "2026-07-31", back: "2026-08-01", price: 10, source: "kayak" }, { depart: "2026-07-01", back: "2026-08-31", price: 20.25, source: "momondo" }] }, buildGrid(monthAxes, [{ depart: "2026-07-31", back: "2026-08-01", price: 10, source: "kayak" as GridEntry["source"] }, { depart: "2026-07-01", back: "2026-08-31", price: 20.25, source: "momondo" as GridEntry["source"] }]));
add("buildGrid", { axes: { mode: "around", departDates: [], returnDates: [] }, entries }, buildGrid({ mode: "around", departDates: [], returnDates: [] }, entries));
add("gridKey", { depart: "2026-06-10", back: "2026-06-17" }, gridKey("2026-06-10", "2026-06-17"));
for (const days of [[], ["2026-06-30", "2026-07-01", "2026-07-02", "2026-06-01"], ["2026-12-31", "2027-01-01"]]) add("monthsOf", days, monthsOf(days));

const wx = (score: number, rainyDays = 1, days = 7, kind = "forecast", tempMax = 24) => ({ kind, score, tempMax, rainyDays, days });
const trip = (to: string, price: BestInput["price"], rest: Partial<BestInput> = {}): BestInput => ({ to, depart: "2026-07-01", ...(rest.return !== undefined ? { return: rest.return } : {}), ...(price ? { price } : {}), ...(rest.minutes !== undefined ? { minutes: rest.minutes } : {}), ...(rest.stops !== undefined ? { stops: rest.stops } : {}), ...(rest.airline ? { airline: rest.airline } : {}), ...(rest.weather ? { weather: rest.weather } : {}) });
const lists: BestInput[][] = [
  [],
  [trip("ATH", { amount: 300, currency: "USD", ils: 1100 })],
  [trip("ATH", { amount: 300, currency: "USD", ils: 1100 }, { return: "2026-07-08", minutes: 200, stops: 0, weather: wx(90), airline: "A3" }), trip("LON", { amount: 250, currency: "USD", ils: 900 }, { return: "2026-07-08", minutes: 300, stops: 1, weather: wx(50, 4) }), trip("PAR", { amount: 280, currency: "USD", ils: 1000 }, { return: "2026-07-08", minutes: 280, stops: 1, weather: wx(70, 2, 7, "climate") })],
  [trip("ATH", { amount: 300, currency: "USD", ils: 1100 }), trip("LON", { amount: 250, currency: "EUR" }), trip("ROM", { amount: 400, currency: "USD", ils: 1500 })],
  [trip("ATH", { amount: 300, currency: "USD" }), trip("LON", { amount: 250, currency: "EUR" }), trip("ROM", { amount: 250, currency: "USD" })],
  [trip("ATH", undefined), trip("LON", undefined, { weather: wx(80) }), trip("ROM", { amount: 400, currency: "USD", ils: 1500 }, { minutes: 150 })],
  [trip("ATH", undefined)],
  [trip("ATH", { amount: 300, currency: "USD", ils: 1100 }, { minutes: 200, stops: 1 }), trip("LON", { amount: 300, currency: "USD", ils: 1100 }, { minutes: 200, stops: 1 }), trip("ROM", { amount: 300, currency: "USD", ils: 1100 }, { minutes: 200, stops: 1 })],
  [trip("ATH", { amount: 333, currency: "USD", ils: 1234.5 }, { minutes: 213, stops: 2, weather: wx(61, 3, 5) }), trip("LON", { amount: 271, currency: "USD", ils: 977.7 }, { minutes: 411, stops: 0, weather: wx(33, 5, 5, "forecast", 12) }), trip("ROM", { amount: 490, currency: "USD", ils: 1801 }, { minutes: 120 }), trip("BCN", { amount: 310, currency: "USD", ils: 1111 }, { stops: 1, weather: wx(95, 0, 0) }), trip("MAD", undefined, { minutes: 90 })],
  [trip("ATH", { amount: 300, currency: "USD", ils: 1100 }, { minutes: 200, weather: wx(60, 4, 10) }), trip("LON", { amount: 600, currency: "USD", ils: 2000 }, { minutes: 100, weather: wx(60) })],
];
const results: BestResult[] = [];
for (const list of lists) {
  const options = rankBest(list);
  add("rankBest", list, options);
  results.push({ options, errors: [], weatherCredit: "Weather: Open-Meteo" });
}
results[2] = { ...results[2]!, errors: ["TLV→XYZ: no flights", "ROM: timeout"] };
results.push({ options: [], errors: ["x"], weatherCredit: "" });
for (const r of results) add("bestText", r, bestText(r));

test("travel flight grid and best option: the golden fixture is what the TypeScript makes", () => {
  const want = cases.map((c) => `${JSON.stringify(c)}\n`).join("");
  if (process.env.KESHER_WRITE_GOLDEN || !existsSync(FIXTURE)) {
    mkdirSync(dirname(FIXTURE), { recursive: true });
    writeFileSync(FIXTURE, want);
  }
  assert.equal(readFileSync(FIXTURE, "utf8"), want);
});
