import { test } from "node:test";
import assert from "node:assert/strict";
import { executorsOf, numbersText, totalsByExecutor, usageQuery, type UsageDay } from "./usage-log-view";

test("usageQuery: only what is set; the range becomes since", () => {
  assert.equal(usageQuery({ level: "", executor: "", task: "", range: "all" }, 0, 50), "limit=50");
  const q = new URLSearchParams(usageQuery({ level: "suggestion", executor: "opencode", task: " t-12 ", range: "1h" }, 10_000_000, 300));
  assert.equal(q.get("level"), "suggestion");
  assert.equal(q.get("executor"), "opencode");
  assert.equal(q.get("task"), "t-12");
  assert.equal(q.get("since"), String(10_000_000 - 3_600_000));
  assert.equal(q.get("limit"), "300");
});

test("numbersText: requests, tokens and minutes in short form, in both languages", () => {
  assert.equal(numbersText({ requests: 3, tokens: 12_500, minutes: 4.2 }, false), "3 requests · 13k tokens · 4 min");
  assert.equal(numbersText({ tokens: 1500 }, true), "1.5k אסימונים");
  assert.equal(numbersText(undefined, false), "");
  assert.equal(numbersText({ files: 2 }, false), "");
});

test("totalsByExecutor sums the days per executor, busiest first; executorsOf lists them sorted", () => {
  const day = (d: string, executor: string, requests: number, errors = 0): UsageDay => ({ day: d, executor, runs: 1, requests, tokens: requests * 10, minutes: 1, warnings: 0, errors, suggestions: 0 });
  const rows = totalsByExecutor([day("1", "opencode", 5), day("2", "opencode", 7, 1), day("2", "gemini", 3)]);
  assert.deepEqual(rows.map((r) => [r.executor, r.requests, r.runs, r.errors, r.tokens]), [["opencode", 12, 2, 1, 120], ["gemini", 3, 1, 0, 30]]);
  assert.deepEqual(executorsOf([day("1", "opencode", 1)], [{ at: 1, level: "info", executor: "antigravity", event: "request" }]), ["antigravity", "opencode"]);
});
