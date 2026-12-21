import { test } from "node:test";
import assert from "node:assert/strict";
import { makeSeamless, packOrm, sobelNormal } from "./texture-tools.js";

function rgba(w: number, h: number, f: (x: number, y: number) => number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}

test("makeSeamless: opposite edges are as close as neighbours, for a ramp that had a hard seam", () => {
  const w = 8, h = 8;
  const src = rgba(w, h, (x, y) => x * 30 + y * 5);
  const out = makeSeamless(src, w, h, 0.25);
  assert.equal(out.length, src.length);
  const px = (x: number, y: number) => out[(y * w + x) * 4]!;
  let seam = 0, inside = 0, vSeam = 0, vInside = 0;
  for (let i = 0; i < 8; i++) {
    seam = Math.max(seam, Math.abs(px(7, i) - px(0, i)));
    inside = Math.max(inside, Math.abs(px(3, i) - px(4, i)));
    vSeam = Math.max(vSeam, Math.abs(px(i, 7) - px(i, 0)));
    vInside = Math.max(vInside, Math.abs(px(i, 3) - px(i, 4)));
  }
  assert.ok(seam <= 40, `seam ${seam}`);
  assert.ok(vSeam <= 40, `vSeam ${vSeam}`);
  assert.ok(src[0]! === 0 && src[7 * 4]! === 210, "the source ramp really had a seam of 210");
  assert.ok(inside <= 40 && vInside <= 40);
});

test("makeSeamless: a flat picture stays flat, bad blend is clamped, tiny pictures are copied", () => {
  const flat = rgba(4, 4, () => 77);
  assert.deepEqual([...makeSeamless(flat, 4, 4, 9)], [...flat]);
  assert.deepEqual([...makeSeamless(flat, 4, 4, -1)], [...flat]);
  assert.equal(makeSeamless(new Uint8ClampedArray(4), 1, 1).length, 4);
});

test("sobelNormal: flat height gives (128,128,255) in both conventions", () => {
  const out = sobelNormal(rgba(4, 4, () => 90), 4, 4, 2);
  for (let i = 0; i < 16; i++) assert.deepEqual([...out.subarray(i * 4, i * 4 + 4)], [128, 128, 255, 255]);
  const dx = sobelNormal(rgba(4, 4, () => 90), 4, 4, 2, "directx");
  assert.deepEqual([...dx.subarray(0, 4)], [128, 128, 255, 255]);
});

test("sobelNormal: a slope tilts the normal, directx flips green only, strength 0 is flat", () => {
  const w = 8, h = 8;
  const rampX = rgba(w, h, (x) => x * 20), rampY = rgba(w, h, (_x, y) => y * 20);
  const at = (a: Uint8ClampedArray, x: number, y: number) => [...a.subarray((y * w + x) * 4, (y * w + x) * 4 + 3)];
  const nx = at(sobelNormal(rampX, w, h, 1), 4, 4);
  assert.ok(nx[0]! < 128 && nx[1] === 128 && nx[2]! < 255, `rising to the right tilts left: ${nx}`);
  const gl = at(sobelNormal(rampY, w, h, 1, "opengl"), 4, 4), dxy = at(sobelNormal(rampY, w, h, 1, "directx"), 4, 4);
  assert.equal(gl[0], 128);
  assert.ok(gl[1]! > 128 && dxy[1]! < 128);
  assert.ok(Math.abs((gl[1]! - 128) - (128 - dxy[1]!)) <= 1);
  assert.deepEqual(at(sobelNormal(rampX, w, h, 0), 4, 4), [128, 128, 255]);
});

test("packOrm: R=AO, G=roughness, B=metallic; missing maps default; sizes mismatch by nearest resize", () => {
  const ao = new Uint8ClampedArray(16).fill(10), rough = new Uint8ClampedArray(16).fill(20), metal = new Uint8ClampedArray(16).fill(30);
  const out = packOrm(ao, rough, metal, 4, 4);
  assert.deepEqual([...out.subarray(0, 4)], [10, 20, 30, 255]);
  assert.deepEqual([...out.subarray(60, 64)], [10, 20, 30, 255]);
  assert.deepEqual([...packOrm(undefined, undefined, undefined, 2, 2).subarray(0, 4)], [255, 255, 0, 255]);
  // a 2x2 roughness map stretched to 4x4: left half 0, right half 200
  const small = { data: new Uint8ClampedArray([0, 200, 0, 200]), width: 2, height: 2 };
  const big = packOrm(ao, small, metal, 4, 4);
  assert.equal(big[1], 0);
  assert.equal(big[1 + 4 * 1], 0);
  assert.equal(big[1 + 4 * 2], 200);
  assert.equal(big[1 + 4 * 3], 200);
  assert.equal(big.length, 64);
});
