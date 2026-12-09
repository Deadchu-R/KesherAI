import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { autoLuts, AUTO_KINDS, adjFilter, clipBase, clippedAbove, isClipped, adjRange, adjToneLut, adjToneLuts, applyLut, cleanChannels, cleanCurve, colorPixels, curveIsIdentity, curvePointsLut, levelsLut, makeAdj, rangePixels, rangeWeight, toneLut } from "../../../plugins/image-editor/ui/adjust.js";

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

test("cleanCurve keeps only sane points from an untrusted project file", () => {
  assert.deepEqual(cleanCurve([[255, 255], [0, 0], [64.4, 300]]), [[0, 0], [64, 255], [255, 255]]);
  assert.deepEqual(cleanCurve([[10, 1], [10, 9], [20, 20]]), [[10, 9], [20, 20]], "one point per input tone, the last wins");
  assert.equal(cleanCurve([[0, 0]]), null);
  assert.equal(cleanCurve("x"), null);
  assert.equal(cleanCurve([["a", 1], [2, NaN], null, [1, 2, 3]]), null);
  const many = Array.from({ length: 40 }, (_, i) => [i * 6, i * 6]);
  assert.equal(cleanCurve(many)?.length, 16);
  assert.ok(curveIsIdentity([[0, 0], [128, 128], [255, 255]]));
  assert.ok(!curveIsIdentity([[0, 0], [128, 160], [255, 255]]));
});

test("curvePointsLut passes through every point, stays smooth and never overshoots", () => {
  assert.deepEqual([...curvePointsLut([[0, 0], [255, 255]])], Array.from({ length: 256 }, (_, i) => i));
  assert.deepEqual([...curvePointsLut(null)], Array.from({ length: 256 }, (_, i) => i), "bad points = straight line");
  const pts = [[0, 0], [64, 40], [192, 220], [255, 255]];
  const lut = curvePointsLut(pts);
  for (const [x, y] of pts) assert.equal(lut[x], y);
  for (let i = 1; i < 256; i++) assert.ok(lut[i] >= lut[i - 1], `rising at ${i}`);
  // A flat shelf stays flat (no ringing around it), and the ends are flat outside the first and last point.
  const shelf = curvePointsLut([[30, 10], [100, 128], [160, 128], [230, 250]]);
  for (let i = 100; i <= 160; i++) assert.equal(shelf[i], 128);
  assert.equal(shelf[0], 10);
  assert.equal(shelf[255], 250);
  // An inverted curve works too.
  assert.equal(curvePointsLut([[0, 255], [255, 0]])[0], 255);
});

test("a curves layer uses its points, else the slider; makeAdj keeps only a real curve", () => {
  assert.deepEqual([...adjToneLut({ kind: "curves", amount: 150 })], [...toneLut("curves", 150)]);
  const pts = [[0, 0], [128, 180], [255, 255]];
  assert.equal(adjToneLut({ kind: "curves", amount: 150, points: pts })[128], 180);
  assert.deepEqual([...adjToneLut({ kind: "shadows", amount: 150, points: pts })], [...toneLut("shadows", 150)]);
  assert.deepEqual(makeAdj("curves", 100, "", pts)?.points, pts);
  assert.equal(makeAdj("curves", 100, "", [[0, 0], [255, 255]])?.points, undefined);
  assert.equal(makeAdj("contrast", 100, "", pts)?.points, undefined);
});

test("cleanChannels keeps only real red, green and blue curves from an untrusted file", () => {
  const up = [[0, 0], [128, 170], [255, 255]];
  assert.deepEqual(cleanChannels({ r: up, g: [[0, 0], [255, 255]], b: "x", rgb: up, __proto__: { g: up } }), { r: up });
  assert.equal(cleanChannels({ g: [[0, 0], [255, 255]] }), null);
  assert.equal(cleanChannels(null), null);
  assert.equal(cleanChannels("r"), null);
});

test("per-channel curves: each colour runs its own curve, then the RGB curve; applyLut takes three tables", () => {
  const up = [[0, 0], [128, 170], [255, 255]];
  // Only red drawn: green and blue untouched, and the RGB curve is the straight line (not the slider's S-curve).
  const [r, g, b] = adjToneLuts({ kind: "curves", amount: 150, channels: { r: up } });
  assert.equal(r[128], 170);
  assert.equal(g[128], 128);
  assert.equal(b[200], 200);
  // With an RGB curve too, red goes through red's curve and then the RGB one.
  const master = [[0, 0], [170, 100], [255, 255]];
  const both = adjToneLuts({ kind: "curves", amount: 100, points: master, channels: { r: up } });
  assert.equal(both[0][128], 100);
  assert.equal(both[1][170], 100);
  // No channels: one table three times, the same as before.
  const plain = adjToneLuts({ kind: "curves", amount: 150 });
  assert.deepEqual([...plain[0]], [...toneLut("curves", 150)]);
  assert.equal(plain[0], plain[2]);
  assert.deepEqual(adjToneLuts({ kind: "shadows", amount: 150, channels: { r: up } })[0], toneLut("shadows", 150));
  const px = new Uint8ClampedArray([128, 128, 128, 77]);
  applyLut(px, [r, g, b]);
  assert.deepEqual([...px], [170, 128, 128, 77]);
});

test("makeAdj keeps per-channel curves only on a curves layer", () => {
  const up = [[0, 0], [128, 170], [255, 255]];
  assert.deepEqual(makeAdj("curves", 100, "", null, { r: null, g: up, b: [[0, 0], [255, 255]] })?.channels, { g: up });
  assert.equal(makeAdj("curves", 100, "", null, { r: null })?.channels, undefined);
  assert.equal(makeAdj("contrast", 100, "", null, { g: up })?.channels, undefined);
});

