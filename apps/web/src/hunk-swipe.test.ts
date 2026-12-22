import { test } from "node:test";
import assert from "node:assert/strict";
import { hunkSwipe } from "./hunk-swipe.js";

test("hunk swipes decide by physical direction and ignore short or scrolling gestures", () => {
  assert.equal(hunkSwipe(72, 12), "accepted");
  assert.equal(hunkSwipe(-90, -12), "rejected");
  assert.equal(hunkSwipe(71, 0), undefined);
  assert.equal(hunkSwipe(-90, 80), undefined);
  assert.equal(hunkSwipe(0, 150), undefined);
});
