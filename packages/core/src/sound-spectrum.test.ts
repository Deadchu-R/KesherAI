import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { spectrum, smoothBars, frameSpectrum } from "../../../plugins/sound-editor/ui/spectrum.js";

const RATE = 24000;
const sine = (hz: number, n = RATE, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));

test("a 1 kHz tone peaks in the bar that holds 1 kHz, at about its level", () => {
  const r = spectrum(sine(1000), 0, RATE, RATE, 48);
  const peak = Array.from(r.db as Float32Array).reduce((m, v, i, all) => (v > all[m] ? i : m), 0);
  assert.ok(r.freqs[peak] > 800 && r.freqs[peak] < 1250, `peak at ${r.freqs[peak]}`);
  assert.ok(r.db[peak] > -10 && r.db[peak] < 0, `level ${r.db[peak]}`); // 0.5 amplitude is -6 dB
});

test("bars are log-spaced, rising, and far-away bars are much quieter than the peak", () => {
  const r = spectrum(sine(200), 0, RATE, RATE, 32);
  for (let i = 1; i < r.freqs.length; i++) assert.ok(r.freqs[i] > r.freqs[i - 1]);
  assert.ok(r.db[r.db.length - 1] < Math.max(...r.db) - 40);
});

test("silence is at the floor; empty, bad size and too-short input are handled", () => {
  const z = spectrum(new Float32Array(5000), 0, 5000, RATE);
  assert.ok(z.db.every((v: number) => v <= -99));
  assert.equal(spectrum(new Float32Array(10), 5, 5, RATE), null);
  assert.equal(spectrum(new Float32Array(100), 0, 100, RATE, 48, 1000), null);
  const short = spectrum(sine(1000, 300), 0, 300, RATE, 8);
  assert.equal(short.db.length, 8);
});

test("live view: smoothBars rises at once and falls slowly; frameSpectrum reads the window at the playhead", () => {
  const up = smoothBars(Float32Array.from([-60, -10]), Float32Array.from([-20, -50]), 4);
  assert.deepEqual(Array.from(up), [-20, -14]);
  assert.deepEqual(Array.from(smoothBars(null, Float32Array.from([-30]))), [-30]);
  assert.deepEqual(Array.from(smoothBars(Float32Array.from([-1, -2]), Float32Array.from([-30]))), [-30]);
  const tone = sine(1000, RATE * 2);
  const r = frameSpectrum(tone, RATE, RATE, 48);
  const peak = Array.from(r.db as Float32Array).reduce((m, v, i, all) => (v > all[m] ? i : m), 0);
  assert.ok(r.freqs[peak] > 800 && r.freqs[peak] < 1250);
  assert.equal(frameSpectrum(tone, 0, RATE), null);
  assert.ok(frameSpectrum(tone, 99999999, RATE)); // clamped to the end
});
