import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { boxMean, guidedFilter, refineEdge, decontaminate, MAX_RADIUS, previewPlan, PREVIEW_SIDE, restoreBrush } from "../../../plugins/image-editor/ui/refine.js";

const W = 60, H = 20;
/** A red object left of x = 30 on blue; the cut-out's alpha is a wide soft ramp from x = 26 (1) to x = 34 (0), and the colour in the ramp is the blend. */
function softCutout(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const real = x < 30 ? 1 : 0; // the true object
    const a = Math.min(1, Math.max(0, (34 - x) / 8));
    d.set([200 * real, 0, 200 * (1 - real), Math.round(a * 255)], (y * W + x) * 4);
  }
  return d;
}
const alphaAt = (d: Uint8ClampedArray, x: number, y = 10) => d[(y * W + x) * 4 + 3]!;
const ramp = (d: Uint8ClampedArray) => { let n = 0; for (let x = 0; x < W; x++) if (alphaAt(d, x) > 25 && alphaAt(d, x) < 230) n++; return n; };
const half = (d: Uint8ClampedArray) => { for (let x = 0; x < W; x++) if (alphaAt(d, x) < 128) return x; return W; };

test("boxMean averages a window and handles the edges", () => {
  const src = new Float32Array([0, 0, 3, 0, 0, 0, 0, 0, 0]);
  const m = boxMean(src, 3, 3, 1);
  assert.ok(Math.abs(m[1]! - 3 / 6) < 1e-6, "top middle: 6 pixels in its window");
  assert.ok(Math.abs(m[4]! - 3 / 9) < 1e-6);
  const flat = boxMean(new Float32Array(25).fill(0.4), 5, 5, 2);
  assert.ok(flat.every((v) => Math.abs(v - 0.4) < 1e-6));
});

test("guidedFilter follows the guide's edge, not the soft ramp", () => {
  const n = W * H, guide = new Float32Array(n), p = new Float32Array(n);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { guide[y * W + x] = x < 30 ? 0.8 : 0.1; p[y * W + x] = Math.min(1, Math.max(0, (34 - x) / 8)); }
  const q = guidedFilter(guide, p, W, H, 8, 0.001);
  const at = (x: number) => q[10 * W + x]!;
  assert.ok(at(27) > 0.8 && at(33) < 0.25, "solid inside, clear outside");
  assert.ok(at(29) - at(30) > 0.5, "the drop sits on the picture's edge (x = 30), not in the middle of the ramp");
});

test("refineEdge snaps a soft cut-out to the real edge and cleans the rim colour", () => {
  const d = softCutout();
  const before = ramp(d);
  const changed = refineEdge(d, W, H, { radius: 10, detail: 1, contrast: 0.5 });
  assert.ok(changed > 0);
  assert.ok(ramp(d) < before / 2, `ramp ${ramp(d)} vs ${before}`);
  assert.ok(Math.abs(half(d) - 30) <= 2, `half-way at ${half(d)}`);
  // no blue left in the part that stays visible
  for (let x = 0; x < 30; x++) if (alphaAt(d, x) > 25) assert.ok(d[(10 * W + x) * 4 + 2]! < 30, `blue at ${x}`);
});

test("shift takes the edge in or lets it out", () => {
  const inward = softCutout(), outward = softCutout(), plain = softCutout();
  refineEdge(plain, W, H, { radius: 10, detail: 1, contrast: 0.5 });
  refineEdge(inward, W, H, { radius: 10, detail: 1, contrast: 0.5, shift: -0.6 });
  refineEdge(outward, W, H, { radius: 10, detail: 1, contrast: 0.5, shift: 0.6 });
  assert.ok(half(inward) <= half(plain) && half(outward) >= half(plain));
  assert.ok(half(outward) - half(inward) >= 1);
});

test("a fully opaque or fully clear picture is left alone, and bad numbers fall back", () => {
  const solid = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) solid.set([10, 20, 30, 255], i * 4);
  const copy = new Uint8ClampedArray(solid);
  assert.equal(refineEdge(solid, W, H, {}), 0);
  assert.deepEqual(solid, copy);
  const d = softCutout();
  assert.doesNotThrow(() => refineEdge(d, W, H, { radius: "x", detail: NaN, shift: 99, contrast: -4 }));
  assert.ok(MAX_RADIUS >= 16);
});

