import { test } from "node:test";
import assert from "node:assert/strict";
import { benchStats, buildBenchReport, canonicalBenchJson } from "./bench-report.js";

test("benchStats: median, p95, empty list and non-finite values", () => {
  const s = benchStats([5, 1, 3, 2, 4, NaN]);
  assert.deepEqual(s, { count: 5, min: 1, median: 3, p95: 5, max: 5 });
  assert.equal(benchStats([]).count, 0);
});

test("buildBenchReport: sums RAM and canonical json is key-order independent", () => {
  const env = { platform: "win32", arch: "x64", nodeVersion: "v22", commit: "abc", createdAt: "2026-12-20T00:00:00Z" };
  const r = buildBenchReport({ ram: [{ name: "core", pid: 1, rssBytes: 10 }, { name: "web", pid: 2, rssBytes: 5 }], coldStartMs: [100], ragSearchMs: [3, 4], bundleBytes: 99 }, env);
  assert.equal(r.ramTotalBytes, 15);
  const reversed = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(r).reverse())));
  assert.equal(canonicalBenchJson(reversed), canonicalBenchJson(r));
});
