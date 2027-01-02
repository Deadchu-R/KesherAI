import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { CHANNELS, channelView, channelViewTile } from "../../../plugins/image-editor/ui/channels.js";

/** A 3x2 picture with distinct values per pixel. */
const W = 3;
const H = 2;
const px = () => new Uint8ClampedArray([
  10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120,
  130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240,
]);
const list = (a: ArrayLike<number>) => Array.from(a);

test("rgb is a copy and the source is never changed", () => {
  const src = px();
  const out = channelView(src, W, H, "rgb");
  assert.deepEqual(list(out), list(px()));
  assert.notEqual(out, src);
  out[0] = 0;
  assert.equal(src[0], 10);
  assert.deepEqual(CHANNELS, ["rgb", "r", "g", "b", "a"]);
});

test("r, g and b show each value as opaque grey", () => {
  const src = px();
  const r = channelView(src, W, H, "r");
  const g = channelView(src, W, H, "g");
  const b = channelView(src, W, H, "b");
  assert.deepEqual(list(r.slice(0, 8)), [10, 10, 10, 255, 50, 50, 50, 255]);
  assert.deepEqual(list(g.slice(0, 4)), [20, 20, 20, 255]);
  assert.deepEqual(list(b.slice(4, 8)), [70, 70, 70, 255]);
  assert.deepEqual(list(px()), list(src));
});

test("tint keeps the channel in its own colour", () => {
  const src = px();
  assert.deepEqual(list(channelView(src, W, H, "r", { tint: true }).slice(0, 4)), [10, 0, 0, 255]);
  assert.deepEqual(list(channelView(src, W, H, "g", { tint: true }).slice(0, 4)), [0, 20, 0, 255]);
  assert.deepEqual(list(channelView(src, W, H, "b", { tint: true }).slice(0, 4)), [0, 0, 30, 255]);
});

test("a shows the alpha as grey, even when tint is set", () => {
  const src = px();
  assert.deepEqual(list(channelView(src, W, H, "a").slice(0, 4)), [40, 40, 40, 255]);
  assert.deepEqual(list(channelView(src, W, H, "a", { tint: true }).slice(4, 8)), [80, 80, 80, 255]);
});

test("a tile equals the same box of the full view", () => {
  const src = px();
  for (const ch of CHANNELS) {
    const full = channelView(src, W, H, ch, { tint: true });
    const t = channelViewTile(src, W, H, ch, { x: 1, y: 0, w: 2, h: 2, tint: true });
    assert.equal(t.w, 2);
    assert.equal(t.h, 2);
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const a = list(t.data.slice((y * t.w + x) * 4, (y * t.w + x) * 4 + 4));
        const f = ((t.y + y) * W + t.x + x) * 4;
        assert.deepEqual(a, list(full.slice(f, f + 4)));
      }
    }
  }
});

test("a tile is cut to the picture", () => {
  const t = channelViewTile(px(), W, H, "r", { x: 2, y: 1, w: 10, h: 10 });
  assert.deepEqual([t.x, t.y, t.w, t.h], [2, 1, 1, 1]);
  assert.equal(t.data.length, 4);
});

test("an unknown channel throws", () => {
  assert.throws(() => channelView(px(), W, H, "x"), /Unknown channel/);
  assert.throws(() => channelViewTile(px(), W, H, "", { x: 0, y: 0, w: 1, h: 1 }), /Unknown channel/);
});
