import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINE, ENGINE_PARTS, cycleAngle, cylinderPressure, cylinderVolume, pistonHeight, pressureCurve, sparkOn, strokeAt, valveLift } from "./how-it-works.js";

test("cycle angle wraps into 0..720", () => {
  assert.equal(cycleAngle(0), 0);
  assert.equal(cycleAngle(725), 5);
  assert.equal(cycleAngle(-10), 710);
});

test("strokes follow the four-stroke order", () => {
  assert.deepEqual([10, 200, 370, 600, 719].map((d) => strokeAt(d).id), ["intake", "compression", "power", "exhaust", "exhaust"]);
});

test("piston is highest at TDC and lowest at BDC", () => {
  const top = ENGINE.crank + ENGINE.rod;
  const bottom = ENGINE.rod - ENGINE.crank;
  for (const d of [0, 360]) assert.ok(Math.abs(pistonHeight(d) - top) < 1e-9);
  for (const d of [180, 540]) assert.ok(Math.abs(pistonHeight(d) - bottom) < 1e-9);
  assert.ok(pistonHeight(90) < top && pistonHeight(90) > bottom);
});

test("volume runs from 1/ratio to 1", () => {
  assert.ok(Math.abs(cylinderVolume(0) - 1 / ENGINE.ratio) < 1e-9);
  assert.ok(Math.abs(cylinderVolume(180) - 1) < 1e-9);
});

test("valves open only in their own stroke; the plug fires at the end of compression", () => {
  assert.equal(valveLift(90).intake, 1);
  assert.equal(valveLift(90).exhaust, 0);
  assert.equal(valveLift(270).intake + valveLift(270).exhaust, 0);
  assert.ok(valveLift(630).exhaust > 0.99);
  assert.ok(sparkOn(360));
  assert.ok(!sparkOn(200) && !sparkOn(500));
});

test("pressure peaks just after the spark and is finite everywhere", () => {
  const curve = pressureCurve();
  assert.ok(curve.every((c) => Number.isFinite(c.p) && c.p > 0));
  const peak = curve.reduce((a, b) => (b.p > a.p ? b : a));
  assert.ok(peak.deg >= 360 && peak.deg <= 400, `peak at ${peak.deg}`);
  assert.ok(cylinderPressure(350) > cylinderPressure(200));
  assert.ok(cylinderPressure(530) < cylinderPressure(380));
});

test("every part has a Hebrew and an English name and explanation", () => {
  for (const p of ENGINE_PARTS) assert.ok(p.he && p.en && p.heWhat && p.enWhat);
});
