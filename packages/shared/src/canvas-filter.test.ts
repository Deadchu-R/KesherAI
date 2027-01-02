import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasRowOptions, CANVAS_FILTER_ALL, CANVAS_RECENT_DAYS, isCanvasFilterOff, matchesCanvasFilter, safeCanvasFilter, type CanvasFilter } from "./canvas-filter.js";
import { canvasCategoryOf, type CanvasProposal } from "./design-canvas.js";

const NOW = Date.parse("2027-01-02T12:00:00Z");
const DAY = 86_400_000;
const P = (id: string, screen: string, state: CanvasProposal["state"], receivedAt: string, more: Partial<CanvasProposal> = {}): CanvasProposal => ({ id, title: id, screen, state, receivedAt, render: "done", ...more });
const F = (more: Partial<CanvasFilter>): CanvasFilter => ({ ...CANVAS_FILTER_ALL, ...more });

test("safe filter: missing or wrong input falls back to no filter", () => {
  for (const raw of [undefined, null, 5, "recent", []]) assert.deepEqual(safeCanvasFilter(raw), CANVAS_FILTER_ALL);
  assert.deepEqual(safeCanvasFilter({ status: "weird", from: 3, to: "2027-1-1", category: 7 }), CANVAS_FILTER_ALL);
  assert.deepEqual(safeCanvasFilter({ from: "2027-13-45", to: "not a day" }), CANVAS_FILTER_ALL);
});

test("safe filter: good fields are kept; a long category is cut to 40 characters", () => {
  assert.deepEqual(safeCanvasFilter({ status: "notYet", from: "2026-12-01", to: "2027-01-02", category: "Settings" }), { status: "notYet", from: "2026-12-01", to: "2027-01-02", category: "Settings" });
  assert.deepEqual(safeCanvasFilter({ status: "recent" }).status, "recent");
  assert.equal(safeCanvasFilter({ category: "x".repeat(60) }).category.length, 40);
});

test("off: only the no-filter value hides nothing", () => {
  assert.equal(isCanvasFilterOff(CANVAS_FILTER_ALL), true);
  assert.equal(isCanvasFilterOff(F({ status: "recent" })), false);
  assert.equal(isCanvasFilterOff(F({ from: "2027-01-01" })), false);
  assert.equal(isCanvasFilterOff(F({ to: "2027-01-01" })), false);
  assert.equal(isCanvasFilterOff(F({ category: "Usage" })), false);
});

test("recent: approved or published within CANVAS_RECENT_DAYS only; waiting and ended are out", () => {
  const recent = F({ status: "recent" });
  const inside = new Date(NOW - (CANVAS_RECENT_DAYS - 1) * DAY).toISOString();
  const outside = new Date(NOW - (CANVAS_RECENT_DAYS + 1) * DAY).toISOString();
  assert.equal(matchesCanvasFilter(P("a", "Usage", "accepted", inside), recent, NOW), true);
  assert.equal(matchesCanvasFilter(P("b", "Usage", "published", inside), recent, NOW), true);
  assert.equal(matchesCanvasFilter(P("c", "Usage", "published", outside), recent, NOW), false);
  assert.equal(matchesCanvasFilter(P("d", "Usage", "new", inside), recent, NOW), false);
  assert.equal(matchesCanvasFilter(P("e", "Usage", "changes", inside), recent, NOW), false);
  assert.equal(matchesCanvasFilter(P("f", "Usage", "rejected", inside), recent, NOW), false);
  assert.equal(matchesCanvasFilter(P("g", "Usage", "superseded", inside), recent, NOW), false);
  assert.equal(matchesCanvasFilter(P("h", "Usage", "accepted", "not a date"), recent, NOW), false);
});

test("not yet: waiting and rejected designs only", () => {
  const notYet = F({ status: "notYet" });
  const at = "2026-12-20T09:00:00Z";
  assert.equal(matchesCanvasFilter(P("a", "Usage", "new", at), notYet, NOW), true);
  assert.equal(matchesCanvasFilter(P("b", "Usage", "changes", at), notYet, NOW), true);
  assert.equal(matchesCanvasFilter(P("c", "Usage", "rejected", at), notYet, NOW), true);
  assert.equal(matchesCanvasFilter(P("d", "Usage", "accepted", at), notYet, NOW), false);
  assert.equal(matchesCanvasFilter(P("e", "Usage", "published", at), notYet, NOW), false);
});

test("all: every design passes when nothing else is set", () => {
  const all = CANVAS_FILTER_ALL;
  assert.equal(matchesCanvasFilter(P("a", "Usage", "superseded", "not a date"), all, NOW), true);
  assert.equal(matchesCanvasFilter(P("b", "Usage", "new", "2020-01-01"), all, NOW), true);
});

test("date range: by calendar day, inclusive at both ends; undated designs are outside any range", () => {
  const range = F({ from: "2026-12-30", to: "2027-01-01" });
  assert.equal(matchesCanvasFilter(P("a", "Usage", "new", "2026-12-29T23:59:00Z"), range, NOW), false);
  assert.equal(matchesCanvasFilter(P("b", "Usage", "new", "2026-12-30T00:00:00Z"), range, NOW), true);
  assert.equal(matchesCanvasFilter(P("c", "Usage", "new", "2027-01-01T23:30:00Z"), range, NOW), true);
  assert.equal(matchesCanvasFilter(P("d", "Usage", "new", "2027-01-02T00:00:00Z"), range, NOW), false);
  assert.equal(matchesCanvasFilter(P("e", "Usage", "new", ""), range, NOW), false);
  assert.equal(matchesCanvasFilter(P("f", "Usage", "new", ""), F({ to: "2027-01-01" }), NOW), false);
  assert.equal(matchesCanvasFilter(P("g", "Usage", "new", "2026-01-01"), F({ from: "2026-12-30" }), NOW), false);
  assert.equal(matchesCanvasFilter(P("h", "Usage", "new", "2027-01-05"), F({ from: "2026-12-30" }), NOW), true);
});

test("category: only designs of the chosen category pass", () => {
  const usage = F({ category: "settings" });
  assert.equal(canvasCategoryOf(P("a", "Settings › Top", "new", "")), "settings");
  assert.equal(matchesCanvasFilter(P("a", "Settings › Top", "new", ""), usage, NOW), true);
  assert.equal(matchesCanvasFilter(P("b", "Chat › Parts", "new", ""), usage, NOW), false);
});

test("row options: no filter keeps every row; a filter keeps the matching designs; not yet shows rejected", () => {
  const off = canvasRowOptions(CANVAS_FILTER_ALL, NOW);
  assert.equal(off.keep, undefined);
  assert.equal(off.withRejected, undefined);
  assert.equal(off.categoryOf, canvasCategoryOf);

  const cat = canvasRowOptions(F({ category: "settings" }), NOW);
  assert.ok(cat.keep);
  assert.equal(cat.keep(P("a", "Settings", "new", "")), true);
  assert.equal(cat.keep(P("b", "Chat", "new", "")), false);

  const notYet = canvasRowOptions(F({ status: "notYet" }), NOW);
  assert.equal(notYet.withRejected, true);
  assert.equal(notYet.keep?.(P("c", "Usage", "rejected", "")), true);
  assert.equal(notYet.keep?.(P("d", "Usage", "accepted", "")), false);
});