test("clipBase: a clipped adjustment acts on the nearest layer below that is not clipped itself", () => {
  const L = (clip?: boolean, adj = true) => (adj ? { adj: { kind: "sepia", ...(clip ? { clip } : {}) } } : {});
  const stack = [L(false, false), L(false, false), L(true), L(true), L(false), L(true)];
  assert.equal(clipBase(stack, 2), 1);
  assert.equal(clipBase(stack, 3), 1, "two clipped adjustments in a row share one base");
  assert.equal(clipBase(stack, 5), 4, "a plain adjustment layer can be a base");
  assert.equal(clipBase(stack, 4), -1, "an adjustment that is not clipped has no base");
  assert.equal(clipBase(stack, 1), -1, "a pixel layer has no base");
  assert.equal(clipBase([L(true)], 0), -1, "nothing under it");
  assert.equal(clipBase([], 3), -1);
});

const fill = (n: number, px: (i: number) => number[]) => { const d = new Uint8ClampedArray(n * 4); for (let i = 0; i < n; i++) d.set(px(i), i * 4); return d; };
const avg = (d: Uint8ClampedArray, c: number) => { let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i + c]!; return s / (d.length / 4); };

test("auto tone stretches a flat grey picture to the full range with the colours' balance kept", () => {
  const d = fill(1000, (i) => { const v = 80 + (i % 100); return [v, v, v, 255]; }); // 80..179
  const luts = autoLuts(d, "autotone");
  assert.equal(luts.length, 3);
  assert.deepEqual([...luts[0]!], [...luts[1]!]);
  assert.ok(luts[0]![85]! < 15 && luts[0]![175]! > 240);
  applyLut(d, luts);
  assert.ok(Math.min(...d.filter((_, i) => i % 4 === 0)) < 15 && Math.max(...d.filter((_, i) => i % 4 === 0)) > 240);
});

test("auto colour removes a cast by stretching each colour; auto white balance brings the averages together", () => {
  const cast = fill(2000, (i) => { const v = (i % 200) + 20; return [Math.min(255, v + 40), v, Math.max(0, v - 20), 255]; });
  const out = fill(2000, (i) => { const v = (i % 200) + 20; return [Math.min(255, v + 40), v, Math.max(0, v - 20), 255]; });
  applyLut(out, autoLuts(out, "autocolor"));
  assert.ok(Math.abs(avg(out, 0) - avg(out, 2)) < Math.abs(avg(cast, 0) - avg(cast, 2)) / 3);
  const white = fill(2000, () => [200, 150, 100, 255]);
  applyLut(white, autoLuts(white, "autowhite"));
  assert.ok(Math.max(avg(white, 0), avg(white, 1), avg(white, 2)) - Math.min(avg(white, 0), avg(white, 1), avg(white, 2)) < 2);
});

test("auto fixes: strength 0 changes nothing, transparent or unknown input is left alone, a full-range picture stays", () => {
  const d = fill(500, (i) => [i % 256, (i * 3) % 256, (i * 7) % 256, 255]);
  for (const k of AUTO_KINDS) assert.deepEqual([...autoLuts(d, k, 0)[0]!], Array.from({ length: 256 }, (_, i) => i));
  const clear = fill(10, () => [10, 20, 30, 0]);
  assert.deepEqual([...autoLuts(clear, "autocolor")[1]!], Array.from({ length: 256 }, (_, i) => i));
  assert.deepEqual([...autoLuts(d, "nope")[2]!], Array.from({ length: 256 }, (_, i) => i));
  const full = fill(2560, (i) => [i % 256, i % 256, i % 256, 255]);
  const l = autoLuts(full, "autocolor")[0]!;
  assert.ok(Math.abs(l[128]! - 128) < 6);
  // a picture with a tiny range is not blown up into noise
  const flat = fill(100, () => [120, 121, 122, 255]);
  assert.deepEqual([...autoLuts(flat, "autocolor")[0]!], Array.from({ length: 256 }, (_, i) => i));
});

test("auto fixes are applied only: they cannot be adjustment layers", () => {
  for (const k of AUTO_KINDS) assert.equal(makeAdj(k, 100), null);
});

test("clipping masks work for picture layers too: base search, runs and who carries whom", () => {
  // bottom first: 0 plain, 1 plain (base), 2 clipped picture, 3 clipped adjustment, 4 plain, 5 clipped picture
  const stack = [{}, {}, { clip: true }, { adj: { clip: true } }, {}, { clip: true }];
  assert.equal(isClipped(stack[2]), true);
  assert.equal(isClipped(stack[3]), true);
  assert.equal(isClipped(stack[1]), false);
  assert.equal(isClipped(undefined), false);
  assert.equal(clipBase(stack, 2), 1);
  assert.equal(clipBase(stack, 3), 1, "a picture and an adjustment layer share one base");
  assert.equal(clipBase(stack, 5), 4);
  assert.equal(clipBase(stack, 1), -1, "an unclipped layer has no base");
  assert.equal(clipBase([{ clip: true }], 0), -1, "nothing under it");
  assert.deepEqual(clippedAbove(stack, 1), [2, 3]);
  assert.deepEqual(clippedAbove(stack, 4), [5]);
  assert.deepEqual(clippedAbove(stack, 0), []);
  assert.deepEqual(clippedAbove(stack, 2), [], "a clipped layer carries nobody");
});
