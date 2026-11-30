import test from "node:test";
import assert from "node:assert/strict";
import { dailyTotals, entryText, filterEntries, topReasons, type UsageLogEntry } from "./usage-log-view";

/** An entry with defaults for the parts these tests do not care about. */
const e = (over: Partial<UsageLogEntry>): UsageLogEntry => ({ at: 0, level: "info", executor: "local", event: "run-end", ...over });

test("entryText holds the searchable parts, lowercased", () => {
  assert.equal(entryText(e({ why: "Quota Exceeded", model: "Gemini-Pro", task: "c-1", executor: "gemini" })), "quota exceeded run-end gemini gemini-pro c-1");
});

test("filterEntries keeps every line when no filter is set", () => {
  const xs = [e({ at: 1 }), e({ at: 2 })];
  assert.deepEqual(filterEntries(xs, {}), [e({ at: 2 }), e({ at: 1 })], "and sorts newest first");
});

test("filterEntries filters by level, executor and task id", () => {
  const xs = [e({ at: 1, level: "error", executor: "claude" }), e({ at: 2, level: "warning", executor: "local" }), e({ at: 3 })];
  assert.deepEqual(filterEntries(xs, { level: "error" }).map((x) => x.at), [1]);
  assert.deepEqual(filterEntries(xs, { executor: "local" }).map((x) => x.at), [3, 2], "newest first");
  assert.deepEqual(filterEntries(xs, { level: "all", executor: "all" }).map((x) => x.at), [3, 2, 1], "'all' keeps everything");
});

test("filterEntries matches free text in why, model and task", () => {
  const xs = [e({ at: 1, why: "Network timeout", executor: "opencode-go" }), e({ at: 2, model: "Gemini-Flash" })];
  assert.deepEqual(filterEntries(xs, { text: "TIMEOUT" }).map((x) => x.at), [1], "case-insensitive");
  assert.deepEqual(filterEntries(xs, { text: "flash" }).map((x) => x.at), [2]);
  assert.deepEqual(filterEntries(xs, { text: "nothing" }), []);
});

test("filterEntries matches an exact task id", () => {
  const xs = [e({ at: 1, task: "c-20261127-51" }), e({ at: 2, task: "c-20261127-52" })];
  assert.deepEqual(filterEntries(xs, { task: "c-20261127-51" }).map((x) => x.at), [1]);
});

const day = (iso: string, plusHours = 0): number => Date.parse(iso) + plusHours * 3_600_000;

test("dailyTotals sums calls, requests, tokens, warnings, errors and failures per day", () => {
  const xs = [
    e({ at: day("2026-11-29"), event: "run-end", numbers: { requests: 4, tokens: 100 } }),
    e({ at: day("2026-11-29", 1), level: "warning", event: "anomaly" }),
    e({ at: day("2026-11-29", 2), level: "error", event: "run-end", numbers: { requests: 1, tokens: 10 } }),
    e({ at: day("2026-11-28"), event: "run-end", numbers: { requests: 2, tokens: 50 } }),
  ];
  assert.deepEqual(dailyTotals(xs), [
    { day: "2026-11-29", calls: 3, requests: 5, tokens: 110, warnings: 1, errors: 1, failures: 1 },
    { day: "2026-11-28", calls: 1, requests: 2, tokens: 50, warnings: 0, errors: 0, failures: 0 },
  ]);
});

test("dailyTotals of nothing is empty, and totals count an entry whose numbers are missing", () => {
  assert.deepEqual(dailyTotals([]), []);
  assert.deepEqual(dailyTotals([e({ at: day("2026-11-29"), event: "run-end" })]), [
    { day: "2026-11-29", calls: 1, requests: 0, tokens: 0, warnings: 0, errors: 0, failures: 0 },
  ]);
});

test("topReasons counts only errors and warnings, by their why, newest day's wording on a tie", () => {
  const xs = [
    e({ at: 1, level: "error", why: "Quota exceeded" }),
    e({ at: 2, level: "warning", why: "quota exceeded" }),
    e({ at: 3, level: "error", why: "Network timeout" }),
    e({ at: 4, level: "error", why: "Network timeout" }),
    e({ at: 5, level: "error", why: "Network timeout" }),
    e({ at: 6, level: "error", why: "Rate limited" }),
    e({ at: 7, level: "error", why: "Rate limited" }),
    e({ at: 8, level: "info", why: "I am not a failure" }),
    e({ at: 9, level: "warning", why: "   " }),
  ];
  assert.deepEqual(topReasons(xs), [
    { reason: "Network timeout", count: 3 },
    { reason: "Rate limited", count: 2 },
    { reason: "Quota exceeded", count: 2 },
  ]);
});

test("topReasons never returns more than asked, and no reasons without a why", () => {
  assert.deepEqual(topReasons([]), []);
  assert.deepEqual(topReasons([e({ at: 1, level: "error" })]), []);
  const xs = [e({ at: 1, level: "error", why: "a" }), e({ at: 2, level: "error", why: "b" }), e({ at: 3, level: "error", why: "c" }), e({ at: 4, level: "error", why: "d" })];
  assert.equal(topReasons(xs, 2).length, 2);
});
