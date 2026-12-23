import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KDuck
import "../../../plugins/video-editor/ui/duck.js";

const K = (globalThis as unknown as { KDuck: { envelope: (c: Float32Array[], r: number) => Float32Array; waveBars: (e: Float32Array, a: number, b: number, n: number, v?: number) => number[]; gainFromLine: (up: number) => number } }).KDuck;

test("a clip's waveform bars follow its stretch of the sound and its volume", () => {
  // One second of silence, then one second at full level.
  const env = K.envelope([Float32Array.from({ length: 2000 }, (_, i) => (i < 1000 ? 0 : 0.5))], 1000);
  assert.deepEqual(K.waveBars(env, 0, 2, 2).map((v) => Math.round(v * 100)), [0, 87]);
  assert.ok(K.waveBars(env, 1, 2, 1, 0.5)[0]! < K.waveBars(env, 1, 2, 1)[0]!);
  assert.deepEqual(K.waveBars(env, 0, 2, 0), []);
});

test("the gain line: bottom is silent, the middle sticks to 100%, the top is 200%", () => {
  assert.deepEqual([-1, 0, 0.26, 0.47, 0.53, 0.8, 3].map(K.gainFromLine), [0, 0, 0.5, 1, 1, 1.6, 2]);
});
