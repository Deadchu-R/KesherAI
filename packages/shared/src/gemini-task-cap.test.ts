import assert from "node:assert/strict";
import test from "node:test";
import { checkGeminiTaskCap, nextGeminiSlot, staggerGeminiSlots } from "./gemini-task-cap.js";

test("cap: 10 free, 50 pro, unknown counts as free", () => {
  assert.equal(checkGeminiTaskCap(9, "free").allowed, true);
  assert.equal(checkGeminiTaskCap(9, "free").warn, true);
  assert.equal(checkGeminiTaskCap(10, "free").allowed, false);
  assert.equal(checkGeminiTaskCap(10, "pro").allowed, true);
  assert.equal(checkGeminiTaskCap(50, "pro").allowed, false);
  assert.equal(checkGeminiTaskCap(10, "x").cap, 10);
  assert.equal(checkGeminiTaskCap(3, "free").warn, false);
});

test("stagger spreads slots across 300 minutes", () => {
  assert.deepEqual(staggerGeminiSlots(4), [0, 75, 150, 225]);
  assert.deepEqual(staggerGeminiSlots(0), []);
});

test("next slot takes the middle of the largest gap", () => {
  assert.equal(nextGeminiSlot([]), 0);
  assert.equal(nextGeminiSlot([0]), 150);
  assert.equal(nextGeminiSlot([0, 150]), 75);
});
