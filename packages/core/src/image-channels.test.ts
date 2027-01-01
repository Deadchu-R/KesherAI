import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { CHANNELS, channelStats, channelView } from "../../../plugins/image-editor/ui/channels.js";

/** A 2x2 picture: red, green, blue, and a half see-through white. */
const two = () => Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 100]);
/** A 3x1 picture. */
const three = () => Uint8ClampedArray.from([10, 20, 30, 40, 200, 100, 0, 255, 0, 0, 0, 0]);

const greys = (d: Uint8ClampedArray) => Array.from({ length: d.length / 4 }, (_, p) => d[p * 4]);

test("each channel gives the expected grey on a 2x2 picture", () => {
  assert.deepEqual(CHANNELS, ["rgb", "r", "g", "b", "a", "luma"]);
  const src = two();
  assert.deepEqual(greys(channelView(src, 2, 2, "r")), [255, 0, 0, 255]);
  assert.deepEqual(greys(channelView(src, 2, 2, "g")), [0, 255, 0, 255]);
  assert.deepEqual(greys(channelView(src, 2, 2, "b")), [0, 0, 255, 255]);
  assert.deepEqual(greys(channelView(src, 2, 2, "a")), [255, 255, 255, 100]);
  assert.deepEqual(greys(channelView(src, 2, 2, "luma")), [54, 182, 18, 255]);
  const v = channelView(src, 2, 2, "a");
  assert.deepEqual(Array.from(v.subarray(12, 16)), [100, 100, 100, 255]);
});

test("each channel gives the expected grey on a 3x1 picture, and rgb is a copy", () => {
  const src = three();
  assert.deepEqual(greys(channelView(src, 3, 1, "r")), [10, 200, 0]);
  assert.deepEqual(greys(channelView(src, 3, 1, "g")), [20, 100, 0]);
  assert.deepEqual(greys(channelView(src, 3, 1, "b")), [30, 0, 0]);
  assert.deepEqual(greys(channelView(src, 3, 1, "a")), [40, 255, 0]);
  assert.deepEqual(greys(channelView(src, 3, 1, "luma")), [19, 114, 0]);
  const copy = channelView(src, 3, 1, "rgb");
  assert.deepEqual(copy, three());
  assert.notEqual(copy, src);
  assert.notEqual(copy.buffer, src.buffer);
});

test("the input stays the same and bad input throws", () => {
  const src = two();
  for (const c of CHANNELS) {
    channelView(src, 2, 2, c);
    channelStats(src, 2, 2, c);
  }
  assert.deepEqual(src, two());
  assert.throws(() => channelView(src, 2, 2, "x"));
  assert.throws(() => channelStats(src, 3, 3, "r"));
});

test("stats match a hand count", () => {
  const r = channelStats(three(), 3, 1, "r");
  assert.equal(r.min, 0);
  assert.equal(r.max, 200);
  assert.equal(r.mean, 70);
  assert.equal(r.histogram.length, 256);
  assert.equal(r.histogram[0], 1);
  assert.equal(r.histogram[10], 1);
  assert.equal(r.histogram[200], 1);
  assert.equal(r.histogram.reduce((a: number, b: number) => a + b, 0), 3);
  const a = channelStats(two(), 2, 2, "a");
  assert.deepEqual([a.min, a.max, a.mean], [100, 255, 216.25]);
  assert.equal(a.histogram[255], 3);
  const l = channelStats(two(), 2, 2, "rgb");
  assert.deepEqual([l.min, l.max, l.mean], [18, 255, 127.25]);
  assert.equal(channelStats(new Uint8ClampedArray(0), 0, 0, "g").mean, 0);
});
