import { test } from "node:test";
import assert from "node:assert/strict";
import { healDisc } from "../ui/retouch.js";

/** A w*w picture with the same grey and alpha everywhere. */
function flat(w, grey, alpha) {
  const d = new Uint8ClampedArray(w * w * 4);
  for (let i = 0; i < w * w; i++) d.set([grey, grey, grey, alpha], i * 4);
  return d;
}

test("healDisc blends alpha on a half-transparent patch", () => {
  const W = 24;
  const dst = flat(W, 60, 128), src = flat(W, 90, 255);
  assert.ok(healDisc(dst, src, W, W, 12, 12, 6) > 0);
  const a = dst[(12 * W + 12) * 4 + 3];
  assert.ok(Math.abs(a - 128) <= 2, `alpha ${a}`);
  assert.equal(dst[3], 128); // outside the disc
});

test("healDisc never makes a transparent area opaque by itself", () => {
  const W = 24;
  const dst = flat(W, 60, 0), src = flat(W, 90, 0);
  healDisc(dst, src, W, W, 12, 12, 6);
  for (let i = 3; i < dst.length; i += 4) assert.equal(dst[i], 0);
});

test("healDisc keeps an opaque patch's alpha at 255", () => {
  const W = 24;
  const dst = flat(W, 60, 255), src = flat(W, 90, 255);
  healDisc(dst, src, W, W, 12, 12, 6);
  for (let i = 3; i < dst.length; i += 4) assert.equal(dst[i], 255);
});
