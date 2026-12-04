import assert from "node:assert/strict";
import { test } from "node:test";
import { HARNESS_CONTEXTS, HEBREW_ITEMS, JSON_CHECKS, extractJson, judgeSpill, SPILL_LIMIT_GB, runHarness, type HarnessChat } from "./model-harness.js";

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

test("the JSON suite has 20 distinct checks", () => {
  assert.equal(JSON_CHECKS.length, 20);
  assert.equal(new Set(JSON_CHECKS.map((c) => c.prompt)).size, 20);
});

test("judgeSpill fails above the limit, ignores bad readings and passes with none", () => {
  assert.deepEqual(judgeSpill([20.1, 21.5]), { peakGb: 21.5, limitGb: SPILL_LIMIT_GB, ok: true });
  assert.equal(judgeSpill([20, 23.4, Number.NaN]).ok, false);
  assert.equal(judgeSpill([]).ok, true);
});

test("runHarness adds a spill verdict only with a reader, and survives a failing reader", async () => {
  const chat: HarnessChat = async (_r, first) => { first(); return { text: "x" }; };
  assert.equal((await runHarness("m", chat, () => 0)).spill, undefined);
  const hot = await runHarness("m", chat, () => 0, async () => 23.5);
  assert.equal(hot.spill?.ok, false);
  const broken = await runHarness("m", chat, () => 0, async () => { throw new Error("no gpu"); });
  assert.equal(broken.spill?.ok, true);
});

test("a context the engine cannot take loses its row only; an engine that answers nothing throws", async () => {
  const chat: HarnessChat = async (req, first) => {
    if (req.prompt.length > 100_000) throw new Error("context too small");
    first();
    return { text: "{}" };
  };
  const r = await runHarness("m", chat, () => 0);
  assert.deepEqual(r.speed.map((s) => s.contextTokens), [512, 8192]);
  await assert.rejects(runHarness("m", async () => { throw new Error("engine gone"); }, () => 0), /engine gone/);
});
