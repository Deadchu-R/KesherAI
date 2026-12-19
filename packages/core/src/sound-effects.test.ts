import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { applyEffect, chorus, cleanFxOpts, EFFECTS, FX_RANGE, FX_RANGE2, FX_RANGE3, limiter, renderChain, widen } from "../../../plugins/sound-editor/ui/effects.js";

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
  assert.equal(EFFECTS.length, 12);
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

const level = (x: Float32Array, a: number, b: number) => { a = Math.round(a); b = Math.round(b); let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };

test("the noise gate silences hiss between words and passes the words", () => {
  // 0.4 s of a quiet hiss, 0.4 s of a loud tone (a word), 0.6 s of hiss again.
  const x = Float32Array.from({ length: Math.round(RATE * 1.4) }, (_, i) => (i >= RATE * 0.4 && i < RATE * 0.8 ? 0.5 : 0.004) * Math.sin((2 * Math.PI * 300 * i) / RATE));
  const y = run("gate", x);
  assert.ok(level(y, RATE * 1.1, RATE * 1.4) < level(x, RATE * 1.1, RATE * 1.4) * 0.1, "hiss after the word is down");
  assert.ok(level(y, RATE * 0.45, RATE * 0.75) > level(x, RATE * 0.45, RATE * 0.75) * 0.97, "the word passes");
  assert.equal(y.length, x.length);
  assert.ok(y.every((v) => Number.isFinite(v) && Math.abs(v) <= 1));
});

test("the de-esser lowers a sharp S band and leaves a low voice alone", () => {
  const s = sine(8000, RATE, 0.4), v = sine(300, RATE, 0.4);
  assert.ok(rms(run("deess", s)) < rms(s) * 0.6, "8 kHz hiss is softened");
  assert.ok(rms(run("deess", s)) > rms(s) * 0.1, "but not silenced");
  assert.ok(rms(run("deess", v)) > rms(v) * 0.97, "a 300 Hz voice is not touched");
  // Only the chosen stretch changes.
  const c = [s.slice()];
  applyEffect("deess", c, RATE / 2, RATE, RATE);
  assert.deepEqual(Array.from(c[0].subarray(0, 1000)), Array.from(s.subarray(0, 1000)));
});

test("the new effects work in a track's chain too", () => {
  assert.ok(EFFECTS.includes("gate") && EFFECTS.includes("deess"));
  const src = [sine(8000, RATE, 0.4)];
  const out = renderChain(src, ["deess", "gate"], RATE);
  assert.notEqual(out, src);
  assert.equal(out[0].length, src[0].length);
});

test("the threshold sliders: values are clamped, and a higher gate threshold mutes louder sound", () => {
  assert.deepEqual(cleanFxOpts(undefined), { gate: { threshold: -45 }, deess: { threshold: -30 }, limiter: { ceiling: -1, lookahead: 5, release: 0 }, chorus: { mix: 50 }, widen: { amount: 160 } });
  assert.equal(cleanFxOpts({ gate: { threshold: -500 } }).gate.threshold, FX_RANGE.gate.min);
  assert.equal(cleanFxOpts({ deess: { threshold: 99 } }).deess.threshold, FX_RANGE.deess.max);
  assert.equal(cleanFxOpts({ gate: { threshold: NaN }, deess: { threshold: "x" } }).gate.threshold, -45);
  // A 0.02-amplitude tone (about -34 dB) passes a -50 dB gate and is muted by a -20 dB one.
  const x = sine(300, RATE, 0.02);
  const at = (th: number) => { const c = [x.slice()]; applyEffect("gate", c, 0, x.length, RATE, { gate: { threshold: th } }); return rms(c[0]); };
  assert.ok(at(-50) > rms(x) * 0.97);
  assert.ok(at(-20) < rms(x) * 0.1);
  // The de-esser: a lower threshold softens the same S more; the chain carries the setting too.
  const s = sine(8000, RATE, 0.1), soft = (th: number) => rms(renderChain([s], ["deess"], RATE, { deess: { threshold: th } })[0]);
  assert.ok(soft(-45) < soft(-15));
});

