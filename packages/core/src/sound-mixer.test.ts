import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KMixer
import "../../../plugins/sound-editor/ui/mixer.js";

type Track = { samples: Float32Array[]; at: number; gain?: number; muted?: boolean; solo?: boolean; pan?: number };
const M = (globalThis as unknown as { KMixer: Record<string, (...a: unknown[]) => unknown> }).KMixer;
const f = (...v: number[]) => Float32Array.from(v);
const stereo = (l: number[], r: number[]) => [f(...l), f(...r)];
const mix = (base: Float32Array[], tracks: Track[]) => M.mixTracks(base, tracks) as Float32Array[];
const close = (a: Float32Array, b: number[]) => assert.deepEqual(Array.from(a).map((x) => Math.round(x * 1000) / 1000), b);

test("no heard track returns the base itself", () => {
  const base = [f(0.1, 0.2)];
  assert.equal(mix(base, []), base);
  assert.equal(mix(base, [{ samples: [f(1)], at: 0, muted: true }]), base);
});

test("a track is added at its start, with its gain, and the sound grows to fit it", () => {
  const out = mix([f(0.1, 0.1)], [{ samples: [f(0.2, 0.2, 0.2)], at: 1, gain: 0.5 }]);
  close(out[0], [0.1, 0.2, 0.1, 0.1]);
});

test("the sum is clipped at full scale", () => {
  close(mix([f(0.9)], [{ samples: [f(0.9)], at: 0 }])[0], [1]);
  close(mix([f(-0.9)], [{ samples: [f(-0.9)], at: 0 }])[0], [-1]);
});

test("solo hides the other tracks but not the base; a muted soloed track stays silent", () => {
  const a: Track = { samples: [f(0.1)], at: 0 }, b: Track = { samples: [f(0.2)], at: 0, solo: true };
  close(mix([f(0)], [a, b])[0], [0.2]);
  close(mix([f(0)], [a, { ...b, muted: true }])[0], [0.1]);
});

test("pan is a balance: the far side is turned down, centre and mono are untouched", () => {
  const t = (pan: number): Track => ({ samples: [f(0.5), f(0.5)], at: 0, pan });
  const left = mix(stereo([0], [0]), [t(-1)]);
  close(left[0], [0.5]); close(left[1], [0]);
  const half = mix(stereo([0], [0]), [t(0.5)]);
  close(half[0], [0.25]); close(half[1], [0.5]);
  close(mix(stereo([0], [0]), [t(0)])[1], [0.5]);
  close(mix([f(0)], [{ samples: [f(0.5)], at: 0, pan: 1 }])[0], [0.5]);
});

test("a mono track plays on both channels of a stereo sound", () => {
  const out = mix(stereo([0, 0], [0, 0]), [{ samples: [f(0.3, 0.3)], at: 0 }]);
  close(out[0], [0.3, 0.3]); close(out[1], [0.3, 0.3]);
});

test("mixRange of a block equals that block of the whole mix (what a worklet renders)", () => {
  const base = [f(0.1, 0.2, 0.3, 0.4, 0.5)];
  const tracks: Track[] = [{ samples: [f(0.1, 0.1, 0.1)], at: 3, gain: 2 }];
  const whole = mix(base, tracks)[0];
  const block = (M.mixRange(base, tracks, 2, 6) as Float32Array[])[0];
  assert.deepEqual(Array.from(block), Array.from(whole.subarray(2, 6)));
});

test("bad values fall back: negative start, NaN gain, pan out of range", () => {
  close(mix([f(0)], [{ samples: [f(0.5)], at: -4, gain: NaN }])[0], [0.5]);
  assert.equal(M.trackGain({ samples: [], at: 0, pan: 9 }, 0, 2), 0);
  assert.equal(M.trackGain({ samples: [], at: 0, pan: 9 }, 1, 2), 1);
  assert.equal(M.trackGain({ samples: [], at: 0, pan: -9 }, 1, 2), 0);
});
