import assert from "node:assert/strict";
import { test } from "node:test";
import { isBlankBitmap } from "./frame-blank.js";

const bitmap = (w: number, h: number, fill: number) => new Uint8Array(w * h * 4).fill(fill);

test("isBlankBitmap: a flat white or black picture is blank", () => {
  assert.equal(isBlankBitmap(bitmap(390, 800, 255), 390, 800), true);
  assert.equal(isBlankBitmap(bitmap(390, 800, 0), 390, 800), true);
});

test("isBlankBitmap: a picture with content is not blank", () => {
  const b = bitmap(390, 800, 255);
  // A dark block in the middle, as text or a sign-in button would draw.
  for (let y = 380; y < 420; y++) for (let x = 100; x < 300; x++) b.fill(20, (y * 390 + x) * 4, (y * 390 + x) * 4 + 3);
  assert.equal(isBlankBitmap(b, 390, 800), false);
});

test("isBlankBitmap: an empty or short bitmap counts as blank", () => {
  assert.equal(isBlankBitmap(new Uint8Array(0), 0, 0), true);
  assert.equal(isBlankBitmap(new Uint8Array(10), 100, 100), true);
});
