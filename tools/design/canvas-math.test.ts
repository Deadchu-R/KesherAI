import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS module (served as is), tested from here
import { MAX_SCALE, MIN_SCALE, clampPan, clampScale, columnsFor, fitRect, fitWidth, pictureFor, pinchView, shouldLoad, stepScale, toScreen, wheelScale, zoomAt } from "./site/canvas-math.js";

type View = { x: number; y: number; s: number };
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);
/** The world point under a screen point. */
const worldAt = (v: View, px: number, py: number): [number, number] => [(px - v.x) / v.s, (py - v.y) / v.s];

test("zoomAt keeps the world point under the cursor in place", () => {
  const v = { x: 40, y: -120, s: 0.3 };
  const before = worldAt(v, 500, 300);
  const z = zoomAt(v, 500, 300, 1.7);
  near(z.s, 1.7);
  const after = worldAt(z, 500, 300);
  near(after[0], before[0]);
  near(after[1], before[1]);
});

test("scales stay in range; a wheel down zooms out, up zooms in, line deltas count more", () => {
  assert.equal(clampScale(100), MAX_SCALE);
  assert.equal(clampScale(0), MIN_SCALE);
  assert.equal(clampScale(Number.NaN), 1);
  assert.ok(wheelScale(1, 100, 0, false) < 1);
  assert.ok(wheelScale(1, -100, 0, false) > 1);
  assert.ok(wheelScale(1, -3, 1, false) > wheelScale(1, -3, 0, false));
  assert.ok(wheelScale(1, -10, 0, true) > wheelScale(1, -10, 0, false)); // a trackpad pinch is more sensitive
});

test("a pinch scales by the finger distance and follows the midpoint", () => {
  const v = { x: 0, y: 0, s: 1 };
  const z = pinchView(v, { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 50, y: 100 }, { x: 250, y: 100 });
  near(z.s, 2);
  // The world point under the old midpoint (150,100) is under the new midpoint (150,100).
  const w = worldAt(z, 150, 100);
  near(w[0], 150);
  near(w[1], 100);
  // Two fingers moving together only pan.
  const p = pinchView(v, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 7 }, { x: 15, y: 7 });
  assert.deepEqual(p, { x: 5, y: 7, s: 1 });
});

test("fitRect centres a rectangle and never enlarges past the cap; fitWidth fits the width from the top", () => {
  const f = fitRect({ x: 1000, y: 500, w: 2000, h: 1000 }, { w: 1048, h: 800 }, 24, 1);
  near(f.s, 0.5);
  const s = toScreen({ x: 1000, y: 500, w: 2000, h: 1000 }, f);
  near(s.x, 24);
  near(s.y + s.h / 2, 400);
  assert.equal(fitRect({ x: 0, y: 0, w: 10, h: 10 }, { w: 800, h: 800 }, 24, 1).s, 1);
  const w = fitWidth({ w: 1750, h: 90000 }, { w: 390, h: 700 }, 20, 0.5);
  near(w.s, 350 / 1750);
  near(w.x, 20);
  near(w.y, 20);
});

test("clampPan keeps part of the world on screen", () => {
  const st = { w: 400, h: 800 };
  const world = { w: 1000, h: 1000 };
  assert.deepEqual(clampPan({ x: 5000, y: -9000, s: 1 }, world, st, 80), { x: 320, y: -920, s: 1 });
  assert.deepEqual(clampPan({ x: 10, y: 10, s: 1 }, world, st, 80), { x: 10, y: 10, s: 1 });
});

test("pictures load only on screen and when drawn large enough", () => {
  const st = { w: 390, h: 700 };
  const ab = { x: 0, y: 0, w: 1280, h: 800 };
  assert.equal(shouldLoad(ab, { x: 0, y: 0, s: 0.02 }, st), false); // 26 px wide: too small to see
  assert.equal(shouldLoad(ab, { x: 0, y: 0, s: 0.2 }, st), true);
  assert.equal(shouldLoad(ab, { x: 0, y: 5000, s: 0.2 }, st), false); // far below the screen
  assert.equal(shouldLoad(ab, { x: 0, y: 800, s: 0.2 }, st, 48, 300), true); // just below: loads ahead
});

test("zoom steps go up and down, columns follow the screen width", () => {
  assert.equal(stepScale(1, 1), 1.25);
  assert.equal(stepScale(1, -1), 0.75);
  assert.equal(stepScale(0.6, 1), 0.67);
  assert.equal(stepScale(MAX_SCALE, 1), MAX_SCALE);
  assert.equal(stepScale(MIN_SCALE, -1), MIN_SCALE);
  assert.equal(columnsFor(390), 1);
  assert.equal(columnsFor(1280), 2);
  assert.equal(columnsFor(1920), 3);
});

test("pictureFor: nothing out of sight, the thumbnail while small, the PNG once larger or with no thumbnail", () => {
  const ab = { x: 0, y: 0, w: 1280, h: 3000 };
  const st = { w: 390, h: 800 };
  assert.equal(pictureFor(ab, { x: 5000, y: 0, s: 0.3 }, st, 1, true), "none");
  assert.equal(pictureFor(ab, { x: 0, y: 0, s: 0.3 }, st, 1, true), "thumb");
  assert.equal(pictureFor(ab, { x: 0, y: 0, s: 0.3 }, st, 3, true), "full"); // 0.9 device px per picture px
  assert.equal(pictureFor(ab, { x: 0, y: 0, s: 0.3 }, st, 1, false), "full");
  assert.equal(pictureFor(ab, { x: 0, y: 0, s: 1 }, st, 1, true), "full");
});
