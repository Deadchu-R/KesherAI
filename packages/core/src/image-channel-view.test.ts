import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { CHANNELS, channelView, listChannels } from "../../../plugins/image-editor/ui/channel-view.js";

// Two pixels: a red pixel with half alpha, and a fully opaque green pixel.
const data = new Uint8ClampedArray([255, 0, 0, 128, 0, 255, 0, 255]);
const width = 2;
const height = 1;

test("each channel shows only its own value as grey, opaque", () => {
  assert.deepEqual([...channelView(data, width, height, "red")], [255, 255, 255, 255, 0, 0, 0, 255]);
  assert.deepEqual([...channelView(data, width, height, "green")], [0, 0, 0, 255, 255, 255, 255, 255]);
  assert.deepEqual([...channelView(data, width, height, "blue")], [0, 0, 0, 255, 0, 0, 0, 255]);
  assert.deepEqual([...channelView(data, width, height, "alpha")], [128, 128, 128, 255, 255, 255, 255, 255]);
});

test("luminance is the Rec. 709 weighted sum, rounded", () => {
  // 0.2126*255 + 0.7152*0 + 0.0722*0 = 54.213 -> 54; green: 0.7152*255 = 182.376 -> 182.
  assert.deepEqual([...channelView(data, width, height, "luminance")], [54, 54, 54, 255, 182, 182, 182, 255]);
});

test("the input buffer is not changed", () => {
  const before = [...data];
  channelView(data, width, height, "red");
  assert.deepEqual([...data], before);
});

test("listChannels adds alpha only when some pixel is not fully opaque", () => {
  assert.deepEqual(listChannels(data, width, height), ["red", "green", "blue", "alpha", "luminance"]);
  const opaque = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
  assert.deepEqual(listChannels(opaque, width, height), ["red", "green", "blue", "luminance"]);
});

test("bad input is rejected", () => {
  assert.throws(() => channelView(data, width, height, "cyan"), RangeError);
  assert.throws(() => channelView(data, 3, height, "red"), RangeError);
  assert.throws(() => listChannels(data, 0, height), RangeError);
  assert.deepEqual(CHANNELS, ["red", "green", "blue", "alpha", "luminance"]);
});
