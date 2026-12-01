import { test } from "node:test";
import assert from "node:assert/strict";
import { keyboardInset } from "./keyboard-inset.js";

test("keyboardInset: the gap under the visible viewport", () => {
  assert.equal(keyboardInset(844, 844, 0), 0);
  assert.equal(keyboardInset(844, 500, 0), 344);
  // The page scrolled inside the layout viewport: the offset is not keyboard.
  assert.equal(keyboardInset(844, 500, 40), 304);
});

test("keyboardInset: never negative, never NaN", () => {
  assert.equal(keyboardInset(800, 820, 0), 0);
  assert.equal(keyboardInset(800, Number.NaN, 0), 0);
});
