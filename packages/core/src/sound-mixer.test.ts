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

const tracks: Track[] = [
  { samples: [f(0.3, -0.2, 0.9, 0.9, 0.1), f(0.1, 0.1, 0.1, 0.1, 0.1)], at: 2, gain: 0.8, pan: -0.5 },
  { samples: [f(0.4, 0.4, 0.4)], at: 0, gain: 1.5, solo: true },
  { samples: [f(0.9)], at: 1, muted: true },
];
const base = stereo([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], [0, 0, 0, 0, 0, 0, 0, 0.1]);
const join = (blocks: Float32Array[][]) => base.map((_, ch) => Float32Array.from(blocks.flatMap((b) => Array.from(b[ch]))));

test("the block reader gives the same samples as the whole mix, in any block size", () => {
  const whole = M.mixRange(base, tracks, 0, 10) as Float32Array[];
  for (const size of [1, 3, 4, 128]) {
    const p = M.player(base, tracks, 0, 10) as { render(n: number): Float32Array[] | null };
    const blocks: Float32Array[][] = [];
    for (let b = p.render(size); b; b = p.render(size)) blocks.push(b);
    assert.deepEqual(join(blocks), whole);
  }
});

test("the worklet module renders what the mixer renders (driven by a fake worklet host, no clock)", () => {
  let Processor: new (o: unknown) => { process(i: unknown, o: Float32Array[][]): boolean; port: { onmessage: ((e: unknown) => void) | null } } | undefined;
  let name = "";
  class FakeBase { port: { onmessage: ((e: unknown) => void) | null; postMessage(m: unknown): void } = { onmessage: null, postMessage: (m) => { posted.push(m); } }; }
  const posted: unknown[] = [];
  new Function("registerProcessor", "AudioWorkletProcessor", (M.workletSource as () => string)())(
    (n: string, c: typeof Processor) => { name = n; Processor = c; }, FakeBase);
  assert.equal(name, (M as unknown as { WORKLET_NAME: string }).WORKLET_NAME);
  const node = new Processor!({ processorOptions: { base, tracks, from: 0, to: 10 } });
  const got: Float32Array[][] = [];
  let alive = true;
  while (alive) {
    const out = [new Float32Array(4), new Float32Array(4)];
    alive = node.process([], [out] as never);
    if (alive) got.push(out.map((c) => c.slice()));
    else break;
  }
  // Blocks are 4 long and the mix 10, so the last block is shorter than the host's: the worklet pads nothing, so
  // compare the first 10 samples only.
  const all = join(got).map((c) => c.slice(0, 10));
  assert.deepEqual(all, M.mixRange(base, tracks, 0, 10));
  assert.deepEqual(posted, [{ ended: true }]);
});