const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test("the limiter keeps every sample under the ceiling, also at the very start and end, and leaves quiet sound alone", () => {
  const loud = Float32Array.from({ length: RATE }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 300 * i + 1) / RATE));
  loud[0] = 1; loud[RATE - 1] = -1; loud[5000] = 0.99;
  const c = [loud.slice(), loud.slice().reverse()];
  assert.equal(applyEffect("limiter", c, 0, RATE, RATE), true);
  const ceiling = Math.pow(10, -1 / 20);
  assert.ok(peak(c[0]!) <= ceiling + 1e-6 && peak(c[1]!) <= ceiling + 1e-6, `peak ${peak(c[0]!)}`);
  const quiet = [sine(200, RATE, 0.3)];
  const before = quiet[0]!.slice();
  limiter(quiet, 0, RATE, RATE);
  assert.deepEqual(quiet[0], before);
});

test("the limiter only touches its stretch, drives both channels from the loudest and brings the level down before a peak", () => {
  const l = new Float32Array(RATE).fill(0.1), r = new Float32Array(RATE).fill(0.1);
  r[12000] = 1; // a full-scale peak on the right only
  limiter([l, r], 6000, 18000, RATE, { ceiling: -6, lookahead: 0.01 });
  assert.equal(l[100], Math.fround(0.1), "outside the stretch");
  assert.ok(Math.abs(r[12000]!) <= Math.pow(10, -6 / 20) + 1e-6);
  assert.ok(l[12000]! < 0.1, "the left follows the right's gain");
  assert.ok(l[12000 - 120]! < 0.1 && l[12000 - 120]! > 0.05, "already coming down 5 ms ahead of the peak (240 samples window)");
  assert.ok(l[12000 + 400]! > 0.099, "back to normal after the lookahead");
});

test("chorus keeps the length, thickens a tone and moves the two channels differently", () => {
  const x = sine(440, RATE);
  const c = [x.slice(), x.slice()];
  chorus(c, 0, RATE, RATE);
  assert.equal(c[0]!.length, RATE);
  assert.notDeepEqual(c[0], x);
  assert.notDeepEqual(c[0], c[1]);
  assert.ok(peak(c[0]!) <= 1);
  assert.ok(rms(c[0]!) > rms(x) * 0.5);
});

test("widen scales only the side: mono stays the same, opposite channels get louder, other channel counts are left alone", () => {
  const m = [sine(300), sine(300)];
  widen(m, 0, RATE, 2);
  assert.ok(Math.abs(rms(m[0]!) - rms(sine(300))) < 1e-6, "a centred voice stays put");
  const w = [sine(300), sine(300).map((v) => -v)];
  widen(w, 0, RATE, 1.5);
  assert.ok(Math.abs(rms(w[0]!) / rms(sine(300)) - 1.5) < 1e-3);
  widen(w, 0, RATE, 0);
  assert.ok(peak(w[0]!) < 1e-5, "0 is mono: opposite channels cancel");
  const one = [sine(300)], keep = one[0]!.slice();
  widen(one, 0, RATE, 2);
  assert.deepEqual(one[0], keep);
  assert.ok(["limiter", "chorus", "widen"].every((n) => EFFECTS.includes(n)));
});

