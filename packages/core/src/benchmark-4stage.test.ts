/**
 * Tests for the 4-stage benchmark runner (benchmark-4stage.ts): speed at three contexts, JSON tool-calls, Hebrew and
 * VRAM spill detection. Pure logic with injected fakes; no model or engine needed.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runBenchmark4Stage, type BenchmarkResult } from "./benchmark-4stage.js";
import type { HarnessChat } from "./model-harness.js";

describe("runBenchmark4Stage", () => {
  test("speed at three contexts, JSON and Hebrew scored from a fake model", async () => {
   let calls = 0;
   const chat: HarnessChat = async (req, first) => {
   calls++;
   first();
   // Return enough text to simulate ~32 output tokens (4 chars each).
   return { text: "a".repeat(128), promptTokens: req.prompt.length > 100 ? 512 : req.prompt.length > 500 ? 8192 : 32768, outputTokens: 32 };
   };
   let t = 0;
   const clock = () => (t += 100);
   const r = await runBenchmark4Stage("fake", chat, clock);
   assert.equal(r.model, "fake");
   assert.equal(r.speed.length, 3);
   assert.deepEqual(r.speed.map((s) => s.contextTokens), [512, 8192, 32768]);
   // All speeds should be positive.
   for (const s of r.speed) {
   assert.ok(s.ppTps > 0, `ppTps at ${s.contextTokens} should be positive`);
   assert.ok(s.tgTps > 0, `tgTps at ${s.contextTokens} should be positive`);
   assert.ok(s.firstVisibleMs >= 0, `firstVisibleMs at ${s.contextTokens} should be non-negative`);
   assert.ok(s.totalMs >= 0, `totalMs at ${s.contextTokens} should be non-negative`);
   }
   assert.equal(r.json.total, 20);
   assert.ok(r.json.passed >= 0 && r.json.passed <= 20);
   assert.equal(r.hebrew.length, 4);
   assert.ok(calls > 20, "Should have made many calls");
   });

  test("runHarness adds a spill verdict only with a reader, and survives a failing reader", async () => {
    const chat: HarnessChat = async (_r, first) => {
      first();
      return { text: "x", promptTokens: 100, outputTokens: 10 };
    };
    // No reader: no spill (judgeSpill returns undefined for an empty array).
     const none = await runBenchmark4Stage("m", chat, () => 0);
     assert.equal(none.spill, undefined);
     // Good reader: spill present with actual reading.
     const hot = await runBenchmark4Stage("m", chat, () => 0, async () => 23.5);
     assert.ok(hot.spill !== undefined);
     assert.equal(hot.spill.ok, false);
     // Broken reader: no spill (readings array stays empty).
     const broken = await runBenchmark4Stage("m", chat, () => 0, async () => { throw new Error("no gpu"); });
     assert.equal(broken.spill, undefined);
  });

  test("peakVramGb is present when a reader is given", async () => {
    const chat: HarnessChat = async (_r, first) => {
      first();
      return { text: "x", promptTokens: 100, outputTokens: 10 };
    };
    const r = await runBenchmark4Stage("m", chat, () => 0, async () => 18.5);
    assert.ok(r.peakVramGb !== undefined);
    assert.equal(r.peakVramGb, 18.5);
  });

  test("throws when the engine does not answer at all", async () => {
    await assert.rejects(runBenchmark4Stage("m", async () => { throw new Error("engine gone"); }, () => 0), /engine gone/);
  });
});