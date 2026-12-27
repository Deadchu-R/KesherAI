import { test } from "node:test";
import assert from "node:assert/strict";
import { FX_KINDS, applyFx, applyFxAsync, defaultFx } from "./effects.js";
import { runJob } from "./effects-worker.js";

const W = 24, H = 18;
function picture() {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) d.set([(i * 7) % 256, (i * 13) % 256, (i * 29) % 256, 255 - (i % 5) * 20], i * 4);
  return d;
}
const mask = new Uint8Array(W * H).map((_, i) => (i * 11) % 256);

for (const kind of FX_KINDS) {
  test(`worker job and main path give identical bytes: ${kind}`, async () => {
    const fx = defaultFx(kind);
    const a = picture();
    applyFx(a, W, H, fx, { mask, scale: 1 });
    const r = runJob({ buffer: picture().buffer, w: W, h: H, fx, scale: 1, mask: mask.slice().buffer });
    assert.deepEqual(new Uint8ClampedArray(r.buffer), a);
    const b = picture();
    assert.equal(await applyFxAsync(b, W, H, fx, { mask, scale: 1 }), true); // no Worker in node: the fallback
    assert.deepEqual(b, a);
  });
}
