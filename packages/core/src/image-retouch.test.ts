import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { cloneDab, healDisc, pickSource, spotHeal } from "../../../plugins/image-editor/ui/retouch.js";

/** A w*h opaque picture from f(x, y) -> grey level. */
function grey(w: number, h: number, f: (x: number, y: number) => number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}
const at = (d: Uint8ClampedArray, w: number, x: number, y: number) => d[(y * w + x) * 4]!;

test("cloneDab copies the source at the centre, fades at the rim and leaves the outside alone", () => {
  const dst = grey(21, 21, () => 0), src = grey(21, 21, () => 200);
  cloneDab(dst, src, 21, 21, 10, 10, 6, 0.5, 1);
  assert.equal(at(dst, 21, 10, 10), 200);
  const rim = at(dst, 21, 15, 10);
  assert.ok(rim > 0 && rim < 200, `rim ${rim}`);
  assert.equal(at(dst, 21, 17, 10), 0);
  assert.equal(at(dst, 21, 0, 0), 0);
  const half = grey(21, 21, () => 0);
  cloneDab(half, src, 21, 21, 10, 10, 6, 1, 0.5);
  assert.equal(at(half, 21, 10, 10), 100);
});

test("healDisc keeps the destination's light and takes the source's texture", () => {
  const W = 41;
  const dst = grey(W, W, () => 100);
  // The source is brighter overall (180) and has a diagonal ripple of +-10.
  const src = grey(W, W, (x, y) => 180 + (((x + y) % 4) - 1.5) * 6);
  healDisc(dst, src, W, W, 20, 20, 10);
  // Outside the disc: untouched.
  assert.equal(at(dst, W, 0, 0), 100);
  assert.equal(at(dst, W, 20, 31), 100);
  // Inside: about the destination's 100, not the source's 180, with the ripple kept (not flat).
  let min = 255, max = 0, sum = 0, n = 0;
  for (let y = 15; y <= 25; y++) for (let x = 15; x <= 25; x++) { const v = at(dst, W, x, y); min = Math.min(min, v); max = Math.max(max, v); sum += v; n++; }
  const mean = sum / n;
  assert.ok(Math.abs(mean - 100) < 6, `mean ${mean}`);
  assert.ok(max - min >= 6, `texture kept: ${min}..${max}`);
});

test("healDisc leaves the alpha alone and handles a disc at the patch edge", () => {
  const W = 20;
  const dst = grey(W, W, () => 60), src = grey(W, W, () => 90);
  for (let i = 3; i < dst.length; i += 4) dst[i] = 128;
  const n = healDisc(dst, src, W, W, 1, 1, 5);
  assert.ok(n > 0);
  assert.equal(dst[3], 128);
  assert.ok(Math.abs(at(dst, W, 1, 1) - 60) < 3);
});

test("healDisc with alpha on an opaque picture gives the same bytes as RGB-only", () => {
  const W = 41;
  const mk = () => grey(W, W, (x, y) => 100 + ((x * 3 + y) % 7));
  const src = grey(W, W, (x, y) => 180 + (((x + y) % 4) - 1.5) * 6);
  const a = mk(), b = mk();
  healDisc(a, src, W, W, 20, 20, 10);
  healDisc(b, src, W, W, 20, 20, 10, { alpha: true });
  assert.deepEqual(Array.from(b), Array.from(a));
});

test("healDisc with alpha fills a hole in a semi-transparent layer from the alpha around it", () => {
  const W = 41;
  const dst = grey(W, W, () => 100), src = grey(W, W, () => 100);
  for (let i = 3; i < dst.length; i += 4) { dst[i] = 128; src[i] = 128; }
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) if ((x - 20) ** 2 + (y - 20) ** 2 <= 16) dst[(y * W + x) * 4 + 3] = 0;
  healDisc(dst, src, W, W, 20, 20, 10, { alpha: true });
  assert.ok(Math.abs(dst[(20 * W + 20) * 4 + 3]! - 128) <= 1);
  assert.ok(Math.abs(at(dst, W, 20, 20) - 100) <= 1);
});

test("healDisc with alpha takes no hidden colour from transparent source pixels", () => {
  const W = 41;
  const dst = grey(W, W, () => 100), src = grey(W, W, () => 255);
  for (let i = 3; i < dst.length; i += 4) dst[i] = 255;
  for (let i = 3; i < src.length; i += 4) src[i] = 0; // fully transparent, bright hidden colour
  healDisc(dst, src, W, W, 20, 20, 10, { alpha: true });
  assert.equal(at(dst, W, 0, 0), 100);
  // The alpha level comes from the destination's rim; the colour is the destination's 100, not the source's hidden 255.
  assert.ok(Math.abs(dst[(20 * W + 20) * 4 + 3]! - 255) <= 1);
  assert.ok(Math.abs(at(dst, W, 20, 20) - 100) <= 2, `colour ${at(dst, W, 20, 20)}`);
});

