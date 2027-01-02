import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { freezeDab, liquifyDab, liquifyStrokes, reconstructDab, strokeDabs, MODES, startLiquifyPreview, previewLiquifyDab, commitLiquifyPreview } from "../../../plugins/image-editor/ui/liquify.js";

/** A w*h opaque picture from f(x, y) -> grey level. */
function grey(w: number, h: number, f: (x: number, y: number) => number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}
const at = (d: Uint8ClampedArray, w: number, x: number, y: number) => d[(y * w + x) * 4]!;

test("push drags the picture along and leaves the outside of the disc alone", () => {
  const W = 61;
  const d = grey(W, W, (x) => (x < 30 ? 0 : 255)); // a vertical edge at x = 30
  liquifyDab(d, W, W, 30, 30, 20, "push", 1, 8, 0); // push to the right
  assert.ok(at(d, W, 33, 30) < 128, "the edge moved right, so (33, 30) is now dark");
  assert.equal(at(d, W, 5, 30), 0);
  assert.equal(at(d, W, 55, 30), 255);
  assert.equal(at(d, W, 29, 2), 0, "outside the disc: untouched");
});

test("bloat swells a spot and pucker shrinks it, both about the centre", () => {
  const W = 61;
  const dot = () => grey(W, W, (x, y) => (Math.hypot(x - 30, y - 30) < 5 ? 255 : 0));
  const count = (d: Uint8ClampedArray) => { let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i]! > 127) n++; return n; };
  const a = dot(), b = dot();
  const before = count(a);
  liquifyDab(a, W, W, 30, 30, 22, "bloat", 1);
  liquifyDab(b, W, W, 30, 30, 22, "pucker", 1);
  assert.ok(count(a) > before * 1.5, `bloat ${count(a)} vs ${before}`);
  assert.ok(count(b) < before * 0.7, `pucker ${count(b)} vs ${before}`);
});

test("twirl turns the picture clockwise and keeps the centre", () => {
  const W = 61;
  const d = grey(W, W, (x, y) => (x > 30 && Math.abs(y - 30) < 3 ? 255 : 0)); // a bar to the right of the centre
  liquifyDab(d, W, W, 30, 30, 25, "twirl", 1);
  assert.equal(at(d, W, 30, 30), 0, "the centre does not move");
  let below = 0, above = 0;
  for (let x = 32; x < 50; x++) for (let y = 0; y < W; y++) if (at(d, W, x, y) > 127) { if (y > 30) below++; else above++; }
  assert.ok(below > above, `clockwise on screen: the bar's far end went down (${below} / ${above})`);
});

test("a transparent edge does not bleed colour and a bad mode or radius does nothing", () => {
  const W = 21;
  const d = new Uint8ClampedArray(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < 10; x++) d.set([200, 10, 10, 255], (y * W + x) * 4); // red left half, clear right half
  liquifyDab(d, W, W, 10, 10, 9, "push", 1, 4, 0);
  for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 0) assert.ok(Math.abs(d[i]! - 200) <= 1 && Math.abs(d[i + 1]! - 10) <= 1, "colour stays red, never darkened by clear pixels");
  const same = grey(9, 9, (x) => x * 10);
  const copy = new Uint8ClampedArray(same);
  assert.equal(liquifyDab(same, 9, 9, 4, 4, 3, "melt", 1), 0);
  assert.equal(liquifyDab(same, 9, 9, 4, 4, 0, "bloat", 1), 0);
  assert.deepEqual(same, copy);
  assert.deepEqual([...MODES], ["push", "bloat", "pucker", "twirl"]);
});

test("strokeDabs: a push walks the line with a step each, a held mode repeats at the start", () => {
  const p = strokeDabs({ mode: "push", x: 0, y: 0, toX: 40, toY: 0, radius: 20 });
  assert.ok(p.length >= 8 && p.length <= 400);
  assert.ok(Math.abs(p.reduce((s: number, d: { dx: number }) => s + d.dx, 0) - 40) < 1e-9, "the steps add up to the stroke");
  assert.deepEqual(strokeDabs({ mode: "push", x: 5, y: 5, radius: 10 }), [], "a push with no length does nothing");
  assert.equal(strokeDabs({ mode: "bloat", x: 5, y: 5, radius: 10, repeat: 3 }).length, 3);
  assert.equal(strokeDabs({ mode: "bloat", x: 5, y: 5, radius: 10, repeat: 99 }).length, 20);
});

test("liquifyStrokes runs every stroke and counts the dabs that changed pixels", () => {
  const W = 61;
  const d = grey(W, W, (x) => (x < 30 ? 0 : 255));
  const n = liquifyStrokes(d, W, W, [{ mode: "push", x: 20, y: 30, toX: 40, toY: 30, radius: 15, strength: 1 }, { mode: "nope", x: 1, y: 1, radius: 5 }]);
  assert.ok(n > 3);
  assert.ok(at(d, W, 34, 30) < 128);
});

