import assert from "node:assert/strict";
import { test } from "node:test";
import { followStep, waitedWords } from "./who-waits-view";

test("who waits: how long, and the follow card's step for each status", () => {
  assert.equal(waitedWords(0, 1000, false), "");
  assert.equal(waitedWords(1, 6 * 60_000, false), "waiting 6 min");
  assert.equal(waitedWords(1, 3 * 3600_000, true), "מחכה 3 שע׳");
  assert.deepEqual(followStep("queued"), { step: 0, failed: false });
  assert.deepEqual(followStep("partial"), { step: 2, failed: false });
  assert.deepEqual(followStep("failed"), { step: 3, failed: true });
});
