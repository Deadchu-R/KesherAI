import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { applyEffect, EFFECTS, renderChain } from "../../../plugins/sound-editor/ui/effects.js";

const RATE = 24000;
const sine = (hz: number, n = RATE, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));
/** RMS of the second half (the filters have settled). */
const rms = (x: Float32Array) => { let s = 0; const h = x.length >> 1; for (let i = h; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / (x.length - h)); };
const run = (name: string, x: Float32Array) => { const c = [x.slice()]; assert.equal(applyEffect(name, c, 0, x.length, RATE), true); return c[0]; };

test("low cut removes a rumble and keeps a voice; high cut does the opposite", () => {
  assert.ok(rms(run("lowCut", sine(20))) < rms(sine(20)) * 0.1);
  assert.ok(rms(run("lowCut", sine(1000))) > rms(sine(1000)) * 0.95);
  assert.ok(rms(run("highCut", sine(11500))) < rms(sine(11500)) * 0.4);
  assert.ok(rms(run("highCut", sine(500))) > rms(sine(500)) * 0.95);
});

test("bass and treble boost their own end by about 6 dB", () => {
  const up = (y: Float32Array, x: Float32Array) => 20 * Math.log10(rms(y) / rms(x));
  assert.ok(Math.abs(up(run("bass", sine(30)), sine(30)) - 6) < 1);
  assert.ok(up(run("bass", sine(2000)), sine(2000)) < 0.5);
  assert.ok(Math.abs(up(run("treble", sine(11000)), sine(11000)) - 6) < 2);
});

test("the compressor narrows the gap between loud and quiet and keeps the peak", () => {
  const x = Float32Array.from({ length: RATE * 2 }, (_, i) => (i < RATE ? 0.9 : 0.05) * Math.sin((2 * Math.PI * 200 * i) / RATE));
  const y = run("compress", x);
  const part = (v: Float32Array, a: number, b: number) => { let s = 0; for (let i = a; i < b; i++) s += v[i] * v[i]; return Math.sqrt(s / (b - a)); };
  const before = part(x, RATE / 2, RATE) / part(x, RATE * 1.5, RATE * 2), after = part(y, RATE / 2, RATE) / part(y, RATE * 1.5, RATE * 2);
  assert.ok(after < before * 0.7, `ratio ${before.toFixed(1)} -> ${after.toFixed(1)}`);
  assert.ok(Math.max(...y) <= 1 && Math.max(...y) > 0.85);
});

test("the reverb adds a tail after a click, stays finite and inside range, keeps the length", () => {
  const x = new Float32Array(RATE); x[0] = 1;
  const y = run("reverb", x);
  assert.equal(y.length, x.length);
  let tail = 0; for (let i = 800; i < RATE; i++) tail += Math.abs(y[i]);
  assert.ok(tail > 0.05);
  assert.ok(y.every((v) => Number.isFinite(v) && Math.abs(v) <= 1));
});

test("only the chosen stretch changes; unknown names and empty stretches do nothing", () => {
  const x = sine(1000), c = [x.slice()];
  assert.equal(applyEffect("lowCut", c, 2000, 4000, RATE), true);
  assert.deepEqual(c[0].subarray(0, 2000), x.subarray(0, 2000));
  assert.deepEqual(c[0].subarray(4000), x.subarray(4000));
  assert.equal(applyEffect("nope", c, 0, 100, RATE), false);
  assert.equal(applyEffect("reverb", c, 50, 50, RATE), false);
  assert.equal(EFFECTS.length, 7);
});

test("a track's effect chain works on a copy, in order, skipping unknown and repeated names", () => {
  const x = [sine(20)];
  const same = renderChain(x, [], RATE);
  assert.equal(same, x, "an empty chain gives the very source back");
  const y = renderChain(x, ["lowCut", "nope", "lowCut"], RATE);
  assert.notEqual(y, x);
  assert.ok(rms(y[0]) < rms(x[0]) * 0.1, "the rumble is cut");
  assert.ok(rms(x[0]) > 0.3, "the source is untouched");
  assert.equal(renderChain(x, "bass" as unknown as string[], RATE), x, "a non-list chain is ignored");
  assert.deepEqual(renderChain(x, ["voice", "reverb"], RATE)[0].length, x[0].length);
});
