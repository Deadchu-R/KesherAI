import { test } from "node:test";
import assert from "node:assert/strict";
import { byProvider, providerOf, weekBars, type UsageDayFull } from "./usage-providers";

const day = (o: Partial<UsageDayFull>): UsageDayFull => ({ day: "2026-12-20", executor: "opencode", runs: 1, requests: 4, tokens: 0, minutes: 2, warnings: 0, errors: 0, suggestions: 0, ...o });

test("providerOf: executors and models map to the providers", () => {
  assert.equal(providerOf("opencode", ["opencode-go/kimi"]), "opencode-go");
  assert.equal(providerOf("opencode", ["opencode/big-pickle"]), "opencode-free");
  assert.equal(providerOf("antigravity"), "antigravity");
  assert.equal(providerOf("local"), "local");
  assert.equal(providerOf("mystery"), "other");
});

test("byProvider: sums per provider, newest quota, busiest first", () => {
  const rows = byProvider([
    day({ day: "2026-12-19", executor: "gemini", requests: 1, finished: 1, quotaLeftPct: 90 }),
    day({ day: "2026-12-20", executor: "gemini", requests: 5, finished: 1, failed: 1, runs: 2, quotaLeftPct: 80 }),
    day({ executor: "local", requests: 2 }),
  ]);
  assert.deepEqual(rows.map((r) => r.provider), ["gemini", "local"]);
  assert.deepEqual([rows[0]!.requests, rows[0]!.finished, rows[0]!.failed, rows[0]!.quotaLeftPct, rows[0]!.days.length], [6, 2, 1, 80, 2]);
});

test("weekBars: seven days, zero where empty", () => {
  const now = Date.parse("2026-12-20T10:00:00Z");
  const bars = weekBars([{ day: "2026-12-20", runs: 1, finished: 1, failed: 0, minutes: 1, requests: 3, inputTokens: 0, outputTokens: 0 }], now);
  assert.equal(bars.length, 7);
  assert.deepEqual([bars[0]!.day, bars[6]!.requests, bars[0]!.requests], ["2026-12-14", 3, 0]);
});
