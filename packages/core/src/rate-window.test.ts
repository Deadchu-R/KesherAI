import { test } from "node:test";
import assert from "node:assert/strict";
import { rateWindow } from "./rate-window.js";

test("rateWindow: allows max calls per window, refuses the next, and frees the slots as the window slides", () => {
  const w = rateWindow(3, 60_000);
  assert.deepEqual([0, 1000, 2000].map((t) => w.take(t)), [true, true, true]);
  assert.equal(w.take(3000), false);
  assert.equal(w.take(59_999), false, "a refused call is not counted");
  assert.equal(w.take(60_000), true, "the first call left the window");
  assert.equal(w.take(60_500), false);
  assert.equal(w.take(61_000), true);
});