test("spotHeal removes a dark dot from a smooth gradient and touches nothing far from it", () => {
  const W = 80, H = 60;
  const img = grey(W, H, (x, y) => 60 + x * 1.5 + y * 0.8);
  const clean = new Uint8ClampedArray(img);
  for (let y = 27; y <= 33; y++) for (let x = 37; x <= 43; x++) if ((x - 40) ** 2 + (y - 30) ** 2 <= 10) img.set([5, 5, 5, 255], (y * W + x) * 4);
  assert.ok(Math.abs(at(img, W, 40, 30) - at(clean, W, 40, 30)) > 80);
  const off = spotHeal(img, W, H, 40, 30, 6);
  assert.ok(off);
  assert.ok(Math.abs(at(img, W, 40, 30) - at(clean, W, 40, 30)) < 8, `centre ${at(img, W, 40, 30)} vs ${at(clean, W, 40, 30)}`);
  assert.equal(at(img, W, 2, 2), at(clean, W, 2, 2));
  assert.equal(at(img, W, 40, 50), at(clean, W, 40, 50));
});

test("spotHeal repeats a stripe pattern through the spot", () => {
  const W = 90, H = 60;
  const stripe = (x: number) => (Math.floor(x / 5) % 2 ? 200 : 80);
  const img = grey(W, H, stripe);
  const clean = new Uint8ClampedArray(img);
  for (let y = 26; y <= 34; y++) for (let x = 41; x <= 49; x++) if ((x - 45) ** 2 + (y - 30) ** 2 <= 16) img.set([20, 20, 20, 255], (y * W + x) * 4);
  assert.ok(spotHeal(img, W, H, 45, 30, 5));
  let wrong = 0;
  for (let y = 26; y <= 34; y++) for (let x = 41; x <= 49; x++) if (Math.abs(at(img, W, x, y) - at(clean, W, x, y)) > 40) wrong++;
  assert.ok(wrong <= 6, `${wrong} pixels far off`);
});

test("pickSource refuses a picture too small to hold a source", () => {
  const img = grey(10, 10, () => 100);
  assert.equal(pickSource(img, 10, 10, 5, 5, 6), null);
  assert.equal(spotHeal(img, 10, 10, 5, 5, 6), null);
});

import { healImage, healImageTool, type RetouchApi } from "./image-retouch-tools.js";
import type { PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import * as RT from "../../../plugins/image-editor/ui/retouch.js";

test("heal_image tool: heals spots, saves a new version, checks input", async () => {
  const api = RT as RetouchApi;
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, 80, 0, 0, 0, 60, 0, 0, 0, 0]);
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } } : undefined),
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: "new1" }; },
  };
  const img = grey(80, 60, (x, y) => 60 + x * 1.5 + y * 0.8);
  const clean = new Uint8ClampedArray(img);
  img.set([5, 5, 5, 255], (30 * 80 + 40) * 4);
  let out: Uint8ClampedArray | undefined;
  const codec: PixelCodec = { decode: async () => ({ data: new Uint8ClampedArray(img), width: 80, height: 60 }), encode: async (d) => { out = d; return new Uint8Array(4); } };
  const r = await healImage({ image: "a1", spots: [{ x: 40, y: 30, radius: 4 }, { x: 999, y: 1 }] }, io, api, codec);
  assert.deepEqual(r.assetIds, ["new1"]);
  assert.match(r.output, /Healed 1 of 2/);
  assert.ok(Math.abs(at(out!, 80, 40, 30) - at(clean, 80, 40, 30)) < 8);
  assert.equal(saved[0]!.meta.version, 2);
  assert.equal(saved[0]!.meta.spots, 1);
  assert.match((await healImage({ image: "a1", spots: [] }, io, api, codec)).output, /Give spots/);
  assert.match((await healImage({ image: "a1", spots: [{ x: 1, y: 1, radius: 9999 }] }, io, api, codec)).output, /radius from 1 to/);
  assert.match((await healImage({ image: "a1", spots: [{ x: "a", y: 1 }] }, io, api, codec)).output, /numbers/);
  assert.match((await healImage({ image: "zz", spots: [{ x: 1, y: 1 }] }, io, api, codec)).output, /No picture/);
  assert.match((await healImage({ image: "a1", spots: [{ x: 1, y: 1 }] }, io, api, { decode: async () => undefined, encode: async () => undefined })).output, /sharp/);
  assert.equal(typeof healImageTool, "function");
});

test("healDisc with alpha fills a fully transparent hole from opaque surroundings", () => {
  const W = 41;
  const dst = grey(W, W, () => 120), src = grey(W, W, () => 120);
  for (let y = 15; y <= 25; y++) for (let x = 15; x <= 25; x++) if ((x - 20) ** 2 + (y - 20) ** 2 <= 25) dst.set([200, 200, 200, 0], (y * W + x) * 4);
  assert.ok(healDisc(dst, src, W, W, 20, 20, 8, { alpha: true }) > 0);
  assert.equal(dst[(20 * W + 20) * 4 + 3], 255);
  assert.ok(Math.abs(at(dst, W, 20, 20) - 120) < 8, `centre colour ${at(dst, W, 20, 20)}`);
  assert.equal(dst[3], 255);
});

test("spotHeal with alpha fills a transparent hole surrounded by opaque pixels", () => {
  const W = 80, H = 60;
  const img = grey(W, H, () => 90);
  for (let y = 27; y <= 33; y++) for (let x = 37; x <= 43; x++) if ((x - 40) ** 2 + (y - 30) ** 2 <= 10) img.set([200, 200, 200, 0], (y * W + x) * 4);
  assert.ok(spotHeal(img, W, H, 40, 30, 6, { alpha: true }));
  assert.equal(img[(30 * W + 40) * 4 + 3], 255);
  assert.ok(Math.abs(at(img, W, 40, 30) - 90) < 8, `centre colour ${at(img, W, 40, 30)}`);
});
