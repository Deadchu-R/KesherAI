import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { CHANNELS, channelView } from "../../../plugins/image-editor/ui/channel-view.js";

test("channelView shows one channel as grey with full alpha", () => {
  // Two pixels: a red-ish one and a blue-ish one with a half alpha.
  const px = () => new Uint8ClampedArray([200, 100, 50, 77, 10, 20, 240, 128]);
  assert.deepEqual([...channelView(px(), 2, 1, "red")], [200, 200, 200, 255, 10, 10, 10, 255]);
  assert.deepEqual([...channelView(px(), 2, 1, "green")], [100, 100, 100, 255, 20, 20, 20, 255]);
  assert.deepEqual([...channelView(px(), 2, 1, "blue")], [50, 50, 50, 255, 240, 240, 240, 255]);
  assert.deepEqual([...channelView(px(), 2, 1, "alpha")], [77, 77, 77, 255, 128, 128, 128, 255]);
});

test("channelView 'all' returns an unchanged copy", () => {
  const px = new Uint8ClampedArray([200, 100, 50, 77, 10, 20, 240, 128]);
  const out = channelView(px, 2, 1, "all");
  assert.deepEqual([...out], [...px]);
  assert.notEqual(out, px, "a copy, not the same array");
});

test("channelView never changes the input", () => {
  const px = new Uint8ClampedArray([200, 100, 50, 77, 10, 20, 240, 128]);
  for (const channel of CHANNELS) channelView(px, 2, 1, channel);
  assert.deepEqual([...px], [200, 100, 50, 77, 10, 20, 240, 128]);
});

test("channelView refuses a wrong size or an unknown channel", () => {
  const px = new Uint8ClampedArray([200, 100, 50, 77, 10, 20, 240, 128]);
  assert.throws(() => channelView(px, 1, 1, "red"), /expected 4 bytes/);
  assert.throws(() => channelView(px, 2, 2, "red"), /expected 16 bytes/);
  assert.throws(() => channelView(px, 0, 1, "red"), /positive integers/);
  assert.throws(() => channelView(px, 2, 1.5, "red"), /positive integers/);
  assert.throws(() => channelView(px, 2, 1, "purple"), /unknown channel "purple"/);
  assert.throws(() => channelView(px, 2, 1, ""), /unknown channel/);
  assert.throws(() => channelView(px, 2, 1, "RED"), /unknown channel "RED"/);
});
