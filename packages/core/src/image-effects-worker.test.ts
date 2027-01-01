import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { buildJobMessage, isWellFormedJobMessage, joinBands, splitBands } from "../../../plugins/image-editor/ui/effects-worker-protocol.js";

/** A w*h opaque picture whose pixel value is `f(x, y)` (grey level), so a band can be told apart by its rows. */
function grey(w: number, h: number, f: (x: number, y: number) => number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}

test("buildJobMessage makes a whole-picture job and transfers the buffer", () => {
  const w = 4, h = 3;
  const pixels = grey(w, h, () => 128);
  const built = buildJobMessage({ id: "job-1", effect: "vignette", params: { amount: 50 }, width: w, height: h, pixels });
  assert.ok(built);
  assert.equal(built.message.type, "job");
  assert.equal(built.message.y0, 0);
  assert.equal(built.message.y1, h);
  assert.equal(built.message.pixels, pixels);
  assert.deepEqual(built.transferables, [pixels.buffer]);
  assert.equal(isWellFormedJobMessage(built.message), true);
});

test("buildJobMessage rejects unknown effects, bad bands and wrong buffer sizes", () => {
  const w = 4, h = 3;
  const pixels = grey(w, h, () => 128);
  assert.equal(buildJobMessage({ id: 1, effect: "evil", params: {}, width: w, height: h, pixels }), null);
  assert.equal(buildJobMessage({ id: 1, effect: "blur", params: {}, width: w, height: h, y0: 2, y1: 2, pixels }), null);
  assert.equal(buildJobMessage({ id: 1, effect: "blur", params: {}, width: w, height: h, y0: 0, y1: h, pixels: pixels.subarray(0, 8) }), null);
  assert.equal(buildJobMessage({ id: 1, effect: "blur", params: {}, width: w, height: h, y0: 0, y1: h, pixels: new Uint8Array(w * h * 4) }), null);
  assert.equal(buildJobMessage({ id: 1, effect: "blur", params: {}, width: w, height: h, y0: 0, y1: h, pixels: new Uint8ClampedArray(w * h * 4 - 4) }), null);
});

test("isWellFormedJobMessage checks fields, band and size", () => {
  const w = 4, h = 3;
  const pixels = grey(w, h, () => 128);
  const good = { type: "job", id: 7, effect: "blur", params: { radius: 2 }, width: w, height: h, y0: 0, y1: h, pixels };
  assert.equal(isWellFormedJobMessage(good), true);
  assert.equal(isWellFormedJobMessage({ ...good, extra: 1 }), false);
  assert.equal(isWellFormedJobMessage({ ...good, type: "result" }), false);
  assert.equal(isWellFormedJobMessage({ ...good, id: "" }), false);
  assert.equal(isWellFormedJobMessage({ ...good, params: null }), false);
  assert.equal(isWellFormedJobMessage({ ...good, width: 0 }), false);
  assert.equal(isWellFormedJobMessage({ ...good, y0: -1 }), false);
  assert.equal(isWellFormedJobMessage({ ...good, y1: h + 1 }), false);
  assert.equal(isWellFormedJobMessage({ ...good, y0: 1, y1: 1 }), false);
  assert.equal(isWellFormedJobMessage({ ...good, y0: 1, y1: 2 }), false, "a band of one row needs 16 bytes, not 48");
  assert.equal(isWellFormedJobMessage(null), false);
  assert.equal(isWellFormedJobMessage("job"), false);
});

test("splitBands cuts row bands that cover the picture once, in order", () => {
  const w = 4, h = 7;
  const src = grey(w, h, (_x, y) => y * 30);
  const bands = splitBands(src, w, h, 3);
  assert.deepEqual(bands.map((b) => [b.y0, b.y1]), [[0, 3], [3, 6], [6, 7]]);
  assert.ok(bands.every((b) => b.width === w && b.height === b.y1 - b.y0 && b.pixels.length === w * (b.y1 - b.y0) * 4));
  assert.deepEqual([...bands[0]!.pixels], [...src.subarray(0, 3 * w * 4)]);
  assert.deepEqual([...bands[2]!.pixels], [...src.subarray(6 * w * 4)]);
  assert.deepEqual(splitBands(src, w, h, 0).map((b) => [b.y0, b.y1]), [[0, h]]);
  assert.deepEqual(splitBands(src, w, h, 99).map((b) => [b.y0, b.y1]), [[0, h]]);
  assert.deepEqual(splitBands(new Uint8ClampedArray(8), w, h, 3), []);
  assert.deepEqual(splitBands(src, w, h, 3)[0]!.pixels, bands[0]!.pixels);
  bands[0]!.pixels[0] = 1;
  assert.equal(src[0], 0, "a band is a copy, not a view of the picture");
});

test("joinBands puts bands back in row order and ignores stale ids", () => {
  const w = 4, h = 7;
  const src = grey(w, h, (_x, y) => y * 30);
  const bands = splitBands(src, w, h, 3).map((b) => ({ type: "result", id: "job-1", y0: b.y0, y1: b.y1, pixels: b.pixels }));
  const joined = joinBands(w, h, [...bands].reverse(), "job-1");
  assert.deepEqual([...joined!], [...src]);
  const stale = { type: "result", id: "job-0", y0: 0, y1: 3, pixels: new Uint8ClampedArray(3 * w * 4) };
  assert.deepEqual([...joinBands(w, h, [stale, ...bands], "job-1")!], [...src], "a late answer from an older job is ignored");
  assert.equal(joinBands(w, h, bands.slice(1), "job-1"), null, "a missing band is not a finished picture");
  assert.equal(joinBands(w, h, [...bands, bands[0]!], "job-1"), null, "an overlap is not a finished picture");
  assert.equal(joinBands(w, h, bands, "job-2"), null, "no band with this id");
  assert.equal(joinBands(w, h, [{ type: "result", id: "job-1", y0: 0, y1: 3, pixels: new Uint8ClampedArray(4) }], "job-1"), null);
});

test("split then join round-trips a picture", () => {
  const w = 5, h = 9;
  const src = grey(w, h, (x, y) => (x * 7 + y * 13) % 256);
  const bands = splitBands(src, w, h, 4).map((b) => ({ type: "result", id: 42, y0: b.y0, y1: b.y1, pixels: b.pixels }));
  assert.deepEqual([...joinBands(w, h, bands, 42)!], [...src]);
});