test("decontaminate only recolours the not-solid pixels", () => {
  const d = new Uint8ClampedArray(5 * 1 * 4);
  d.set([200, 0, 0, 255, 200, 0, 0, 255, 10, 10, 200, 128, 0, 0, 255, 0, 0, 0, 255, 0], 0);
  const alpha = new Float32Array([1, 1, 0.5, 0, 0]);
  const n = decontaminate(d, 5, 1, alpha, 2);
  assert.ok(n > 0);
  assert.deepEqual([d[0], d[1], d[2]], [200, 0, 0]);
  assert.deepEqual([d[8], d[9], d[10]], [200, 0, 0], "the half-clear pixel took the solid red");
});

import { refineEdge as refineEdgeTool_, refineEdgeTool, type RefineApi } from "./image-refine-tools.js";
import type { PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import * as RF from "../../../plugins/image-editor/ui/refine.js";

test("refine_edge tool: refines, saves a new version, checks input", async () => {
  const api = RF as RefineApi;
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, 60, 0, 0, 0, 20, 0, 0, 0, 0]);
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } } : undefined),
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: "new1" }; },
  };
  let out: Uint8ClampedArray | undefined;
  const codec: PixelCodec = { decode: async () => ({ data: softCutout(), width: W, height: H }), encode: async (d) => { out = d; return new Uint8Array(4); } };
  const r = await refineEdgeTool_({ image: "a1", radius: 10, detail: 1, contrast: 0.5 }, io as never, api, codec);
  assert.deepEqual(r.assetIds, ["new1"]);
  assert.ok(Math.abs(half(out!) - 30) <= 2);
  assert.equal(saved[0]!.meta.version, 2);
  const bad = async (i: Record<string, unknown>) => (await refineEdgeTool_({ image: "a1", ...i }, io as never, api, codec)).output;
  assert.match(await bad({ radius: 999 }), /radius is a number from 1 to/);
  assert.match(await bad({ shift: "a" }), /shift is a number/);
  assert.match((await refineEdgeTool_({ image: "zz" }, io as never, api, codec)).output, /No picture/);
  const solid: PixelCodec = { decode: async () => ({ data: new Uint8ClampedArray(W * H * 4).fill(255), width: W, height: H }), encode: async () => new Uint8Array(1) };
  assert.match((await refineEdgeTool_({ image: "a1" }, io as never, api, solid)).output, /Nothing changed/);
  assert.match((await refineEdgeTool_({ image: "a1" }, io as never, api, { decode: async () => undefined, encode: async () => undefined })).output, /sharp/);
  assert.equal(typeof refineEdgeTool, "function");
});

test("previewPlan: a small copy with the range scaled down, a small layer is left alone", () => {
  const big = previewPlan(1280, 640, { radius: 16, shift: 0.2 });
  assert.deepEqual([big.w, big.h, big.k], [PREVIEW_SIDE, PREVIEW_SIDE / 2, 0.25]);
  assert.equal(big.options.radius, 4);
  assert.equal(big.options.shift, 0.2);
  const tiny = previewPlan(100, 50, { radius: 10 });
  assert.deepEqual([tiny.w, tiny.h, tiny.k, tiny.options.radius], [100, 50, 1, 10]);
  assert.equal(previewPlan(5000, 100, { radius: 1 }).options.radius, 1); // never below 1
  assert.equal(previewPlan(5000, 5000, {}).options.radius >= 1, true);
  assert.equal(previewPlan(4000, 10, { radius: 999 }).options.radius, Math.round(MAX_RADIUS * 0.08) || 1);
  assert.ok(previewPlan(9999, 3, {}).h >= 1);
  assert.throws(() => previewPlan(0, 10));
});

test("previewPlan: refining the small copy still finds the soft edge", () => {
  const d = softCutout();
  const p = previewPlan(W, H, { radius: 6 }, 30); // half size
  assert.deepEqual([p.w, p.h], [30, 10]);
  const small = new Uint8ClampedArray(p.w * p.h * 4);
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) small.set(d.subarray(((y * 2) * W + x * 2) * 4, ((y * 2) * W + x * 2) * 4 + 4), (y * p.w + x) * 4);
  assert.ok(refineEdge(small, p.w, p.h, p.options) > 0);
});

