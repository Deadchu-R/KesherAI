import { test } from "node:test";
import assert from "node:assert/strict";
import type { FailureSummary, ProviderQuota } from "@kesher/shared";
import { barView, batchWords, failuresOf, inWords, otherFailures, parseUsage, presetHint, tokensToday, usageFromResult, usageLine } from "./provider-usage.js";
import { BUILT_IN, findSurface, itemFromResult, loadSurfaceReaders, resultExtra } from "./surfaces.js";

test("coding presets suggest only a healthy alternative and distinguish Claude Code from Opus", () => {
  const rows = [{ id: "codex", state: "low" }, { id: "claude", state: "ok" }] as const;
  assert.equal(presetHint("codex", rows)?.en, "Near usage limit. Try Claude Code.");
  assert.equal(presetHint("claude-code", rows), undefined);
  const out = { id: "claude", state: "out" } as const;
  assert.equal(presetHint("claude", [out]), undefined);
  assert.equal(presetHint("claude-code", [out, rows[0]])?.en, "Usage limit reached.");
  assert.match(presetHint("claude-code", [out, { id: "codex", state: "ok" }])!.he, /Codex/);
  assert.equal(presetHint("codex", []), undefined);
});

// The readers (what each tool step made) load on first use in the app; load them before the tests read results.
await loadSurfaceReaders();

const NOW = Date.UTC(2026, 11, 4, 10, 0);
const rows: ProviderQuota[] = [
  { id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: "low", bars: [{ label: "day", used: 27, limit: 30, resetAt: NOW + 3 * 3_600_000 + 5 * 60_000 }] },
  { id: "antigravity", kind: "antigravity", group: "tasks", name: "Antigravity", state: "out", bars: [{ label: "Gemini Pro", left: 0, resetAt: NOW + 2 * 86_400_000 + 3_600_000 }] },
  { id: "local", kind: "local", group: "tasks", name: "Local model", state: "ok", bars: [] },
];
const sides = (o: Partial<Record<"ours" | "provider" | "model" | "user" | "unknown", number>>) => ({ ours: 0, provider: 0, model: 0, user: 0, unknown: 0, ...o });
const failures: FailureSummary = {
  days: 7,
  total: 6,
  bySide: sides({ ours: 1, provider: 3, model: 1, user: 1 }),
  byCode: [],
  top: [],
  byExecutor: [
    { executor: "opencode", total: 4, bySide: sides({ provider: 3, ours: 1 }), topCode: "rate-limit" },
    { executor: "opus", total: 1, bySide: sides({ model: 1 }), topCode: "no-output" },
    { executor: "local", total: 1, bySide: sides({ user: 1 }), topCode: "stopped-by-user" },
  ],
};

test("provider usage: a bar says what is left of its window and when it fills again, in both languages", () => {
  const v = barView(rows[0]!.bars[0]!, NOW);
  assert.equal(v.pct, 10);
  assert.deepEqual(v.label, { he: "היום", en: "Today" });
  assert.equal(barView({ label: "Gemini Pro", left: 1 }, NOW).label.en, "Gemini Pro");
  assert.deepEqual(v.left, { he: "נשארו 3 מתוך 30", en: "3 of 30 left" });
  assert.deepEqual(v.reset, { he: "מתמלא בעוד 3 ש׳ 5 ד׳", en: "fills again in 3h 5m" });
  assert.deepEqual(barView({ label: "week", left: 0.456 }, NOW).left.en, "46% left");
  assert.equal(barView({ label: "x" }, NOW).left.en, "unknown");
  assert.equal(barView({ label: "x", used: 2, resetAt: NOW - 1 }, NOW).reset, undefined);
  assert.equal(inWords(NOW + 2 * 86_400_000 + 3_600_000, NOW).en, "in 2d 1h");
  assert.equal(inWords(NOW - 5, NOW).en, "now");
});

