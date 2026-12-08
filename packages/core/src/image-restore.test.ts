import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { bilateralDenoise, coverScale, denoiseBand, detectSkew, medianDenoise, rotateStraight, workerSource } from "../../../plugins/image-editor/ui/restore.js";
// @ts-expect-error plain browser JS, no types
import { previewRect, startDenoise } from "../../../plugins/image-editor/ui/restore-run.js";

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

/** A noisy picture, the same every run. */
function noisy(w: number, h: number): Uint8ClampedArray {
  let seed = 11;
  const n = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 40);
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set([100 + n(), 120 + n(), 90 + n(), 255 - (i % 3)], i * 4);
  return d;
}

test("bands put together equal the whole-picture denoise (both kinds, 3x3, 5x5 and mixed back)", () => {
  const w = 23, h = 19, img = noisy(w, h);
  for (const kind of ["denoise-median", "denoise-bilateral"]) {
    for (const amount of [40, 100, 160]) {
      const whole = (kind === "denoise-median" ? medianDenoise : bilateralDenoise)(img, w, h, amount) as Uint8ClampedArray;
      const parts = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y += 7) parts.set(denoiseBand(kind, img, w, h, amount, y, Math.min(h, y + 7)), y * w * 4);
      assert.deepEqual(parts, whole, `${kind} ${amount}`);
    }
  }
});

test("the worker's own source runs and answers band by band, then done", () => {
  const w = 16, h = 20, img = noisy(w, h);
  const posted: Array<Record<string, unknown>> = [];
  const self: { onmessage?: (e: { data: unknown }) => void; postMessage: (m: Record<string, unknown>) => void } = { postMessage: (m) => posted.push(m) };
  new Function("self", workerSource())(self);
  self.onmessage!({ data: { id: 5, kind: "denoise-median", buf: img.buffer.slice(0), w, h, amount: 100, y0: 0, y1: h, band: 8 } });
  assert.deepEqual(posted.map((m) => [m.y0, m.y1]).filter((p) => p[0] !== undefined), [[0, 8], [8, 16], [16, 20]]);
  assert.deepEqual(posted.at(-1), { id: 5, done: true });
  const whole = medianDenoise(img, w, h, 100) as Uint8ClampedArray;
  const first = new Uint8ClampedArray(posted[0]!.buf as ArrayBuffer);
  assert.deepEqual(first, whole.subarray(0, 8 * w * 4));
  posted.length = 0;
  self.onmessage!({ data: { id: 6, kind: "denoise-median", buf: null, w, h, amount: 100, y0: 0, y1: h, band: 8 } });
  assert.equal(posted[0]!.id, 6);
  assert.ok(typeof posted[0]!.error === "string", "a bad message answers with an error");
});

test("startDenoise (no Worker here: the page fallback) reports progress and equals the direct call", async () => {
  const w = 40, h = 30, img = noisy(w, h), seen: number[] = [];
  const run = startDenoise({ kind: "denoise-bilateral", data: new Uint8ClampedArray(img), w, h, amount: 100, onProgress: (p: number) => seen.push(p) });
  const out = (await run.promise) as Uint8ClampedArray;
  assert.deepEqual(out, bilateralDenoise(img, w, h, 100));
  assert.equal(seen.at(-1), 1);
  assert.ok(seen.every((p, i) => i === 0 || p > seen[i - 1]!), "progress only grows");
});

test("cancel stops a denoise with an AbortError and leaves the input alone", async () => {
  const w = 1500, h = 400, img = noisy(w, h), copy = new Uint8ClampedArray(img);
  const run = startDenoise({ kind: "denoise-median", data: img, w, h, amount: 100 });
  setTimeout(() => run.cancel(), 0);
  await assert.rejects(run.promise, (e: Error) => e.name === "AbortError");
  assert.deepEqual(img, copy);
  assert.throws(() => startDenoise({ kind: "autostraighten", data: img, w, h, amount: 1 }));
});

test("previewRect stays inside the picture, centred by default", () => {
  assert.deepEqual(previewRect(1000, 800), { x: 420, y: 320, w: 160, h: 160 });
  assert.deepEqual(previewRect(100, 50), { x: 0, y: 0, w: 100, h: 50 });
  assert.deepEqual(previewRect(1000, 800, { x: 5, y: 790 }), { x: 0, y: 640, w: 160, h: 160 });
});
