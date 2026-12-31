/* eslint-disable @typescript-eslint/no-explicit-any -- the editor scripts are plain browser files with no types */
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { applyFx } from "../../../plugins/image-editor/ui/effects.js";
// @ts-expect-error plain browser JS, no types
import { serve } from "../../../plugins/image-editor/ui/effects-worker.js";
// @ts-expect-error plain browser JS, no types
import { createFx } from "../../../plugins/image-editor/ui/effects-client.js";

/** A w*h opaque picture filled by `f(x, y)` (grey level). */
function grey(w: number, h: number, f: (x: number, y: number) => number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}

/** A fake worker: `postMessage` hands the message to `serve`'s `onmessage`, and `serve`'s `postMessage` calls `onmessage`. Both ways are deferred, like a real worker's queue. */
function fakeWorker(apply: any = applyFx) {
  const scope: any = { postMessage: (m: any) => queueMicrotask(() => w.onmessage?.({ data: m })) };
  const w: any = {
    onmessage: null as ((e: any) => void) | null,
    onerror: null as ((e: any) => void) | null,
    terminated: false,
    postMessage: (m: any, transfer?: any[]) => {
      // A transferred buffer is detached, like a real worker: the caller must not use it after this.
      for (const b of transfer ?? []) b.detach?.();
      queueMicrotask(() => scope.onmessage?.({ data: m }));
    },
    terminate: () => { w.terminated = true; },
  };
  serve(scope, apply);
  return w;
}

test("worker: same bytes as the direct call, progress reported", async () => {
  const w = 24, h = 24;
  const src = grey(w, h, (x) => (x < 12 ? 0 : 255));
  const direct = Uint8ClampedArray.from(src);
  applyFx(direct, w, h, { kind: "vignette", amount: 100, size: 20, feather: 60, roundness: 0 });
  const runFx = createFx({ start: () => fakeWorker(), idleMs: 1_000 });
  const seen: number[] = [];
  const out = await runFx(w, h, { kind: "vignette", amount: 100, size: 20, feather: 60, roundness: 0 }, Uint8ClampedArray.from(src), { onProgress: (p: number) => seen.push(p) });
  assert.deepEqual([...out], [...direct]);
  assert.ok(seen.includes(0) && seen.includes(1), "progress 0 then 1");
});

test("worker: a newer job cancels the older one", async () => {
  const w = 16, h = 16;
  const src = grey(w, h, () => 128);
  const direct = Uint8ClampedArray.from(src);
  applyFx(direct, w, h, { kind: "grain", amount: 50, size: 1, colour: 0, seed: 1 });
  const runFx = createFx({ start: () => fakeWorker(), idleMs: 1_000 });
  const first = runFx(w, h, { kind: "grain", amount: 50, size: 1, colour: 0, seed: 1 }, Uint8ClampedArray.from(src));
  const second = runFx(w, h, { kind: "grain", amount: 50, size: 1, colour: 0, seed: 1 }, Uint8ClampedArray.from(src));
  await assert.rejects(first, (e: any) => e.code === "cancelled");
  assert.deepEqual([...await second], [...direct]);
});

test("worker: an error inside the effect comes back", async () => {
  const w = 8, h = 8;
  const src = grey(w, h, () => 128);
  const runFx = createFx({ start: () => fakeWorker(() => { throw new Error("boom"); }), idleMs: 1_000 });
  await assert.rejects(runFx(w, h, { kind: "vignette", amount: 100, size: 20, feather: 60, roundness: 0 }, Uint8ClampedArray.from(src)), (e: any) => e.message === "boom");
});

test("fallback: no worker runs the effect on the page", async () => {
  const w = 24, h = 24;
  const src = grey(w, h, (x) => (x < 12 ? 0 : 255));
  const direct = Uint8ClampedArray.from(src);
  applyFx(direct, w, h, { kind: "vignette", amount: 100, size: 20, feather: 60, roundness: 0 });
  const runFx = createFx({ start: () => { throw new Error("no worker"); }, idleMs: 1_000 });
  const out = await runFx(w, h, { kind: "vignette", amount: 100, size: 20, feather: 60, roundness: 0 }, Uint8ClampedArray.from(src));
  assert.deepEqual([...out], [...direct]);
});