// ---------- refine brush: paint where the edge is refined ----------
import { brushCoverage, refineBrush } from "../../../plugins/image-editor/ui/refine.js";

test("brushCoverage: full inside, fading rim, nothing outside, clipped to the layer", () => {
  const b = brushCoverage(100, 100, [{ x: 50, y: 50 }], 10, 0.5)!;
  const at = (x: number, y: number) => b.cov[(y - b.y0) * b.w + (x - b.x0)]!;
  assert.equal(at(50, 50), 1);
  assert.ok(at(57, 50) > 0 && at(57, 50) < 1, "on the rim");
  assert.equal(b.x0, 40);
  assert.ok(b.x0 + b.w <= 62 && b.y0 + b.h <= 62);
  const edge = brushCoverage(100, 100, [{ x: 2, y: 2 }], 10)!;
  assert.equal(edge.x0, 0);
  assert.equal(brushCoverage(100, 100, [{ x: 500, y: 500 }], 10), null, "off the layer");
  assert.equal(brushCoverage(100, 100, [], 10), null);
  const line = brushCoverage(100, 100, [{ x: 20, y: 50 }, { x: 80, y: 50 }], 5, 1)!;
  assert.equal(line.cov[(50 - line.y0) * line.w + (50 - line.x0)], 1, "the line between two points is covered");
});

test("refineBrush changes the edge only under the brush and leaves the base alone", () => {
  const base = softCutout();
  const copy = base.slice();
  // Brush over the left half of the picture's rows near the edge only (x 20-40, rows 0-9).
  const r = refineBrush(base, W, H, [{ x: 30, y: 4 }], { size: 20, hardness: 1, radius: 6, detail: 1 })!;
  assert.deepEqual(base, copy, "the base is not changed");
  assert.ok(r.changed > 0);
  // Inside the brush the ramp is narrower than before; far away from it nothing differs.
  const out = base.slice();
  for (let y = 0; y < r.h; y++) out.set(r.data.subarray(y * r.w * 4, (y + 1) * r.w * 4), ((r.y0 + y) * W + r.x0) * 4);
  assert.ok(ramp(out) <= ramp(base), "the soft band got narrower");
  assert.deepEqual(out.subarray(((H - 1) * W) * 4, H * W * 4), base.subarray(((H - 1) * W) * 4, H * W * 4), "the bottom row is outside the brush");
  assert.ok(alphaAt(out, 20, 4) === alphaAt(base, 20, 4), "left of the brush box is the same");
});

test("refineBrush: a longer stroke over the same place gives the same result (no double hardening)", () => {
  const base = softCutout();
  const once = refineBrush(base, W, H, [{ x: 30, y: 10 }], { size: 30, hardness: 1 })!;
  const twice = refineBrush(base, W, H, [{ x: 30, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 10 }], { size: 30, hardness: 1 })!;
  assert.deepEqual(once.data, twice.data);
  assert.equal(refineBrush(base, W, H, [], {}), null);
});

test("refine_edge tool with a brush: only the stroke's place changes; bad strokes are told", async () => {
  const api = RF as RefineApi;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, 60, 0, 0, 0, 20, 0, 0, 0, 0]);
  const io = { load: async () => ({ data: png, mimeType: "image/png" }), save: async () => ({ id: "n2" }) };
  const orig = softCutout();
  let out: Uint8ClampedArray | undefined;
  const codec: PixelCodec = { decode: async () => ({ data: softCutout(), width: W, height: H }), encode: async (d) => { out = d; return new Uint8Array(4); } };
  const r = await refineEdgeTool_({ image: "a1", detail: 1, brush: { points: [[30, 4]], size: 16, hardness: 1 } }, io as never, api, codec);
  assert.deepEqual(r.assetIds, ["n2"]);
  assert.ok(out && alphaAt(out, 30, 19) === alphaAt(orig, 30, 19), "a row far from the stroke is untouched");
  assert.ok(out && ramp(out) < ramp(orig), "the band got narrower at the stroke");
  const bad = async (brush: unknown) => (await refineEdgeTool_({ image: "a1", brush }, io as never, api, codec)).output;
  assert.match(await bad({ points: [] }), /brush.points/);
  assert.match(await bad({ points: [["x", 1]] }), /\[x, y\]/);
  assert.match(await bad({ points: [[1, 1]], size: 5000 }), /size/);
  assert.match(await bad({ points: [[1, 1]], hardness: 3 }), /hardness/);
  assert.match(await bad({ points: [[900, 900]] }), /outside/);
  assert.match((await refineEdgeTool_({ image: "a1", brush: { points: [[1, 1]] } }, io as never, { MAX_RADIUS: 64, refineEdge: api.refineEdge }, codec)).output, /not available/);
});

