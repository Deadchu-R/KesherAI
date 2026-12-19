/* eslint-disable @typescript-eslint/no-explicit-any -- the editor scripts are plain browser files with no types */
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser scripts, they set globalThis.KMixer and globalThis.KAuto
import "../../../plugins/sound-editor/ui/mixer.js";
// @ts-expect-error plain browser script
import "../../../plugins/sound-editor/ui/automation.js";

type Chs = Float32Array[];
type P = { t: number; v: number; e?: "ease" };
type Bus = { rate: number; limiter?: boolean; ceilingDb?: number; width?: number; chorus?: number; auto?: { master?: P[]; ceiling?: P[]; width?: P[]; chorus?: P[] } };
const K = (globalThis as unknown as { KMixer: Record<string, (...a: any[]) => any> }).KMixer;
const A = (globalThis as unknown as { KAuto: Record<string, any> }).KAuto;
const sine = (n: number, amp = 1, hz = 220) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / 44100));
const peak = (c: Float32Array, a = 0, b = c.length) => { let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(c[i])); return m; };
/** The whole mix through the player in odd-sized blocks (what the AudioWorklet does). */
function played(base: Chs, limit: Bus | null, block = 333, master = 1): Chs {
  const p = K.player(base, [], 0, base[0].length, master, limit), got: number[][] = base.map(() => []);
  for (let b = p.render(block); b; b = p.render(block)) b.forEach((c: Float32Array, i: number) => got[i].push(...c));
  return got.map((a) => Float32Array.from(a));
}

test("a master lane fades the whole mix in, and blocks equal the whole", () => {
  const base = [new Float32Array(1000).fill(0.5)];
  const limit: Bus = { rate: 44100, limiter: false, auto: { master: [{ t: 0, v: 0 }, { t: 800, v: 1 }] } };
  const whole = K.mixTracks(base, [], 1, limit) as Chs;
  assert.equal(whole[0][0], 0);
  assert.ok(Math.abs(whole[0][400] - 0.25) < 1e-6 && Math.abs(whole[0][999] - 0.5) < 1e-6, "half way is half, held after the last point");
  assert.deepEqual(Array.from(played(base, limit)[0]), Array.from(whole[0]));
  const half = K.mixTracks(base, [], 0.5, limit) as Chs;
  assert.ok(Math.abs(half[0][400] - 0.125) < 1e-6, "the lane multiplies the master slider");
});

test("a ceiling lane moves the limiter's ceiling over time; limiter:false alone leaves the sound alone", () => {
  const base = [sine(8000, 1.5)];
  const limit: Bus = { rate: 44100, ceilingDb: -1, releaseMs: 5, auto: { ceiling: [{ t: 0, v: -3 }, { t: 3999, v: -3 }, { t: 4000, v: -18 }] } };
  const out = K.mixTracks(base, [], 1, limit) as Chs;
  assert.ok(peak(out[0], 100, 3900) <= Math.pow(10, -3 / 20) + 1e-6 && peak(out[0], 100, 3900) > 0.6, "first half is held at -3 dB");
  assert.ok(peak(out[0], 4200, 8000) <= Math.pow(10, -18 / 20) + 1e-6, "second half at -18 dB");
  const none = K.mixTracks(base, [], 1, { rate: 44100, limiter: false, width: 1 }) as Chs;
  assert.equal(none[0][2000], Math.max(-1, Math.min(1, base[0][2000])), "no limiter: only the clip");
  assert.deepEqual(Array.from(played(base, limit)[0]), Array.from(out[0]), "blocks equal the whole");
});

test("a width lane narrows to mono and widens; a mono file ignores it", () => {
  const l = new Float32Array(1000).fill(0.4), r = new Float32Array(1000).fill(0.2);
  const mono: Bus = { rate: 44100, limiter: false, auto: { width: [{ t: 0, v: 0 }] } };
  const o = K.mixTracks([l, r], [], 1, mono) as Chs;
  assert.ok(Math.abs(o[0][10] - 0.3) < 1e-6 && Math.abs(o[1][10] - 0.3) < 1e-6, "width 0 = both channels the middle");
  const wide = K.mixTracks([l, r], [], 1, { rate: 44100, limiter: false, width: 2 }) as Chs;
  assert.ok(Math.abs(wide[0][10] - 0.5) < 1e-6 && Math.abs(wide[1][10] - 0.1) < 1e-6, "static width 2: the side doubled");
  const ramp: Bus = { rate: 44100, limiter: false, auto: { width: [{ t: 0, v: 1 }, { t: 1000, v: 0 }] } };
  const m = K.mixTracks([l, r], [], 1, ramp) as Chs;
  assert.ok(Math.abs(m[0][0] - 0.4) < 1e-6 && Math.abs(m[0][500] - 0.35) < 1e-3, "slides from as-is to mono");
  const one = K.mixTracks([l], [], 1, mono) as Chs;
  assert.deepEqual(Array.from(one[0]), Array.from(l));
});

test("a chorus lane: mix 0 is the dry sound, mix above 0 changes it, and blocks equal the whole", () => {
  const base = [sine(6000, 0.5), sine(6000, 0.5, 330)];
  const dry = K.mixTracks(base, [], 1, { rate: 44100, limiter: false, auto: { chorus: [{ t: 0, v: 0 }] } }) as Chs;
  assert.deepEqual(Array.from(dry[0]), Array.from(base[0]));
  const lane: Bus = { rate: 44100, limiter: false, auto: { chorus: [{ t: 0, v: 0 }, { t: 5000, v: 1 }] } };
  const wet = K.mixTracks(base, [], 1, lane) as Chs;
  for (let i = 0; i < 10; i++) assert.ok(Math.abs(wet[0][i] - base[0][i]) < 0.002, "the lane starts at 0, so the start is nearly dry");
  let diff = 0;
  for (let i = 4000; i < 6000; i++) diff = Math.max(diff, Math.abs(wet[0][i] - base[0][i]));
  assert.ok(diff > 0.05, "later the chorus is heard");
  const got = played(base, lane);
  assert.deepEqual(Array.from(got[0]), Array.from(wet[0]));
  assert.deepEqual(Array.from(got[1]), Array.from(wet[1]));
  const stat = K.mixTracks(base, [], 1, { rate: 44100, limiter: false, chorus: 0.5 }) as Chs;
  assert.ok(Array.from(stat[0]).some((x, i) => Math.abs(x - base[0][i]) > 0.05), "a static mix works with no lane");
});

