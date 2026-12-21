import assert from "node:assert/strict";
import { test } from "node:test";
import { lastDays, providerOf, totalsByProvider, type UsageDay } from "./usage-providers";

const day = (d: string, executor: string, o: Partial<UsageDay> = {}): UsageDay => ({ day: d, executor, runs: 1, requests: 10, tokens: 0, minutes: 2, finished: 1, failed: 0, inputTokens: 0, outputTokens: 0, warnings: 0, errors: 0, suggestions: 0, ...o });

test("providerOf groups executors", () => {
  assert.equal(providerOf("opencode"), "OpenCode Go");
  assert.equal(providerOf("opencode-free"), "OpenCode free");
  assert.equal(providerOf("antigravity"), "Antigravity");
  assert.equal(providerOf("mystery"), "mystery");
});

test("lastDays ends on today", () => {
  const d = lastDays("2026-12-21");
  assert.equal(d.length, 7);
  assert.equal(d[6], "2026-12-21");
  assert.equal(d[0], "2026-12-15");
});

test("totalsByProvider sums, charts and keeps the newest quota", () => {
  const r = totalsByProvider([day("2026-12-21", "opencode", { quotaLeftPct: 40, failed: 1 }), day("2026-12-20", "opencode", { quotaLeftPct: 55 }), day("2026-12-21", "gemini")], "2026-12-21");
  const go = r.find((x) => x.provider === "OpenCode Go")!;
  assert.equal(go.runs, 2);
  assert.equal(go.failed, 1);
  assert.equal(go.quotaLeftPct, 40);
  assert.deepEqual(go.days.slice(-2), [10, 10]);
  assert.equal(r.length, 2);
});
