import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KLoudness
import "../../../plugins/sound-editor/ui/loudness.js";

type Meter = { push: (b: Float32Array[]) => void; result: () => { lufs: number | null; blocks: number; shortTerm: number | null } };
const K = (globalThis as unknown as { KLoudness: {
  kWeighting: (r: number) => { b: number[]; a: number[] }[];
  createMeter: (r: number, c: number) => Meter;
  measure: (ch: Float32Array[], r: number) => number | null;
  gainFor: (l: number | null, t: number) => number;
  fitToLufs: (f: (m: number) => number | null, t: number, m: number, o?: object) => { master: number; lufs: number | null; reached: boolean };
  truePeak: (ch: Float32Array[]) => number | null;
} }).KLoudness;

/** A sine of `db` dBFS peak at `hz`, `secs` long. */
const sine = (db: number, secs: number, rate: number, hz = 997) => {
  const a = Math.pow(10, db / 20), out = new Float32Array(Math.round(secs * rate));
  for (let i = 0; i < out.length; i++) out[i] = a * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
};
const cat = (...p: Float32Array[]) => { const o = new Float32Array(p.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of p) { o.set(x, at); at += x.length; } return o; };
const near = (a: number | null, b: number, tol = 0.1) => { assert.ok(a !== null && Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`); };

test("the K-weighting filter matches the standard's 48 kHz coefficients", () => {
  const [shelf, high] = K.kWeighting(48000);
  const want = { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] };
  want.b.forEach((v, i) => assert.ok(Math.abs(shelf!.b[i]! - v) < 1e-9, `shelf b${i}`));
  want.a.forEach((v, i) => assert.ok(Math.abs(shelf!.a[i]! - v) < 1e-9, `shelf a${i + 1}`));
  assert.ok(Math.abs(high!.a[0]! - -1.99004745483398) < 1e-9);
  assert.ok(Math.abs(high!.a[1]! - 0.99007225036621) < 1e-9);
});

test("EBU Tech 3341 case 1: a -23 dBFS 1 kHz sine in both channels reads -23.0 LUFS (any rate)", () => {
  for (const rate of [48000, 44100, 96000, 22050]) {
    const s = sine(-23, 20, rate);
    near(K.measure([s, s], rate), -23.0, 0.1);
  }
});

test("a full-scale sine in one channel reads -3.0 LUFS, and a mono sound reads 3 LU under the same signal in both ears", () => {
  const s = sine(0, 10, 48000);
  near(K.measure([s, new Float32Array(s.length)], 48000), -3.01, 0.1);
  near(K.measure([s], 48000), -3.01, 0.1);
  near(K.measure([s, s], 48000), -0.0, 0.1);
});

test("the loudness follows the level one for one", () => {
  const a = K.measure([sine(-30, 10, 48000)], 48000)!, b = K.measure([sine(-20, 10, 48000)], 48000)!;
  near(b - a, 10, 0.01);
});

test("silence and a sound under 400 ms have no loudness", () => {
  assert.equal(K.measure([new Float32Array(48000 * 5)], 48000), null);
  assert.equal(K.measure([sine(-10, 0.3, 48000)], 48000), null);
});

test("the absolute gate leaves out what is under -70 LUFS", () => {
  const loud = sine(-20, 10, 48000), hush = sine(-90, 10, 48000);
  // (the few blocks that straddle the join still count, as in the standard, so a small difference stays)
  near(K.measure([cat(loud, hush)], 48000), K.measure([loud], 48000)!, 0.15);
  assert.ok(K.measure([cat(loud, hush)], 48000)! > K.measure([cat(loud, new Float32Array(48000 * 10))], 48000)! - 0.01, "digital silence is gated the same way");
});

test("the relative gate leaves out what is 10 LU under the rest (EBU 3341 case 5 shape)", () => {
  const loud = sine(-20, 20, 48000), quiet = sine(-40, 20, 48000);
  near(K.measure([cat(loud, quiet)], 48000), K.measure([loud], 48000)!, 0.05);
  // a small step (under 10 LU) is averaged in, not gated
  const mid = sine(-26, 20, 48000), both = K.measure([cat(loud, mid)], 48000)!, l = K.measure([loud], 48000)!;
  assert.ok(both < l - 0.5 && both > l - 6, `${both} vs ${l}`);
});

test("feeding the sound in blocks gives the same number as one go", () => {
  const s = cat(sine(-18, 4, 44100, 440), sine(-27, 4, 44100, 3000)), m = K.createMeter(44100, 1);
  for (let at = 0; at < s.length; at += 65536) m.push([s.subarray(at, at + 65536)]);
  near(m.result().lufs, K.measure([s], 44100)!, 1e-6);
});

test("low rumble counts for less than a mid tone of the same level (the high-pass)", () => {
  assert.ok(K.measure([sine(-20, 10, 48000, 30)], 48000)! < K.measure([sine(-20, 10, 48000, 1000)], 48000)! - 1.5);
});

test("the gain for a target, and the fit loop reaching it through a limiter that takes some back", () => {
  near(K.gainFor(-20, -14), 1.9953, 0.001);
  assert.equal(K.gainFor(null, -14), 1);
  const base = -23, plain = (m: number) => base + 20 * Math.log10(m);
  const r = K.fitToLufs(plain, -14, 1);
  assert.ok(r.reached);
  near(r.lufs, -14, 0.1);
  // a limiter that holds the level at -16.5 LUFS at most: the loop stops there, honestly short
  const capped = (m: number) => Math.min(-16.5, plain(m));
  const c = K.fitToLufs(capped, -14, 1);
  assert.equal(c.reached, false);
  near(c.lufs, -16.5, 0.001);
  // a master cap
  const d = K.fitToLufs(plain, -5, 1, { maxMaster: 2 });
  assert.equal(d.master, 2);
  assert.equal(d.reached, false);
  assert.equal(K.fitToLufs(() => null, -14, 1).reached, false);
});

test("the true peak reads the wave between the samples too", () => {
  // A quarter-rate sine with its samples at 45 degrees: every sample is 3 dB under the wave's real top.
  const c = Float32Array.from({ length: 2000 }, (_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
  const sample = 20 * Math.log10(Math.max(...Array.from(c, Math.abs)));
  assert.ok(Math.abs(sample + 3.01) < 0.05);
  assert.ok(Math.abs(K.truePeak([c])!) < 0.3, "about 0 dBTP");
  assert.ok(Math.abs(K.truePeak([sine(-6, 0.5, 48000)])! + 6) < 0.1, "a slow sine has nothing hidden");
  assert.equal(K.truePeak([new Float32Array(100)]), null);
});
