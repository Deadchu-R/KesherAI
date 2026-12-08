import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { bilateralDenoise, coverScale, detectSkew, medianDenoise, rotateStraight } from "../../../plugins/image-editor/ui/restore.js";

/** A grey RGBA picture from a function of (x, y). */
function grey(w: number, h: number, f: (x: number, y: number) => number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}
const at = (d: Uint8ClampedArray, w: number, x: number, y: number) => d[(y * w + x) * 4]!;

test("median removes a lone speck and keeps a hard edge", () => {
  const w = 12, h = 8;
  const img = grey(w, h, (x, y) => (x < 6 ? 20 : 220) + (x === 2 && y === 3 ? 200 : 0) * (x < 6 ? 1 : 0));
  const out = medianDenoise(img, w, h, 100) as Uint8ClampedArray;
  assert.equal(at(out, w, 2, 3), 20, "speck gone");
  assert.equal(at(out, w, 5, 4), 20);
  assert.equal(at(out, w, 6, 4), 220, "edge stays hard");
  assert.equal(out[3], 255, "alpha kept");
});

test("median with a low amount mixes back towards the original", () => {
  const w = 5, h = 5;
  const img = grey(w, h, (x, y) => (x === 2 && y === 2 ? 200 : 0));
  assert.equal(at(medianDenoise(img, w, h, 50), w, 2, 2), 100);
  assert.equal(at(medianDenoise(img, w, h, 0), w, 2, 2), 200);
});

test("bilateral smooths noise on a flat area but not across a strong edge", () => {
  const w = 16, h = 10;
  let seed = 7;
  const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 9) - 4; // -4..4
  const img = grey(w, h, (x) => (x < 8 ? 60 : 200) + noise());
  const out = bilateralDenoise(img, w, h, 100) as Uint8ClampedArray;
  const spread = (d: Uint8ClampedArray, x0: number, x1: number) => { let lo = 255, hi = 0; for (let y = 2; y < 8; y++) for (let x = x0; x < x1; x++) { lo = Math.min(lo, at(d, w, x, y)); hi = Math.max(hi, at(d, w, x, y)); } return hi - lo; };
  assert.ok(spread(out, 1, 5) < spread(img, 1, 5), "flat side is smoother");
  assert.ok(at(out, w, 7, 5) < 70 && at(out, w, 8, 5) > 190, "edge not blurred");
});

test("coverScale is 1 at no turn and grows with the angle", () => {
  assert.equal(coverScale(200, 100, 0), 1);
  assert.ok(coverScale(200, 100, 5) > coverScale(200, 100, 2));
});

test("rotateStraight leaves a picture alone at 0 degrees and fills the whole frame when turned", () => {
  const w = 40, h = 30;
  const img = grey(w, h, (x, y) => (x * 5 + y * 3) % 256);
  assert.deepEqual([...rotateStraight(img, w, h, 0)], [...img]);
  const turned = rotateStraight(img, w, h, 6) as Uint8ClampedArray;
  for (let i = 3; i < turned.length; i += 4) assert.equal(turned[i], 255, "no empty corner");
});

/** Wide dark bars on white, turned by `deg` (clockwise) with the same rotation the tool uses. */
function bars(deg: number) {
  const w = 240, h = 160;
  const img = grey(w, h, (x, y) => (y % 40 < 5 ? 30 : 235));
  return { w, h, img: deg === 0 ? img : (rotateStraight(img, w, h, deg) as Uint8ClampedArray) };
}

test("detectSkew finds a known tilt, either way, and straightening it gives ~0", () => {
  for (const tilt of [4, -3, 7.5]) {
    const { w, h, img } = bars(tilt);
    const r = detectSkew(img, w, h) as { deg: number; confidence: number };
    assert.ok(Math.abs(r.deg + tilt) <= 0.6, `tilt ${tilt} -> ${r.deg}`);
    assert.ok(r.confidence > 1.05);
    const fixed = rotateStraight(img, w, h, r.deg) as Uint8ClampedArray;
    assert.ok(Math.abs((detectSkew(fixed, w, h) as { deg: number }).deg) <= 0.6);
  }
});

test("detectSkew leaves a straight picture and a plain one alone", () => {
  const s = bars(0);
  assert.ok(Math.abs((detectSkew(s.img, s.w, s.h) as { deg: number }).deg) <= 0.3);
  const flat = grey(100, 80, () => 128);
  assert.deepEqual(detectSkew(flat, 100, 80), { deg: 0, confidence: 1 });
});

test("detectSkew also reads vertical lines", () => {
  const w = 160, h = 240;
  const cols = grey(w, h, (x) => (x % 40 < 5 ? 30 : 235));
  const tilted = rotateStraight(cols, w, h, -5) as Uint8ClampedArray;
  const r = detectSkew(tilted, w, h) as { deg: number };
  assert.ok(Math.abs(r.deg - 5) <= 0.6, String(r.deg));
});
