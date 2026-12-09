import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser scripts, they set globalThis.KMixer and globalThis.KAuto
import "../../../plugins/sound-editor/ui/mixer.js";
// @ts-expect-error plain browser script
import "../../../plugins/sound-editor/ui/automation.js";

type P = { t: number; v: number; e?: "ease" };
type Track = { samples: Float32Array[]; at: number; gain?: number; pan?: number; auto?: { vol?: P[]; pan?: P[] } };
const M = (globalThis as unknown as { KMixer: Record<string, (...a: unknown[]) => unknown> }).KMixer;
const A = (globalThis as unknown as { KAuto: Record<string, (...a: unknown[]) => unknown> & { KINDS: Record<string, { min: number; max: number; flat: number }> } }).KAuto;
const ones = (n: number) => new Float32Array(n).fill(1);
const round = (a: Float32Array) => Array.from(a).map((x) => Math.round(x * 1000) / 1000);

test("a volume curve is a straight line between points and held at both ends", () => {
  const out = M.fillCurve([{ t: 2, v: 0 }, { t: 6, v: 1 }], 0, 9, new Float32Array(9), 1) as Float32Array;
  assert.deepEqual(round(out), [0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1]);
  assert.deepEqual(round(M.fillCurve(null, 0, 3, new Float32Array(3), 0.7) as Float32Array), [0.7, 0.7, 0.7]);
});

test("an ease segment is a smooth S: slow at both ends, the same middle", () => {
  const out = M.fillCurve([{ t: 0, v: 0, e: "ease" }, { t: 10, v: 1 }], 0, 11, new Float32Array(11), 1) as Float32Array;
  assert.equal(out[0], 0);
  assert.ok(Math.abs(out[5] - 0.5) < 1e-6);
  assert.ok(out[1] < 0.1 && out[9] > 0.9, "gentle near the ends");
  assert.equal(out[10], 1);
});

test("a block read from the middle gives the same values as the whole curve", () => {
  const pts: P[] = [{ t: 3, v: 0.2 }, { t: 40, v: 1.5, e: "ease" }, { t: 90, v: 0.4 }];
  const whole = M.fillCurve(pts, 0, 120, new Float32Array(120), 1) as Float32Array;
  const part = M.fillCurve(pts, 37, 30, new Float32Array(30), 1) as Float32Array;
  assert.deepEqual(Array.from(part), Array.from(whole.subarray(37, 67)));
});

test("volume automation multiplies the track's own gain, from the start of the track", () => {
  const t: Track = { samples: [ones(4)], at: 2, gain: 0.5, auto: { vol: [{ t: 0, v: 0 }, { t: 4, v: 2 }] } };
  const out = M.mixRange([new Float32Array(8)], [t], 0, 8, 1, false) as Float32Array[];
  // the track sounds at samples 2..5; the curve runs 0, 0.5, 1, 1.5 there (then 2 after), times gain 0.5
  assert.deepEqual(round(out[0]), [0, 0, 0, 0.25, 0.5, 0.75, 0, 0]);
});

test("a pan curve replaces the track's balance and moves the sound between the channels", () => {
  const t: Track = { samples: [ones(5), ones(5)], at: 0, pan: 1, auto: { pan: [{ t: 0, v: -1 }, { t: 4, v: 1 }] } };
  const out = M.mixRange([new Float32Array(5), new Float32Array(5)], [t], 0, 5, 1, false) as Float32Array[];
  assert.deepEqual(round(out[0]), [1, 1, 1, 0.5, 0]);
  assert.deepEqual(round(out[1]), [0, 0.5, 1, 1, 1]);
  const flat = M.mixRange([new Float32Array(5), new Float32Array(5)], [{ ...t, auto: undefined }], 0, 5, 1, false) as Float32Array[];
  assert.deepEqual(round(flat[0]), [0, 0, 0, 0, 0], "without the curve the slider's pan (right) applies");
});

test("a block of the mix equals that block of the whole, with automation", () => {
  const t: Track = { samples: [Float32Array.from({ length: 50 }, (_, i) => Math.sin(i))], at: 7, auto: { vol: [{ t: 5, v: 0.1 }, { t: 30, v: 1.2, e: "ease" }] } };
  const base = [new Float32Array(70)], whole = (M.mixRange(base, [t], 0, 70, 1, false) as Float32Array[])[0];
  const a = (M.mixRange(base, [t], 0, 23, 1, false) as Float32Array[])[0], b = (M.mixRange(base, [t], 23, 70, 1, false) as Float32Array[])[0];
  assert.deepEqual(Array.from(a), Array.from(whole.subarray(0, 23)));
  assert.deepEqual(Array.from(b), Array.from(whole.subarray(23)));
});

test("the worklet module plays the automation exactly as the mixer renders it", () => {
  const t: Track = { samples: [ones(8)], at: 0, auto: { vol: [{ t: 0, v: 0 }, { t: 7, v: 1 }] } };
  const base = [new Float32Array(8)];
  let Processor: new (o: unknown) => { process(i: unknown, o: Float32Array[][]): boolean } | undefined;
  class FakeBase { port = { onmessage: null, postMessage: () => {} }; }
  new Function("registerProcessor", "AudioWorkletProcessor", (M.workletSource as () => string)())((_n: string, c: typeof Processor) => { Processor = c; }, FakeBase);
  const node = new Processor!({ processorOptions: { base, tracks: [t], from: 0, to: 8 } });
  const out = [new Float32Array(8)];
  assert.equal(node.process([], [out] as never), true);
  assert.deepEqual(Array.from(out[0]), Array.from((M.mixRange(base, [t], 0, 8) as Float32Array[])[0]));
  assert.ok(out[0][4] > 0.5 && out[0][4] < 0.6);
});

