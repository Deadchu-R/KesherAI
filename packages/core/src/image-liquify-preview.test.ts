import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { liquifyStrokes } from "../../../plugins/image-editor/ui/liquify.js";
// @ts-expect-error plain browser JS, no types
import { buildPreviewField, createPreviewField, liquifyPreview } from "../../../plugins/image-editor/ui/liquify-preview.js";

/** A w*h opaque picture from f(x, y) -> grey level. */
function grey(w: number, h: number, f: (x: number, y: number) => number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}
/** Mean absolute difference of the red channel. */
function meanDiff(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let sum = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) { sum += Math.abs(a[i]! - b[i]!); n++; }
  return sum / n;
}

const W = 64;
const smooth = () => grey(W, W, (x, y) => Math.round(2 * x + y)); // a gentle slope, 0 to 189

test("the coarse field is about a quarter of the picture", () => {
  const f = createPreviewField(W, W);
  assert.equal(f.gw, 17);
  assert.equal(f.gh, 17);
});

test("a zero-strength stroke changes nothing", () => {
  const src = smooth();
  for (const mode of ["bloat", "pucker", "twirl"]) {
    const out = liquifyPreview(src, W, W, [{ mode, x: 32, y: 32, radius: 20, strength: 0 }]);
    assert.deepEqual(out, src, mode);
  }
  const still = liquifyPreview(src, W, W, [{ mode: "push", x: 32, y: 32, toX: 32, toY: 32, radius: 20, strength: 1 }]);
  assert.deepEqual(still, src);
});

test("the preview matches the full pass within a tolerance", () => {
  const strokes = [
    { mode: "bloat", x: 32, y: 32, radius: 24, strength: 0.8 },
    { mode: "twirl", x: 30, y: 34, radius: 22, strength: 0.7 },
    { mode: "push", x: 20, y: 30, toX: 40, toY: 30, radius: 16, strength: 1 },
  ];
  const src = smooth();
  const full = new Uint8ClampedArray(src);
  liquifyStrokes(full, W, W, strokes);
  const preview = liquifyPreview(src, W, W, strokes);
  assert.ok(meanDiff(full, src) > 1, "the stroke does change the picture");
  assert.ok(meanDiff(preview, full) < 3, `mean difference ${meanDiff(preview, full)}`);
});

test("pixels outside the stroke stay as they were, and the source is not changed", () => {
  const src = smooth();
  const copy = new Uint8ClampedArray(src);
  const out = liquifyPreview(src, W, W, [{ mode: "bloat", x: 32, y: 32, radius: 10, strength: 1 }]);
  assert.deepEqual(src, copy);
  assert.equal(out[(2 * W + 2) * 4], src[(2 * W + 2) * 4]);
  assert.equal(out[(60 * W + 60) * 4], src[(60 * W + 60) * 4]);
});

test("an unknown mode is ignored and a field for another size does nothing", () => {
  const src = smooth();
  assert.deepEqual(liquifyPreview(src, W, W, [{ mode: "smear", x: 32, y: 32, radius: 10 }]), src);
  const other = buildPreviewField(32, 32, [{ mode: "bloat", x: 16, y: 16, radius: 10, strength: 1 }]);
  assert.equal(other.w, 32);
});
