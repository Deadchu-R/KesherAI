import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { adjFilter, adjRange, applyLut, colorPixels, levelsLut, makeAdj, rangePixels, rangeWeight, toneLut } from "../../../plugins/image-editor/ui/adjust.js";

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

test("tone tables: 100 is no change, each kind moves the right tones, all stay rising", () => {
  for (const kind of ["curves", "shadows", "highlights"]) {
    assert.deepEqual([...toneLut(kind, 100)], Array.from({ length: 256 }, (_, i) => i), `${kind} at 100`);
    for (const amount of [0, 60, 150, 200, 999]) {
      const lut = toneLut(kind, amount);
      for (let i = 1; i < 256; i++) assert.ok(lut[i] >= lut[i - 1], `${kind} ${amount} rises at ${i}`);
      assert.equal(lut[0], 0);
      assert.equal(lut[255], 255);
    }
    assert.deepEqual(makeAdj(kind, 130), { kind, amount: 130 });
  }
  assert.ok(toneLut("curves", 150)[64] < 64 && toneLut("curves", 150)[192] > 192, "S-curve darkens darks, brightens lights");
  assert.ok(toneLut("shadows", 150)[64] > 64 && toneLut("shadows", 150)[230] - 230 < 4, "shadows lift darks only");
  assert.ok(toneLut("highlights", 150)[200] < 200 && Math.abs(toneLut("highlights", 150)[30] - 30) < 4, "highlights pull lights down only");
});

test("colour pixels: 100 is no change, vibrance spares strong colours, warmth tilts red/blue, alpha and unknown kinds are left", () => {
  const px = () => new Uint8ClampedArray([200, 100, 50, 9, 120, 125, 130, 9]);
  for (const kind of ["vibrance", "warmth"]) assert.deepEqual([...colorPixels(px(), kind, 100)], [...px()], `${kind} at 100`);
  const v = colorPixels(px(), "vibrance", 200);
  assert.ok((v[6] - v[4]) / 10 > 1.8, "the dull pixel is pushed apart a lot");
  assert.ok((v[0] - v[2]) / 150 < 1.3, "the strong colour gains little");
  const w = colorPixels(px(), "warmth", 200);
  assert.ok(w[0] === 240 && w[2] === 10 && w[1] === 100, "warmer: more red, less blue, green stays");
  assert.deepEqual([...colorPixels(px(), "warmth", 0).slice(0, 3)], [160, 100, 90]);
  assert.equal(w[3], 9);
  assert.deepEqual([...colorPixels(px(), "evil", 200)], [...px()]);
  assert.equal(makeAdj("vibrance", 150)?.amount, 150);
});

test("rangeWeight picks one colour range, fades at its edges and leaves greys out", () => {
  assert.equal(rangeWeight(220, 30, 30, "reds"), 1);
  assert.equal(rangeWeight(220, 30, 30, "blues"), 0);
  assert.equal(rangeWeight(128, 128, 128, "reds"), 0);
  const edge = rangeWeight(220, 140, 30, "reds"); // orange, about 35° from red
  assert.ok(edge > 0 && edge < 1, `orange is partly red: ${edge}`);
  assert.ok(rangeWeight(140, 130, 128, "reds") < 0.5, "a dull reddish grey is barely picked");
  assert.equal(rangeWeight(220, 30, 30, "purple"), 0);
});

test("rangePixels changes only the chosen colour range", () => {
  // A red, a blue and a grey pixel.
  const px = () => new Uint8ClampedArray([220, 30, 30, 255, 30, 30, 220, 200, 128, 128, 128, 77]);
  const flat = [...rangePixels(px(), "saturate", "reds", 0)];
  assert.ok(flat[0] - flat[1] < 5, "the red lost its colour");
  assert.deepEqual(flat.slice(4), [30, 30, 220, 200, 128, 128, 128, 77], "blue, grey and alpha unchanged");
  assert.deepEqual([...rangePixels(px(), "brightness", "reds", 100)], [...px()], "100 = no change");
  const dark = rangePixels(px(), "brightness", "blues", 50);
  assert.equal(dark[6], 110);
  assert.deepEqual([...dark.slice(0, 3)], [220, 30, 30]);
  const turned = rangePixels(px(), "hue-rotate", "reds", 200 / 3); // 120°: red toward green
  assert.ok(turned[1] > turned[0], `red turned green: ${[...turned.slice(0, 3)]}`);
  assert.deepEqual([...rangePixels(px(), "contrast", "reds", 10)], [...px()], "only hue, saturation and brightness take a range");
});

test("a range keeps an adjustment layer off the CSS filter and survives makeAdj", () => {
  assert.deepEqual(makeAdj("saturate", 40, "greens"), { kind: "saturate", amount: 40, range: "greens" });
  assert.deepEqual(makeAdj("saturate", 40, ""), { kind: "saturate", amount: 40 });
  assert.deepEqual(makeAdj("contrast", 40, "greens"), { kind: "contrast", amount: 40 });
  assert.deepEqual(makeAdj("saturate", 40, "<img>"), { kind: "saturate", amount: 40 });
  assert.equal(adjFilter({ kind: "saturate", amount: 40, range: "greens" }), null);
  assert.equal(adjFilter({ kind: "saturate", amount: 40 }), "saturate(40%)");
  assert.equal(adjRange({ kind: "hue-rotate", amount: 10, range: "cyans" }), "cyans");
  assert.equal(adjRange(null), null);
});
