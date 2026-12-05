import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameMemo, isBlankBitmap, isDarkBitmap } from "./frame-blank.js";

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

test("FrameMemo: the same picture of the same tab is 'same'; any pixel, size or tab change is not; clear forgets", () => {
  const m = new FrameMemo();
  const a = Buffer.from(bitmap(390, 800, 255));
  assert.deepEqual(m.check(1, 390, 800, a), { same: false, blank: true });
  assert.deepEqual(m.check(1, 390, 800, Buffer.from(a)), { same: true, blank: true });
  const b = Buffer.from(a);
  b[(400 * 390 + 200) * 4] = 0;
  assert.equal(m.check(1, 390, 800, b).same, false, "one changed pixel (a caret) is a change");
  assert.equal(m.check(2, 390, 800, Buffer.from(b)).same, false, "another tab");
  assert.equal(m.check(2, 390, 800, Buffer.from(b)).same, true);
  m.clear();
  assert.equal(m.check(2, 390, 800, Buffer.from(b)).same, false, "after clear the next one is encoded");
});

test("isDarkBitmap: only a flat near-black picture, never an empty one", () => {
  const flat = (w: number, h: number, v: number) => new Uint8Array(w * h * 4).fill(v);
  assert.equal(isDarkBitmap(flat(32, 18, 0), 32, 18), true);
  assert.equal(isDarkBitmap(flat(32, 18, 12), 32, 18), true);
  assert.equal(isDarkBitmap(flat(32, 18, 255), 32, 18), false, "flat white is blank, not dark");
  const lit = flat(32, 18, 0);
  lit.fill(200, (9 * 32 + 16) * 4, (9 * 32 + 17) * 4);
  assert.equal(isDarkBitmap(lit, 32, 18), false, "a lit spot on the sampled grid: not dark");
  assert.equal(isDarkBitmap(new Uint8Array(0), 0, 0), false);
});
