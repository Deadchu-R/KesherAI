import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KRuler
import "../../../plugins/video-editor/ui/ruler.js";

type Tick = { x: number; t: number; major: boolean; label: string };
const R = (globalThis as unknown as {
  KRuler: {
    rulerTicks(startSec: number, endSec: number, widthPx: number, fps: number): Tick[];
    timeAt(x: number, startSec: number, endSec: number, widthPx: number): number;
    xAt(t: number, startSec: number, endSec: number, widthPx: number): number;
  };
}).KRuler;

const majors = (ticks: Tick[]) => ticks.filter((t) => t.major);
const labels = (ticks: Tick[]) => majors(ticks).map((t) => t.label);

test("seconds: a minute over a wide ruler labels every second", () => {
  const ticks = R.rulerTicks(0, 60, 6000, 30);
  assert.ok(majors(ticks).length >= 60, "one major per second");
  assert.deepEqual(labels(ticks).slice(0, 3), ["00:00", "00:01", "00:02"]);
  assert.equal(labels(ticks).at(-1), "01:00");
  assert.ok(ticks.every((t) => t.x >= 0 && t.x <= 6000), "every tick inside the ruler");
  assert.ok(ticks.every((t, i) => i === 0 || t.x > ticks[i - 1]!.x), "sorted by x");
  assert.ok(ticks.some((t) => !t.major && t.label === ""), "minors between majors, unlabelled");
});

test("minutes: a long range labels whole minutes, never hours", () => {
  const ticks = R.rulerTicks(0, 3600, 3600, 30);
  assert.equal(labels(ticks).length, 61, "one major per minute, both ends included");
  assert.equal(labels(ticks)[0], "00:00");
  assert.equal(labels(ticks)[59], "59:00");
  assert.equal(labels(ticks).at(-1), "01:00:00");
});

test("hours: past an hour the labels gain the hour part", () => {
  const ticks = R.rulerTicks(0, 7200, 7200, 30);
  assert.equal(labels(ticks).length, 121, "one major per minute, both ends included");
  assert.equal(labels(ticks)[0], "00:00");
  assert.equal(labels(ticks)[60], "01:00:00");
  assert.equal(labels(ticks).at(-1), "02:00:00");
});

test("frames: zoomed in far, majors show frames and minors sit between them", () => {
  const ticks = R.rulerTicks(0, 2, 6000, 30);
  assert.deepEqual(labels(ticks).slice(0, 4), ["00:00:00", "00:00:01", "00:00:02", "00:00:03"]);
  assert.equal(labels(ticks).at(-1), "00:02:00");
  assert.ok(ticks.some((t) => !t.major), "minors between frame majors");
  assert.ok(ticks.every((t) => t.x >= 0 && t.x <= 6000));
});

test("fps: 24, 25, 29.97, 30 and 60 all label frames the same way", () => {
  for (const fps of [24, 25, 29.97, 30, 60]) {
    const ticks = R.rulerTicks(0, 1, 3000, fps);
    assert.equal(labels(ticks)[0], "00:00:00", `fps ${fps}`);
    assert.equal(labels(ticks).at(-1), "00:01:00", `fps ${fps}`);
    assert.ok(majors(ticks).length >= 2, `fps ${fps} has majors`);
    assert.ok(majors(ticks).every((t) => t.label === "00:00:00" || t.label === "00:01:00" || /^00:00:\d{2}$/.test(t.label)), `fps ${fps} labels are frame labels`);
  }
});

test("narrow widths: labels never sit closer than 60 px", () => {
  for (const [start, end, width] of [[0, 60, 120], [0, 3600, 300], [0, 2, 40], [0, 10, 10]] as const) {
    const ticks = R.rulerTicks(start, end, width, 30);
    const xs = majors(ticks).map((t) => t.x);
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! - xs[i - 1]! >= 60 - 1e-9, `${start}-${end} at ${width}px: majors ${xs[i - 1]} and ${xs[i]}`);
    assert.ok(ticks.every((t) => t.x >= 0 && t.x <= width + 1e-9));
  }
});

test("a range that does not start at zero still labels from the first whole step", () => {
  const ticks = R.rulerTicks(7.3, 67.3, 6000, 30);
  assert.equal(labels(ticks)[0], "00:08");
  assert.equal(labels(ticks).at(-1), "01:07");
  assert.ok(ticks.every((t) => t.x >= 0 && t.x <= 6000));
});

test("timeAt and xAt are exact inverses within a frame", () => {
  for (const [start, end, width, fps] of [[0, 60, 1200, 30], [5.5, 42.25, 800, 25], [0, 7200, 1440, 24], [0, 2, 6000, 60]] as const) {
    for (const t of [start, start + (end - start) / 3, (start + end) / 2, end - 1 / fps, end]) {
      assert.ok(Math.abs(R.timeAt(R.xAt(t, start, end, width), start, end, width) - t) <= 1 / fps + 1e-9, `t=${t} fps=${fps}`);
    }
    for (const x of [0, width / 4, width / 2, width - 1, width]) {
      assert.ok(Math.abs(R.xAt(R.timeAt(x, start, end, width), start, end, width) - x) <= 1e-9, `x=${x}`);
    }
  }
});

test("bad input is refused", () => {
  assert.deepEqual(R.rulerTicks(10, 10, 100, 30), []);
  assert.deepEqual(R.rulerTicks(10, 5, 100, 30), []);
  assert.deepEqual(R.rulerTicks(0, 10, 0, 30), []);
  assert.deepEqual(R.rulerTicks(0, 10, -5, 30), []);
  assert.deepEqual(R.rulerTicks(0, 10, 100, 0), []);
  assert.deepEqual(R.rulerTicks(0, 10, 100, -30), []);
  assert.deepEqual(R.rulerTicks(NaN, 10, 100, 30), []);
  assert.deepEqual(R.rulerTicks(0, Infinity, 100, 30), []);
  assert.deepEqual(R.rulerTicks(0, 10, 100, NaN), []);
  assert.ok(Number.isNaN(R.timeAt(5, 10, 10, 100)));
  assert.ok(Number.isNaN(R.timeAt(5, 0, 10, 0)));
  assert.ok(Number.isNaN(R.timeAt(NaN, 0, 10, 100)));
  assert.ok(Number.isNaN(R.xAt(5, 10, 10, 100)));
  assert.ok(Number.isNaN(R.xAt(5, 0, 10, 0)));
  assert.ok(Number.isNaN(R.xAt(NaN, 0, 10, 100)));
});