import { liquifyImage, liquifyImageTool, type LiquifyApi } from "./image-liquify-tools.js";
import type { PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import * as LQ from "../../../plugins/image-editor/ui/liquify.js";

test("liquify_image tool: reshapes, saves a new version, checks input", async () => {
  const api = LQ as LiquifyApi;
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, 61, 0, 0, 0, 61, 0, 0, 0, 0]);
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } } : undefined),
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: "new1" }; },
  };
  let out: Uint8ClampedArray | undefined;
  const codec: PixelCodec = { decode: async () => ({ data: grey(61, 61, (x) => (x < 30 ? 0 : 255)), width: 61, height: 61 }), encode: async (d) => { out = d; return new Uint8Array(4); } };
  const r = await liquifyImage({ image: "a1", strokes: [{ mode: "push", x: 20, y: 30, toX: 40, toY: 30, radius: 15, strength: 1 }] }, io as never, api, codec);
  assert.deepEqual(r.assetIds, ["new1"]);
  assert.ok(at(out!, 61, 34, 30) < 128);
  assert.equal(saved[0]!.meta.version, 2);
  assert.equal(saved[0]!.meta.strokes, 1);
  const bad = async (strokes: unknown) => (await liquifyImage({ image: "a1", strokes }, io as never, api, codec)).output;
  assert.match(await bad([]), /Give strokes/);
  assert.match(await bad([{ mode: "melt", x: 1, y: 1, radius: 5 }]), /mode is one of/);
  assert.match(await bad([{ mode: "bloat", x: 1, y: 1, radius: 9999 }]), /radius from 1 to/);
  assert.match(await bad([{ mode: "push", x: 1, y: 1, radius: 5 }]), /toX and toY/);
  assert.match(await bad([{ mode: "bloat", x: 1, y: 1, radius: 5, strength: 3 }]), /strength/);
  assert.match(await bad([{ mode: "push", x: 5, y: 5, toX: 5, toY: 5, radius: 5 }]), /Nothing changed/);
  assert.match((await liquifyImage({ image: "zz", strokes: [{ mode: "bloat", x: 1, y: 1, radius: 5 }] }, io as never, api, codec)).output, /No picture/);
  assert.match((await liquifyImage({ image: "a1", strokes: [{ mode: "bloat", x: 1, y: 1, radius: 5 }] }, io as never, api, { decode: async () => undefined, encode: async () => undefined })).output, /sharp/);
  assert.equal(typeof liquifyImageTool, "function");
});

test("reconstruct brings the liquified spot back to the original and leaves the rest", () => {
  const W = 61;
  const orig = grey(W, W, (x) => (x < 30 ? 0 : 255));
  const d = orig.slice();
  liquifyDab(d, W, W, 30, 30, 20, "push", 1, 8, 0);
  const far = d.slice();
  for (let i = 0; i < 400; i++) reconstructDab(d, orig, W, W, 30, 30, 30, 1);
  assert.ok(reconstructDab(far, orig, W, W, 3, 3, 3, 1) === 0, "a dab where nothing moved changes nothing");
  assert.deepEqual(d, orig);
});

test("frozen pixels stay while the rest of the dab moves, and Thaw frees them again", () => {
  const W = 61;
  const d = grey(W, W, (x) => (x < 30 ? 0 : 255));
  const mask = new Uint8Array(W * W);
  assert.ok(freezeDab(mask, W, W, 30, 20, 10) > 0);
  assert.equal(mask[20 * W + 30], 255);
  liquifyDab(d, W, W, 30, 30, 20, "push", 1, 8, 0, mask);
  assert.equal(at(d, W, 31, 20), 255, "frozen: the edge did not move here");
  assert.ok(at(d, W, 33, 34) < 128, "free: the edge moved");
  const moved = d.slice();
  const orig = grey(W, W, (x) => (x < 30 ? 0 : 255));
  const all = new Uint8Array(W * W).fill(255);
  assert.equal(reconstructDab(d, orig, W, W, 30, 30, 20, 1, all), 0);
  assert.deepEqual(d, moved);
  freezeDab(mask, W, W, 30, 20, 20, true);
  assert.equal(mask[20 * W + 30], 0);
});

test("live preview warps a small copy and the commit equals the full warp of the same strokes", () => {
  const W = 61;
  const mk = () => grey(W, W, (x, y) => (x < 30 ? 0 : 248) | (y & 7));
  const stroke = { mode: "push", x: 20, y: 30, toX: 40, toY: 30, radius: 15, strength: 1 };
  const full = mk();
  liquifyStrokes(full, W, W, [stroke]);
  const base = mk(), keep = base.slice();
  const pv = startLiquifyPreview(base, W, W, 0.5);
  assert.ok(pv.sw < W && pv.sh < W);
  let dirty: { w: number; h: number } | null = null;
  for (const d of strokeDabs(stroke)) dirty = previewLiquifyDab(pv, d, 15, "push", 1) ?? dirty;
  assert.deepEqual(base, keep, "the full picture is untouched while dragging");
  assert.ok(dirty && dirty.w <= pv.sw && dirty.h <= pv.sh);
  assert.ok(at(pv.small, pv.sw, 17, 15) < 128, "the small copy shows the pushed edge");
  assert.ok(commitLiquifyPreview(pv, base, W, W) > 3);
  assert.deepEqual(base, full);
  assert.equal(previewLiquifyDab(pv, { x: 1, y: 1, dx: 0, dy: 0 }, 5, "melt"), null);
});
