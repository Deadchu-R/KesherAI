import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { maskToGray, refineMask, marchingSquares } from "../../../plugins/image-editor/ui/sel-mask.js";

const W = 20, H = 20;
function square(): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) m[y * W + x] = 1;
  return m;
}

test("maskToGray: hard is 0/255, feather makes in-between values", () => {
  const hard = maskToGray(square(), W, H, 0);
  assert.equal(hard[10 * W + 10], 255);
  assert.equal(hard[0], 0);
  const soft = maskToGray(square(), W, H, 3);
  const edge = soft[10 * W + 5];
  assert.ok(edge > 0 && edge < 255);
  assert.equal(soft[10 * W + 10], 255);
});

test("refineMask: the edge snaps to the picture's edge", () => {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { const x = i % W; const v = x < 10 ? 255 : 0; rgba.set([v, v, v, 255], i * 4); }
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < 12; x++) m[y * W + x] = 1; // two pixels too wide
  const q = refineMask(maskToGray(m, W, H, 1), rgba, W, H, 3, 1e-4);
  assert.ok(q[10 * W + 11] < 128, "outside the picture's edge is dropped");
  assert.ok(q[10 * W + 4] > 200);
});

test("marchingSquares: a square gives a closed outline of about its perimeter", () => {
  const segs = marchingSquares(maskToGray(square(), W, H, 0), W, H);
  assert.ok(segs.length >= 20);
  const len = segs.reduce((s: number, g: number[]) => s + Math.hypot(g[2] - g[0], g[3] - g[1]), 0);
  assert.ok(len > 30 && len < 50, `perimeter ${len}`);
  assert.equal(marchingSquares(new Uint8ClampedArray(W * H), W, H).length, 0);
});
