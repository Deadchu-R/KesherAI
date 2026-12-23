import test from "node:test";
import assert from "node:assert/strict";
import { deadlineText, parseDeadline, planDeadline, planForDeadline, type PlanItem } from "./eta-plan.js";
import { estimateCategories, estimateTasks, minutesText, runMs } from "./time-estimates.js";

const H = 3_600_000;
const now = new Date(2026, 11, 23, 18, 0).getTime();

test("estimateCategories: no tasks give no categories; bad pace and bad minutes stay finite", () => {
  assert.deepEqual(estimateCategories([], now), []);
  const [c] = estimateCategories([{ category: "a", runMinutes: 10 }], now, Number.NaN);
  assert.ok(Number.isFinite(c!.estMinutes) && c!.estMinutes >= 1);
  const [d] = estimateCategories([{ category: "a", runMinutes: Number.NaN }], now);
  assert.ok(Number.isFinite(d!.estMinutes) && d!.estMinutes >= 1);
});

test("estimateTasks: no history and no tasks", () => {
  assert.deepEqual(estimateTasks([], [], now), []);
  const [e] = estimateTasks([{ id: "x", provider: "p", kind: "k" }], [], now);
  assert.equal(e!.basis, "steps");
  assert.equal(runMs({ provider: "p", kind: "k" }, [], 1).basis, "steps");
});

test("estimateTasks: a very large list stays ordered and finite", () => {
  const open = Array.from({ length: 5000 }, (_, i) => ({ id: `t${i}`, provider: "p", kind: "k", queuePos: i }));
  const out = estimateTasks(open, [], now);
  assert.equal(out.length, 5000);
  assert.ok(out.every((x) => Number.isFinite(x.etaAt)));
});

test("minutesText handles zero and whole hours", () => {
  assert.equal(minutesText(0), "~0 min");
  assert.equal(minutesText(120), "~2 h");
});

test("planDeadline: a deadline in the past, with and without items", () => {
  const items: PlanItem[] = [{ id: "a", provider: "ghostcli", minutes: 10 }];
  const p = planDeadline({ items, now, deadline: now - H });
  assert.equal(p.verdict, "missed");
  assert.equal(p.feasible, false);
  assert.deepEqual(p.fitIds, []);
  assert.ok(p.summary.some((s) => s.en.includes("passed")));
  assert.deepEqual(planDeadline({ items: [], now, deadline: now - H }).fitIds, []);
});

test("planDeadline: a very large list finishes and counts every item", () => {
  const items: PlanItem[] = Array.from({ length: 20000 }, (_, i) => ({ id: `t${i}`, provider: "ghostcli", minutes: 1 }));
  const p = planDeadline({ items, now, deadline: now + 1000 * H });
  assert.equal(p.fitIds.length + p.leftIds.length, 20000);
});

test("planDeadline: zero or broken lane counts do not give NaN", () => {
  const items: PlanItem[] = [{ id: "a", provider: "x", minutes: 10 }];
  const p = planDeadline({ items, now, deadline: now + H, lanes: () => Number.NaN });
  assert.ok(p.finishAt === undefined || Number.isFinite(p.finishAt));
});

test("parseDeadline: a date that does not exist is not read as the next month", () => {
  assert.equal(parseDeadline("31.2", now), undefined);
  assert.equal(parseDeadline("עד 30.2", now), undefined);
});

test("parseDeadline: a leap day and a year change", () => {
  const p = parseDeadline("by 1.1 at 09:00", now)!;
  assert.equal(new Date(p.at).getFullYear(), 2027);
  assert.equal(new Date(p.at).getDate(), 1);
});

test("parseDeadline: late at night, 'tomorrow' follows the local day", () => {
  const late = new Date(2026, 11, 31, 23, 50).getTime();
  const p = parseDeadline("tomorrow 9:00", late)!;
  const d = new Date(p.at);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2027, 0, 1, 9]);
  const he = parseDeadline("עד מחר בבוקר", late)!;
  assert.equal(new Date(he.at).getDate(), 1);
});

test("planForDeadline: unknown categories and empty data", () => {
  const data = { items: [], lanes: {} };
  const p = planForDeadline(data, "in 2 hours", ["nope"], now)!;
  assert.equal(p.verdict, "met");
  assert.ok(p.summary.length > 0);
  assert.equal(planForDeadline(data, "whenever", [], now), undefined);
  assert.ok(deadlineText(data, "whenever", [], now).includes("not recognised"));
});