test("everything on one bus: blocks equal the whole, and meterMix sees the limited peak", () => {
  const base = [sine(5000, 1.4), sine(5000, 1.4, 330)];
  const limit: Bus = { rate: 44100, ceilingDb: -2, width: 1.5, chorus: 0.3, auto: { master: [{ t: 0, v: 1 }, { t: 4000, v: 0.5 }], ceiling: [{ t: 0, v: -2 }] } };
  const whole = K.mixTracks(base, [], 1, limit) as Chs, got = played(base, limit, 257);
  assert.deepEqual(Array.from(got[0]), Array.from(whole[0]));
  const m = K.meterMix(base, [], 1, -1, limit);
  assert.ok(m.peak <= Math.pow(10, -2 / 20) + 1e-6 && m.over === 0);
});

test("cleanBus clamps, sorts and drops bad points and empty lanes", () => {
  const out = A.cleanBus({
    master: [{ t: 50, v: 9 }, { t: 10, v: -1 }, { t: "x", v: 1 }],
    ceiling: [{ t: 0, v: -90 }, { t: 5, v: 4 }],
    width: [], chorus: [{ t: 3, v: 0.5, e: "ease" }],
    junk: [{ t: 0, v: 1 }],
  }, 40);
  assert.deepEqual(out.master, [{ t: 10, v: 0 }, { t: 40, v: 2 }]);
  assert.deepEqual(out.ceiling, [{ t: 0, v: -24 }, { t: 5, v: 0 }]);
  assert.equal(out.width, undefined);
  assert.deepEqual(out.chorus, [{ t: 3, v: 0.5, e: "ease" }]);
  assert.equal("junk" in out, false);
  assert.equal(A.cleanBus(null, 10), undefined);
  assert.equal(A.cleanBus({ master: [] }, 10), undefined);
});

test("a chat tool's points: percent for master, width and chorus, dB as they are for the ceiling", () => {
  assert.deepEqual(A.fromUser([{ t: 1, v: 50 }], "master", 100, 1000), [{ t: 100, v: 0.5 }]);
  assert.deepEqual(A.fromUser([{ t: 1, v: -6 }], "ceiling", 100, 1000), [{ t: 100, v: -6 }]);
  assert.deepEqual(A.fromUser([{ t: 1, v: 150 }], "width", 100, 1000), [{ t: 100, v: 1.5 }]);
  assert.equal(A.describe("ceiling", -3, false), "-3.0 dB");
  assert.equal(A.describe("chorus", 0.4, false), "40%");
});

test("the worklet source carries the bus and runs the same maths", () => {
  const src = K.workletSource() as string;
  assert.ok(src.includes("function makeBus") && src.includes("function lane"));
  // The worklet module driven by a fake host must equal the player on the same lanes.
  const base = [sine(2000, 1.2), sine(2000, 1.2, 330)];
  const limit: Bus = { rate: 44100, ceilingDb: -3, chorus: 0.4, auto: { master: [{ t: 0, v: 1 }, { t: 1500, v: 0.6 }], width: [{ t: 0, v: 1.5 }] } };
  let Proc: any;
  new Function("registerProcessor", "AudioWorkletProcessor", src)((_: string, c: unknown) => { Proc = c; }, class { port = { postMessage() {}, onmessage: null }; });
  const proc = new Proc({ processorOptions: { base, tracks: [], from: 0, to: 2000, master: 1, limit } });
  const got: number[][] = [[], []];
  for (let i = 0; i < 16; i++) {
    const outs = [[new Float32Array(128), new Float32Array(128)]];
    if (!proc.process([], outs)) break;
    outs[0].forEach((c, ch) => got[ch].push(...c));
  }
  const ref = K.mixTracks(base, [], 1, limit) as Chs;
  assert.deepEqual(got[0].slice(0, 2000), Array.from(ref[0]));
});

test("trackLevelsAt: each track's level at the playhead only, silent before it starts, after it ends, or when muted", () => {
  const base = [new Float32Array(44100)];
  const loud = { samples: [new Float32Array(4410).fill(0.5)], at: 1000 };
  const quiet = { samples: [new Float32Array(4410).fill(0.1)], at: 0, gain: 2 };
  const muted = { samples: [new Float32Array(4410).fill(0.9)], at: 0, muted: true };
  const tracks = [loud, quiet, muted];
  const [a, b, c] = K.trackLevelsAt(base, tracks, 1200, 441);
  assert.ok(Math.abs(a - 0.5) < 1e-6);
  assert.ok(Math.abs(b - 0.2) < 1e-6, "its gain counts");
  assert.equal(c, 0);
  assert.equal(K.trackLevelsAt(base, tracks, 0, 441)[0], 0, "before the track starts");
  assert.equal(K.trackLevelsAt(base, tracks, 9000, 441)[1], 0, "after it ends");
  assert.ok(Math.abs(K.trackLevelsAt(base, tracks, 1200, 441, 0.5)[0] - 0.25) < 1e-6, "the master counts");
});
