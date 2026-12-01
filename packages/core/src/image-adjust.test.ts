import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { adjFilter, applyLut, levelsLut, makeAdj } from "../../../plugins/image-editor/ui/adjust.js";

test("adjFilter maps kinds and clamps the amount", () => {
  assert.equal(adjFilter({ kind: "brightness", amount: 120 }), "brightness(120%)");
  assert.equal(adjFilter({ kind: "hue-rotate", amount: 100 }), "hue-rotate(180deg)");
  assert.equal(adjFilter({ kind: "grayscale", amount: 200 }), "grayscale(100%)");
  assert.equal(adjFilter({ kind: "contrast", amount: 999 }), "contrast(200%)");
  assert.equal(adjFilter({ kind: "levels" }), null);
  assert.equal(adjFilter({ kind: "evil; x" }), null);
  assert.equal(adjFilter(null), null);
});

test("levels lookup table", () => {
  const id = levelsLut(0, 255, 1);
  assert.equal(id[0], 0);
  assert.equal(id[128], 128);
  assert.equal(id[255], 255);
  const cut = levelsLut(50, 200, 1);
  assert.equal(cut[40], 0);
  assert.equal(cut[210], 255);
  assert.ok(levelsLut(0, 255, 2)[64] > 64, "gamma above 1 brightens midtones");
  assert.ok(levelsLut(300, 10, 1)[255] === 255, "bad points do not break it");
});

test("applyLut leaves alpha and makeAdj refuses unknown kinds", () => {
  const px = new Uint8ClampedArray([10, 20, 30, 77]);
  applyLut(px, levelsLut(0, 255, 1).map((v: number) => 255 - v));
  assert.deepEqual([...px], [245, 235, 225, 77]);
  assert.equal(makeAdj("sharpen", 100), null);
  assert.deepEqual(makeAdj("levels", 0), { kind: "levels", black: 0, white: 255, gamma: 1 });
  assert.equal(makeAdj("contrast", 500)?.amount, 200);
});
