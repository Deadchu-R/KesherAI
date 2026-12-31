import assert from "node:assert/strict";
import { test } from "node:test";
import { countRestartCut, MAX_RESTART_CUTS } from "./restart-cuts.js";

test("countRestartCut: the task stops at the limit, and a later Run counts from zero", () => {
  const t: { restartCuts?: number } = {};
  for (let i = 1; i < MAX_RESTART_CUTS; i++) assert.equal(countRestartCut(t), false);
  assert.equal(countRestartCut(t), true);
  assert.equal(t.restartCuts, undefined);
  assert.equal(countRestartCut(t), false);
});