test("the ceiling, chorus and width sliders reach their effects, and bad values fall back to the defaults", () => {
  const sine = () => [Float32Array.from({ length: 2000 }, (_, i) => 1.5 * Math.sin(i / 20))];
  const peak = (c: Float32Array) => c.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const a = sine(), b = sine();
  applyEffect("limiter", a, 0, 2000, 44100, { limiter: { ceiling: -6 } });
  applyEffect("limiter", b, 0, 2000, 44100);
  assert.ok(peak(a[0]!) <= Math.pow(10, -6 / 20) + 1e-4, "the slider's ceiling is kept");
  assert.ok(peak(b[0]!) > peak(a[0]!) && peak(b[0]!) <= Math.pow(10, -1 / 20) + 1e-4, "no slider: the -1 dB default");
  const wide = [new Float32Array(100).fill(0.4), new Float32Array(100).fill(0.2)];
  applyEffect("widen", wide, 0, 100, 44100, { widen: { amount: 0 } });
  assert.ok(Math.abs(wide[0]![5]! - 0.3) < 1e-6 && Math.abs(wide[1]![5]! - 0.3) < 1e-6, "width 0 is mono");
  const w2 = [new Float32Array(100).fill(0.4), new Float32Array(100).fill(0.2)];
  applyEffect("widen", w2, 0, 100, 44100, { widen: { amount: 200 } });
  assert.ok(Math.abs(w2[0]![5]! - 0.5) < 1e-6, "width 200 doubles the side");
  const dry = [Float32Array.from({ length: 4000 }, (_, i) => 0.5 * Math.sin(i / 10))], same = [Float32Array.from(dry[0]!)];
  applyEffect("chorus", same, 0, 4000, 44100, { chorus: { mix: 0 } });
  assert.deepEqual(Array.from(same[0]!), Array.from(dry[0]!), "mix 0 leaves the sound alone");
  assert.equal(cleanFxOpts({ limiter: { ceiling: -90 }, chorus: { mix: 500 }, widen: { amount: "x" } }).limiter.ceiling, FX_RANGE.limiter.min);
  assert.equal(cleanFxOpts({ chorus: { mix: 500 } }).chorus.mix, 100);
  assert.equal(cleanFxOpts({ widen: { amount: "x" } }).widen.amount, 160);
});

test("the limiter's look-ahead slider: kept in 1-50 ms, and a longer one starts coming down earlier before a peak", () => {
  assert.equal(cleanFxOpts({ limiter: { lookahead: 500 } }).limiter.lookahead, FX_RANGE2.limiter.max);
  assert.equal(cleanFxOpts({ limiter: { lookahead: 0 } }).limiter.lookahead, 1);
  assert.equal(cleanFxOpts({ limiter: { ceiling: -3 } }).limiter.lookahead, 5);
  const rate = 8000, peak = 4000;
  const run = (ms: number) => {
    const c = new Float32Array(8000).fill(0.2);
    c[peak] = 1;
    applyEffect("limiter", [c], 0, c.length, rate, { limiter: { ceiling: -6, lookahead: ms } });
    return c;
  };
  const short = run(1), long = run(40);
  for (const c of [short, long]) assert.ok(Math.abs(c[peak]!) <= Math.pow(10, -6 / 20) + 1e-6);
  // 20 ms before the peak only the long look-ahead has started to come down.
  assert.equal(short[peak - 160], Math.fround(0.2));
  assert.ok(long[peak - 160]! < Math.fround(0.2));
});

test("the limiter's release: the gain comes back up more slowly after a peak, and the ceiling still holds", () => {
  const mk = () => { const c = new Float32Array(RATE); c.fill(0.1); for (let i = 1000; i < 1100; i++) c[i] = 1; return c; };
  const fast = mk(), slow = mk();
  limiter([fast], 0, RATE, RATE, { ceiling: -6 });
  limiter([slow], 0, RATE, RATE, { ceiling: -6, release: 0.2 });
  const top = Math.pow(10, -6 / 20) + 1e-6;
  assert.ok(Math.max(...slow) <= top && Math.max(...fast) <= top);
  // 20 ms after the peak the fast one is back, the slow one is still down.
  assert.ok(fast[1100 + Math.round(RATE * 0.02)]! > 0.099);
  assert.ok(slow[1100 + Math.round(RATE * 0.02)]! < 0.09);
  assert.equal(cleanFxOpts({ limiter: { release: 9999 } }).limiter.release, FX_RANGE3.limiter.max);
  assert.equal(cleanFxOpts({}).limiter.release, 0);
});
