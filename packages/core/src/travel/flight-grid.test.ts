import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, buildGrid, gridAxes, gridKey, monthsOf, type GridEntry } from "./flight-grid.js";

const TODAY = "2026-11-29";

test("around the chosen dates: ± the spread on both axes, clamped, with the past and impossible returns left out", () => {
  const a = gridAxes({ depart: "2027-03-10", back: "2027-03-17", spread: 3, today: TODAY });
  assert.equal(a.mode, "around");
  assert.deepEqual([a.departDates[0], a.departDates.at(-1), a.departDates.length], ["2027-03-07", "2027-03-13", 7]);
  assert.deepEqual([a.returnDates[0], a.returnDates.at(-1), a.returnDates.length], ["2027-03-14", "2027-03-20", 7]);
  assert.equal(gridAxes({ depart: "2027-03-10", back: "2027-03-17", spread: 99, today: TODAY }).departDates.length, 15);
  assert.equal(gridAxes({ depart: "2027-03-10", back: "2027-03-17", spread: 0, today: TODAY }).departDates.length, 7);
  // Near today: the days before it go; a return on or before the first departure day goes too.
  const near = gridAxes({ depart: "2026-11-30", back: "2026-12-01", spread: 3, today: TODAY });
  assert.equal(near.departDates[0], "2026-11-29");
  assert.deepEqual(near.returnDates, ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
});

test("a whole month: every day of the departure month against the return month (31 at most)", () => {
  const a = gridAxes({ month: "2027-03", returnMonth: "2027-04", today: TODAY });
  assert.equal(a.mode, "month");
  assert.equal(a.departDates.length, 31);
  assert.equal(a.returnDates.length, 30);
  assert.deepEqual(monthsOf([...a.departDates, ...a.returnDates]), ["2027-03", "2027-04"]);
  assert.equal(gridAxes({ month: "2028-02", returnMonth: "2028-02", today: TODAY }).departDates.length, 29);
});

const E = (depart: string, back: string, price: number, source: GridEntry["source"] = "travelpayouts", extra: Partial<GridEntry> = {}): GridEntry => ({ depart, back, price, source, ...extra });

test("the grid keeps the cheapest entry per pair, from any source, and ignores what does not fit", () => {
  const axes = gridAxes({ depart: "2027-03-10", back: "2027-03-17", spread: 1, today: TODAY });
  const g = buildGrid(axes, [
    E("2027-03-10", "2027-03-17", 340, "travelpayouts", { transfers: 0, airline: "LY" }),
    E("2027-03-10", "2027-03-17", 310, "kayak"),
    E("2027-03-10", "2027-03-17", 320, "google"),
    E("2027-03-09", "2027-03-18", 280, "travelpayouts"),
    E("2027-03-10", "2027-03-30", 100),
    E("2027-03-12", "2027-03-16", 100),
    E("2027-03-10", "2027-03-09", 100),
    E("2027-03-11", "2027-03-17", 0),
    E("bad", "2027-03-17", 100),
  ], { depart: "2027-03-10", back: "2027-03-17" });
  assert.deepEqual(Object.keys(g.cells).sort(), [gridKey("2027-03-09", "2027-03-18"), gridKey("2027-03-10", "2027-03-17")]);
  assert.equal(g.cells[gridKey("2027-03-10", "2027-03-17")]!.price, 310);
  assert.equal(g.cells[gridKey("2027-03-10", "2027-03-17")]!.source, "kayak");
  assert.deepEqual(g.sources.sort(), ["kayak", "travelpayouts"]);
  assert.deepEqual(g.chosen, { depart: "2027-03-10", back: "2027-03-17" });
  // The axes are all there, priced or not: an unpriced pair is just absent (the page shows "—").
  assert.equal(g.departDates.length, 3);
  assert.equal(gridKey("2027-03-11", "2027-03-18") in g.cells, false);
});

test("a grid from the browser sources alone has the one asked pair, the rest empty", () => {
  const axes = gridAxes({ depart: "2027-03-10", back: "2027-03-17", spread: 3, today: TODAY });
  const g = buildGrid(axes, [E("2027-03-10", "2027-03-17", 289, "google")], { depart: "2027-03-10", back: "2027-03-17" });
  assert.equal(Object.keys(g.cells).length, 1);
  assert.deepEqual(g.sources, ["google"]);
});

test("addDays crosses months and years", () => {
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
});
