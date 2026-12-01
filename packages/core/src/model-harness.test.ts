import assert from "node:assert/strict";
import { test } from "node:test";
import { HARNESS_CONTEXTS, HEBREW_ITEMS, JSON_CHECKS, extractJson, runHarness, type HarnessChat } from "./model-harness.js";

test("extractJson finds an object in fences or prose and rejects the rest", () => {
  assert.deepEqual(extractJson('Sure:\n```json\n{"tool":"x"}\n```'), { tool: "x" });
  assert.equal(extractJson("no json"), undefined);
  assert.equal(extractJson("{broken"), undefined);
});

test("runHarness: speed at three contexts, JSON and Hebrew scored from a fake model", async () => {
  let t = 0;
  const clock = () => (t += 100);
  const chat: HarnessChat = async (req, first) => {
    first();
    if (/^Seed/.test(req.prompt)) return { text: "two sentences here.", promptTokens: 1000, outputTokens: 20 };
    const j = JSON_CHECKS.find((c) => c.prompt === req.prompt);
    if (j) return { text: JSON.stringify(Object.fromEntries(j.keys.map((k) => [k, "v"]))) };
    const h = HEBREW_ITEMS.find((x) => x.prompt === req.prompt)!;
    return { text: h.axis === "instruction" ? "ירושלים" : h.axis === "rtl-code" ? "// מחבר שני מספרים" : h.axis === "summary" ? "התקציב אושר וההצבעה נדחתה" : "פקודה שמעבירה קומיטים" };
  };
  const r = await runHarness("fake", chat, clock);
  assert.deepEqual(r.speed.map((s) => s.contextTokens), [...HARNESS_CONTEXTS]);
  assert.ok(r.speed.every((s) => s.ppTps > 0 && s.totalMs >= s.firstVisibleMs));
  assert.deepEqual(r.json, { passed: JSON_CHECKS.length, total: JSON_CHECKS.length });
  assert.ok(r.hebrew.every((h) => h.ok));
});

test("an English fallback fails the Hebrew instruction check", async () => {
  const r = await runHarness("bad", async () => ({ text: "Jerusalem is the capital" }), () => 0);
  assert.equal(r.hebrew.find((h) => h.axis === "instruction")!.ok, false);
  assert.equal(r.json.passed, 0);
});