test("the track meter counts the top of the volume curve", () => {
  const t: Track = { samples: [Float32Array.of(0.4)], at: 0, auto: { vol: [{ t: 0, v: 0.5 }, { t: 9, v: 2 }] } };
  const r = (M.meterTracks([new Float32Array(1)], [t]) as { peak: number }[])[0];
  assert.ok(Math.abs(r.peak - 0.8) < 1e-6);
});

test("clean keeps good points, clamps them, sorts, and a later point at the same time wins", () => {
  const got = A.clean([{ t: 50, v: 9 }, { t: -5, v: -1 }, { t: 20, v: 1, e: "ease" }, { t: 20, v: 0.5 }, { t: NaN, v: 1 }, null, { t: 5 }], 40, "vol") as P[];
  assert.deepEqual(got, [{ t: 0, v: 0 }, { t: 20, v: 0.5 }, { t: 40, v: 2 }]);
  assert.deepEqual(A.clean([{ t: 1, v: -7 }, { t: 2, v: 7 }], 10, "pan"), [{ t: 1, v: -1 }, { t: 2, v: 1 }]);
  assert.deepEqual(A.clean("x", 10, "vol"), []);
  assert.equal((A.clean(Array.from({ length: 500 }, (_, i) => ({ t: i, v: 1 })), 1000, "vol") as P[]).length, A.MAX_POINTS);
});

test("cleanAuto leaves out empty curves and returns nothing when nothing is automated", () => {
  assert.equal(A.cleanAuto({ vol: [], pan: [] }, 10), undefined);
  assert.equal(A.cleanAuto(undefined, 10), undefined);
  assert.deepEqual(A.cleanAuto({ vol: [{ t: 1, v: 1 }], pan: [] }, 10), { vol: [{ t: 1, v: 1 }] });
});

test("add, move and remove points keep the order; a point stops one sample short of its neighbours", () => {
  let p = A.addPoint([], 10, 1, 100, "vol") as P[];
  p = A.addPoint(p, 50, 0.5, 100, "vol") as P[];
  p = A.addPoint(p, 30, 1.5, 100, "vol", "ease") as P[];
  assert.deepEqual(p.map((x) => x.t), [10, 30, 50]);
  const m = A.movePoint(p, 1, 90, 5, 100, "vol") as unknown as { points: P[]; index: number };
  assert.equal(m.points[1].t, 49);
  assert.equal(m.points[1].v, 2);
  assert.equal(m.index, 1);
  assert.equal((A.movePoint(p, 1, -20, 1, 100, "vol") as unknown as { points: P[] }).points[1].t, 11);
  assert.deepEqual((A.removePoint(p, 0) as P[]).map((x) => x.t), [30, 50]);
  assert.equal(p.length, 3, "the old list is untouched");
});

test("toggleEase flips the shape after one point only", () => {
  const p: P[] = [{ t: 0, v: 0 }, { t: 5, v: 1 }];
  const a = A.toggleEase(p, 0) as P[];
  assert.equal(a[0].e, "ease");
  assert.equal(a[1].e, undefined);
  assert.equal((A.toggleEase(a, 0) as P[])[0].e, undefined);
});

test("pixels and points convert both ways, and a tap finds the nearest point within the radius", () => {
  const box = { w: 200, h: 80 }, len = 1000;
  const q = A.toXY({ t: 500, v: 1 }, "vol", len, box) as unknown as { x: number; y: number };
  assert.equal(q.x, 100);
  assert.equal(q.y, 40);
  const back = A.fromXY(q.x, q.y, "vol", len, box) as unknown as { t: number; v: number };
  assert.equal(back.t, 500);
  assert.ok(Math.abs(back.v - 1) < 1e-9);
  const top = A.fromXY(10, -50, "pan", len, box) as unknown as { v: number };
  assert.equal(top.v, 1, "clamped into the range");
  const pts: P[] = [{ t: 100, v: 1 }, { t: 110, v: 1 }];
  assert.equal(A.hitPoint(pts, 21, 40, "vol", len, box, 14), 1);
  assert.equal(A.hitPoint(pts, 150, 40, "vol", len, box, 14), -1);
});

test("the drawn polyline follows the mixer's curve, over the visible part only", () => {
  const box = { w: 100, h: 80 }, pts: P[] = [{ t: 0, v: 0 }, { t: 1000, v: 2 }];
  const line = A.polyline(pts, "vol", 1000, box, 40, 60, 10) as unknown as number[];
  assert.deepEqual(line.filter((_, i) => i % 2 === 0), [40, 50, 60]);
  assert.ok(line[1] > line[3] && line[3] > line[5], "rising volume goes up the box (smaller y)");
  assert.deepEqual(A.polyline(pts, "vol", 1000, box, 200, 300), []);
});

test("describe reads volume as a percent and pan as a side", () => {
  assert.equal(A.describe("vol", 0.8), "80%");
  assert.equal(A.describe("pan", -0.4), "L40");
  assert.equal(A.describe("pan", 0.4, true), "י40");
  assert.equal(A.describe("pan", 0), "C");
});

test("fromUser reads seconds and percents (volume 0-200, pan -100..100) at the sample rate", () => {
  const got = A.fromUser([{ t: 1, v: 50 }, { t: 2.5, v: 250, ease: true }, { t: "x", v: 1 }, { t: 3 }], "vol", 1000, 10000) as P[];
  assert.deepEqual(got, [{ t: 1000, v: 0.5 }, { t: 2500, v: 2, e: "ease" }]);
  assert.deepEqual(A.fromUser([{ time: 0, level: -100 }], "pan", 10, 100), [{ t: 0, v: -1 }]);
});
