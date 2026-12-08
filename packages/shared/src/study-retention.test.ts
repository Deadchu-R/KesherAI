import assert from "node:assert/strict";
import { test } from "node:test";
import { retentionStats, reviewDays, reviewTotals, suggestRetention, clampRetention, courseRetention, RETENTION_MAX, RETENTION_MIN } from "./study-retention.js";
import type { StudyReview } from "./study.js";

/** `n` reviews a day or more apart, of which `good` were remembered. */
const make = (n: number, good: number, elapsedDays = 3): StudyReview[] =>
  Array.from({ length: n }, (_, i) => ({ cardId: `c${i}`, t: i, rating: i < good ? 3 : 1, format: "text" as const, elapsedDays }));

test("stats skip same-day repeats and bad ratings", () => {
  const r = [...make(10, 8), ...make(5, 0, 0), { cardId: "x", t: 1, rating: 9, format: "text" as const, elapsedDays: 4 }];
  assert.deepEqual(retentionStats(r), { n: 10, recalled: 8, observed: 0.8 });
  assert.deepEqual(retentionStats([]), { n: 0, recalled: 0, observed: 0 });
});

test("too few reviews: wait, nothing changes", () => {
  const s = suggestRetention(make(30, 10));
  assert.equal(s.change, "wait");
  assert.equal(s.suggested, 0.9);
});

test("remembering less than the target raises it, by at most 0.05", () => {
  const s = suggestRetention(make(200, 120)); // 60% vs 90%
  assert.equal(s.change, "raise");
  assert.equal(s.suggested, 0.95);
  assert.equal(suggestRetention(make(200, 164)).suggested, 0.94); // 82%: half the gap
});

test("remembering more than the target lowers it, never below the floor", () => {
  const s = suggestRetention(make(300, 297), 0.82); // 99%
  assert.equal(s.change, "lower");
  assert.ok(s.suggested >= RETENTION_MIN && s.suggested < 0.82);
});

test("close to the target, or noise: keep", () => {
  assert.equal(suggestRetention(make(100, 89)).change, "keep");
  assert.equal(suggestRetention(make(60, 50)).change, "keep"); // 83% on 60 reviews is within the noise
});

test("never goes past the ceiling", () => {
  const s = suggestRetention(make(300, 100), RETENTION_MAX);
  assert.equal(s.change, "keep");
  assert.equal(s.suggested, RETENTION_MAX);
});

test("clampRetention keeps the target inside 0.80 to 0.95 and falls back to the default", () => {
  assert.equal(clampRetention(0.5), 0.8);
  assert.equal(clampRetention(0.99), 0.95);
  assert.equal(clampRetention(0.923), 0.92);
  assert.equal(clampRetention("0.9"), 0.9);
  assert.equal(clampRetention(Number.NaN), 0.9);
  assert.equal(courseRetention(undefined), 0.9);
  assert.equal(courseRetention({ retention: 0.85 }), 0.85);
  assert.equal(courseRetention({ retention: 2 }), 0.95);
});

test("reviewDays: one row per day, oldest first, ending today, zeros included", () => {
  const now = new Date(2026, 11, 9, 15, 0, 0).getTime();
  const at = (daysAgo: number, rating = 3) => ({ cardId: "c", t: new Date(2026, 11, 9 - daysAgo, 9, 0, 0).getTime(), rating, format: "text" as const, elapsedDays: 2 });
  const rows = reviewDays([at(0), at(0, 1), at(2), at(20), { ...at(0), t: Number.NaN }], 5, now);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.day), ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
  assert.deepEqual(rows.map((r) => r.n), [0, 0, 1, 0, 2]);
  assert.deepEqual(rows.map((r) => r.recalled), [0, 0, 1, 0, 1]);
  assert.equal(reviewDays([], 500, now).length, 90, "capped");
  assert.equal(reviewDays([], 0, now).length, 14, "a bad count falls back to the default");
});

test("reviewDays steps by calendar day across a clock change", () => {
  // Late March: Israel and most of Europe change clocks; every day must appear exactly once.
  const rows = reviewDays([], 10, new Date(2026, 2, 30, 0, 30, 0).getTime());
  assert.equal(new Set(rows.map((r) => r.day)).size, 10);
});

test("reviewTotals: today, the last 7 days, the share remembered, and all", () => {
  const now = new Date(2026, 11, 9, 15, 0, 0).getTime();
  const at = (daysAgo: number, rating: number) => ({ cardId: "c", t: new Date(2026, 11, 9 - daysAgo, 9, 0, 0).getTime(), rating, format: "text" as const, elapsedDays: 1 });
  const t = reviewTotals([at(0, 3), at(1, 1), at(3, 4), at(9, 3)], now);
  assert.deepEqual(t, { today: 1, week: 3, weekRecall: 2 / 3, all: 4 });
  assert.deepEqual(reviewTotals([], now), { today: 0, week: 0, weekRecall: 0, all: 0 });
});