test("restore paints the layer back only under the stroke", () => {
  const w = 20, h = 10, original = new Uint8ClampedArray(w * h * 4).fill(200), base = new Uint8ClampedArray(w * h * 4).fill(40);
  const r = restoreBrush(base, original, w, h, [{ x: 5, y: 5 }], { size: 4, hardness: 1 })!;
  assert.equal(r.data[((5 - r.y0) * r.w + (5 - r.x0)) * 4], 200);
  assert.equal(r.data[0], 40, "a corner of the box, outside the round brush, keeps the layer");
  assert.ok(r.changed > 0 && r.changed < r.w * r.h);
  assert.equal(restoreBrush(base, original, w, h, []), null);
});

// @ts-expect-error plain browser JS, no types
import { refineSelection } from "../../../plugins/image-editor/ui/refine.js";

/** A grey picture (w*h RGBA): `left` brightness for x < edge, `right` from there on. */
function greyPicture(w: number, h: number, edge: number, left: number, right: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = i % w < edge ? left : right; d.set([v, v, v, 255], i * 4); }
  return d;
}
/** A hard 0/255 mask: a filled rectangle x0..x1-1, y0..y1-1. */
function rectMask(w: number, h: number, x0: number, x1: number, y0 = 0, y1 = h): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 255;
  return m;
}

test("refineSelection: a hard square on a flat picture keeps its size, solid centre and clear corners", () => {
  const w = 40, h = 40, pic = greyPicture(w, h, 0, 120, 120), mask = rectMask(w, h, 10, 30, 10, 30);
  const out = refineSelection(mask, pic, w, h, { radius: 2 });
  assert.equal(out.length, w * h);
  assert.ok(out instanceof Uint8Array);
  assert.equal(out[20 * w + 20], 255);
  assert.equal(out[0], 0);
  assert.equal(mask[20 * w + 20], 255, "the input is not changed");
});

test("refineSelection: along a real picture edge the mask follows the edge", () => {
  const w = 40, h = 16, pic = greyPicture(w, h, 25, 220, 20), y = 8;
  const at = (m: Uint8Array, x: number) => m[y * w + x]!;
  const cut = (m: Uint8Array) => { for (let x = 0; x < w; x++) if (at(m, x) < 128) return x; return w; };
  const o = { radius: 8, detail: 1, contrast: 1 };
  const grown = refineSelection(rectMask(w, h, 0, 30), pic, w, h, o); // selection 5 px past the real edge
  assert.ok(at(grown, 2) > 240 && at(grown, 38) < 15);
  assert.ok(Math.abs(cut(grown) - 25) < 5, `cut at ${cut(grown)}`);
});

test("refineSelection: an empty or full mask comes back unchanged (as a copy)", () => {
  const w = 12, h = 12, pic = greyPicture(w, h, 6, 255, 0);
  for (const v of [0, 255]) {
    const mask = new Uint8Array(w * h).fill(v);
    const out = refineSelection(mask, pic, w, h, { shift: -1, contrast: 1 });
    assert.deepEqual(out, mask);
    assert.notEqual(out, mask);
  }
});

test("refineSelection: options out of range are clamped like refineEdge, bad numbers fall back", () => {
  const w = 30, h = 12, pic = greyPicture(w, h, 15, 200, 30), mask = rectMask(w, h, 0, 18);
  assert.deepEqual(
    refineSelection(mask, pic, w, h, { radius: 9999, detail: 5, shift: 9, contrast: -3 }),
    refineSelection(mask, pic, w, h, { radius: MAX_RADIUS, detail: 1, shift: 1, contrast: 0 }));
  assert.deepEqual(
    refineSelection(mask, pic, w, h, { radius: "x", detail: NaN, shift: undefined }),
    refineSelection(mask, pic, w, h, {}));
});