test("provider usage: failures by side per provider; the user's own stops are not counted; agents without a row listed", () => {
  const data = parseUsage({ items: rows, failures, at: NOW })!;
  assert.equal(data.items.length, 3);
  assert.equal(failuresOf(data.failures, "opencode")?.bySide.provider, 3);
  assert.equal(failuresOf(data.failures, "opencode")?.topCode, "rate-limit");
  assert.equal(failuresOf(data.failures, "local"), undefined);
  assert.equal(failuresOf(data.failures, "antigravity"), undefined);
  assert.deepEqual(otherFailures(data).map((e) => e.executor), ["opus"]);
  assert.deepEqual(usageLine(data.items), { he: "1 נגמרו · 1 כמעט נגמרו", en: "1 out · 1 low" });
  assert.equal(usageLine([rows[2]!]).en, "1 providers, all with room left");
});

test("provider usage: bad data is cleaned (the hub's strict reader) or refused", () => {
  assert.equal(parseUsage(null), undefined);
  assert.equal(parseUsage({ items: "x" }), undefined);
  const d = parseUsage({ items: [{ id: "bad id!", kind: "opencode", group: "tasks", name: "x", state: "ok", bars: [] }, rows[0]], failures: { days: 7 }, at: "x" })!;
  assert.deepEqual(d.items.map((q) => q.id), ["opencode"]);
  assert.equal(d.failures, undefined);
  assert.equal(d.at, 0);
});

test("provider usage surface: a provider_usage step makes the card; the phone views and asks", () => {
  const extra = { surface: { kind: "provider-usage", data: { items: rows, failures, at: NOW } } };
  assert.equal(usageFromResult("provider_usage", true, extra)?.kind, "provider-usage");
  assert.equal(usageFromResult("provider_usage", false, extra), undefined);
  assert.equal(usageFromResult("research_reader_status", true, extra), undefined);
  assert.equal(findSurface("provider-usage")?.phone, "view+ask");
  assert.equal(itemFromResult(BUILT_IN, "provider_usage", true, "", resultExtra({ surface: extra.surface }))?.surface, "provider-usage");
});

test("barView says when a bar runs out at the current pace, only if that is before it fills again", () => {
  const soon = barView({ label: "day", left: 0.3, outAt: NOW + 2 * 3_600_000, resetAt: NOW + 5 * 3_600_000 }, NOW);
  assert.equal(soon.burn?.en, "At this pace it runs out in 2h, before it fills again");
  assert.ok(soon.burn?.he.includes("לפני המילוי"));
  assert.equal(barView({ label: "day", left: 0.3, outAt: NOW + 6 * 3_600_000, resetAt: NOW + 5 * 3_600_000 }, NOW).burn, undefined);
  assert.equal(barView({ label: "day", left: 0.3, outAt: NOW - 1 }, NOW).burn, undefined);
  assert.equal(barView({ label: "day", left: 0.3, outAt: NOW + 3_600_000 }, NOW).burn?.en, "At this pace it runs out in 1h");
});

test("tokensToday: nothing when none was reported, a short form otherwise, both languages", () => {
  assert.equal(tokensToday(undefined), undefined);
  assert.equal(tokensToday(0), undefined);
  assert.deepEqual(tokensToday(950), { he: "950 טוקנים היום", en: "950 tokens today" });
  assert.equal(tokensToday(1500)?.en, "1.5K tokens today");
  assert.equal(tokensToday(42_000)?.en, "42K tokens today");
  assert.equal(tokensToday(3_400_000)?.he, "3.4M טוקנים היום");
});

test("weekWords: cache reads today and the 7-day total, both languages; nothing when absent", async () => {
  const { weekWords } = await import("./provider-usage.js");
  assert.equal(weekWords({}), undefined);
  const w = weekWords({ cacheReadToday: 1_500_000, week: { tokens: 2500, cacheRead: 12_000_000 } })!;
  assert.match(w.en, /1\.5M cache reads today · 7 days on this PC: 2\.5K tokens \+ 12\.0M cache/);
  assert.match(w.he, /1\.5M/);
});

test("provider usage: the Batch API row's cost line", () => {
  assert.equal(batchWords({}), undefined);
  assert.deepEqual(batchWords({ batchTokens: 12_000, batchSavedUsd: 0.456 }), { he: "Batch: 12K טוקנים · נחסכו כ-$0.46 מול מחיר רגיל (כ-50%)", en: "Batch: 12K tokens · saved about $0.46 vs the normal price (about 50%)" });
});
