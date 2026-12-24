import assert from "node:assert/strict";
import { test } from "node:test";
import { SECOND_TICK_MS, shouldSecondTick } from "./second-tick.js";

test("a second clock ticks only while active and visible", () => {
  assert.equal(SECOND_TICK_MS, 1000);
  assert.equal(shouldSecondTick(true, false), true);
  assert.equal(shouldSecondTick(true, true), false);
  assert.equal(shouldSecondTick(false, false), false);
  assert.equal(shouldSecondTick(false, true), false);
});
