import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { STYLE_PRESETS, stylePreset, blurMap, cleanStyles, defaultStyle, distanceTo, hasStyles, renderStyles, styleMargin } from "../../../plugins/image-editor/ui/layer-styles.js";

/** A w*h layer, opaque red inside the box (x0..x1, y0..y1 inclusive), clear elsewhere. */
function box(w: number, h: number, x0: number, y0: number, x1: number, y1: number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) d.set([255, 0, 0, 255], (y * w + x) * 4);
  return d;
}
const px = (r: { data: Uint8ClampedArray; width: number }, x: number, y: number) => [...r.data.slice((y * r.width + x) * 4, (y * r.width + x) * 4 + 4)];

test("distanceTo is exact Euclidean", () => {
  const m = new Uint8Array(25);
  m[12] = 1; // centre of 5x5
  const d = distanceTo(m, 5, 5);
  assert.equal(d[12], 0);
  assert.equal(d[13], 1);
  assert.ok(Math.abs(d[0]! - Math.sqrt(8)) < 1e-5);
});

test("blurMap keeps the total and spreads it", () => {
  const a = new Float32Array(21 * 21);
  a[10 * 21 + 10] = 1;
  blurMap(a, 21, 21, 2);
  const sum = a.reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 1) < 1e-3);
  assert.ok(a[10 * 21 + 10]! < 0.2 && a[10 * 21 + 11]! > 0);
});

test("cleanStyles keeps only known, bounded values", () => {
  const c = cleanStyles({ shadow: { color: "red", distance: 99999, angle: "x", blur: -5 }, stroke: { on: false }, evil: {}, glow: { size: 10, color: "#ABCDEF" } });
  assert.equal(c.shadow.color, "#000000");
  assert.equal(c.shadow.distance, 200);
  assert.equal(c.shadow.blur, 0);
  assert.equal(c.shadow.angle, 120);
  assert.equal(c.glow.color, "#abcdef");
  assert.equal(c.stroke, undefined);
  assert.equal(c.evil, undefined);
  assert.equal(cleanStyles({}), undefined);
  assert.equal(cleanStyles("x"), undefined);
  assert.equal(hasStyles(c), true);
});

test("no style: the layer comes back unchanged with margin 0", () => {
  const d = box(6, 6, 1, 1, 4, 4);
  const r = renderStyles(d, 6, 6, undefined);
  assert.equal(r.margin, 0);
  assert.deepEqual([...r.data], [...d]);
});

test("drop shadow lands down-right at angle 120 and never changes the layer pixels", () => {
  const d = box(20, 20, 6, 6, 13, 13);
  const styles = cleanStyles({ shadow: { ...defaultStyle("shadow"), distance: 4, blur: 0, opacity: 100 } });
  const r = renderStyles(d, 20, 20, styles);
  const m = r.margin;
  assert.equal(r.width, 20 + 2 * m);
  assert.deepEqual(px(r, m + 8, m + 8), [255, 0, 0, 255], "the layer is on top");
  // dx = -cos(120) * 4 = +2, dy = sin(120) * 4 = +3: just right of and below the box
  assert.equal(px(r, m + 15, m + 9)[3], 255, "shadow right of the box");
  assert.deepEqual(px(r, m + 15, m + 9).slice(0, 3), [0, 0, 0]);
  assert.equal(px(r, m + 9, m + 16)[3], 255, "shadow below the box");
  assert.equal(px(r, m + 4, m + 4)[3], 0, "nothing up-left");
});

test("outside stroke draws a ring of the given size; inside stroke stays within", () => {
  const d = box(20, 20, 6, 6, 13, 13);
  const out = renderStyles(d, 20, 20, cleanStyles({ stroke: { size: 3, position: "outside", color: "#00ff00" } }));
  const m = out.margin;
  assert.deepEqual(px(out, m + 4, m + 8), [0, 255, 0, 255], "2 px left of the box is stroke");
  assert.equal(px(out, m + 2, m + 8)[3], 0, "4 px away is empty");
  assert.deepEqual(px(out, m + 7, m + 8), [255, 0, 0, 255], "inside untouched");
  const inn = renderStyles(d, 20, 20, cleanStyles({ stroke: { size: 2, position: "inside", color: "#00ff00" } }));
  const mi = inn.margin;
  assert.deepEqual(px(inn, mi + 6, mi + 8), [0, 255, 0, 255], "the edge pixel is stroke");
  assert.deepEqual(px(inn, mi + 9, mi + 9), [255, 0, 0, 255], "the middle is the layer");
  assert.equal(px(inn, mi + 5, mi + 8)[3], 0, "nothing outside");
});

test("colour overlay recolours the layer only where it has pixels", () => {
  const d = box(10, 10, 2, 2, 7, 7);
  const r = renderStyles(d, 10, 10, cleanStyles({ overlay: { color: "#0000ff", opacity: 100 } }));
  const m = r.margin;
  assert.equal(m, 0, "an overlay reaches nowhere");
  assert.deepEqual(px(r, 4, 4), [0, 0, 255, 255]);
  assert.equal(px(r, 0, 0)[3], 0);
});

test("glow fades out with distance and the margin holds it", () => {
  const styles = cleanStyles({ glow: { size: 12, opacity: 100 } });
  assert.ok(styleMargin(styles) >= 12);
  const r = renderStyles(box(20, 20, 6, 6, 13, 13), 20, 20, styles);
  const m = r.margin;
  const near = px(r, m + 4, m + 8)[3]!, far = px(r, m + 0, m + 8)[3]!;
  assert.ok(near > far && near > 100, `near ${near} far ${far}`);
});

import { styleImage, styleImageTool, type LayerStylesApi } from "./image-style-tools.js";
import type { PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import * as LS from "../../../plugins/image-editor/ui/layer-styles.js";

test("style_image tool: saves a larger new version, checks input", async () => {
  const api = LS as LayerStylesApi;
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, 20, 0, 0, 0, 20, 0, 0, 0, 0]);
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } } : undefined),
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: "new1" }; },
  };
  let encoded: { w: number; h: number } | undefined;
  const codec: PixelCodec = { decode: async () => ({ data: box(20, 20, 6, 6, 13, 13), width: 20, height: 20 }), encode: async (_d, w, h) => { encoded = { w, h }; return new Uint8Array(4); } };
  const r = await styleImage({ image: "a1", shadow: { distance: 6, blur: 8 }, stroke: { size: 2, color: "#fff" }, evil: {} }, io, api, codec);
  assert.deepEqual(r.assetIds, ["new1"]);
  assert.ok(encoded!.w > 20 && encoded!.h > 20, "padded for the shadow");
  assert.equal(saved[0]!.meta.version, 2);
  assert.deepEqual(saved[0]!.meta.styles, ["shadow", "stroke"]);
  assert.match((await styleImage({ image: "a1" }, io, api, codec)).output, /at least one style/);
  assert.match((await styleImage({ image: "zz", glow: {} }, io, api, codec)).output, /No picture/);
  assert.match((await styleImage({ image: "a1", glow: {} }, io, api, { decode: async () => undefined, encode: async () => undefined })).output, /sharp/);
  assert.equal(typeof styleImageTool, "function");
});

test("inner shadow darkens the edge toward the light, stays inside the shape and needs no margin", () => {
  const W = 40, data = new Uint8ClampedArray(W * W * 4);
  for (let i = 0; i < data.length; i += 4) data.set([200, 200, 200, 255], i);
  const styles = cleanStyles({ inner: { distance: 6, blur: 0, opacity: 100, angle: 90 } });
  const r = renderStyles(data, W, W, styles);
  assert.equal(r.margin, 0);
  assert.equal(r.data[(2 * W + 20) * 4], 0, "light from above: the top edge is shaded");
  assert.equal(r.data[(30 * W + 20) * 4], 200, "the rest keeps its colour");
  assert.equal(r.data[(2 * W + 20) * 4 + 3], 255);
});

test("every ready-made style is complete and unchanged by cleaning; an unknown name gives nothing", () => {
  for (const name of Object.keys(STYLE_PRESETS)) {
    const s = stylePreset(name);
    assert.deepEqual(Object.keys(s).sort(), Object.keys(STYLE_PRESETS[name]).sort());
    assert.deepEqual(cleanStyles(s), s);
  }
  assert.equal(stylePreset("toString"), undefined);
});

test("bevel lightens the edges toward the light, darkens the others and leaves the middle flat", () => {
  const W = 40;
  const grey = new Uint8ClampedArray(W * W * 4);
  for (let i = 0; i < W * W; i++) grey.set([128, 128, 128, 255], i * 4);
  const styles = cleanStyles({ bevel: { size: 8, angle: 90, opacity: 100 } });
  const r = renderStyles(grey, W, W, styles);
  assert.equal(r.margin, 0);
  const at = (x: number, y: number) => r.data[(y * W + x) * 4]!;
  assert.ok(at(20, 2) > 150, "top edge faces the light");
  assert.ok(at(20, 37) < 100, "bottom edge is in shadow");
  assert.equal(at(20, 20), 128);
  const down = renderStyles(grey, W, W, cleanStyles({ bevel: { size: 8, angle: 90, opacity: 100, direction: "down" } }));
  assert.ok(down.data[(2 * W + 20) * 4]! < 100);
  assert.equal(cleanStyles({ bevel: { direction: "sideways", altitude: 500, shade: "red" } })!.bevel.direction, "up");
  assert.equal(cleanStyles({ bevel: { altitude: 500 } })!.bevel.altitude, 90);
});

test("outer bevel shades round the shape and leaves the shape itself alone", () => {
  const W = 30, data = new Uint8ClampedArray(W * W * 4);
  for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) data.set([128, 128, 128, 255], (y * W + x) * 4);
  const r = renderStyles(data, W, W, cleanStyles({ bevel: { style: "outer", size: 6, angle: 90, opacity: 100 } }));
  assert.ok(r.margin >= 6, "room for the slope");
  const at = (x: number, y: number) => Array.from(r.data.subarray(((y + r.margin) * r.width + x + r.margin) * 4).subarray(0, 4));
  assert.deepEqual(at(15, 15), [128, 128, 128, 255]);
  assert.deepEqual(at(10, 10), [128, 128, 128, 255]);
  const above = at(15, 8), below = at(15, 21);
  assert.ok(above[3]! > 0 && above[0]! > 200, "lit above, toward the light");
  assert.ok(below[3]! > 0 && below[0]! < 60, "dark below");
  assert.equal(cleanStyles({ bevel: { style: "nonsense" } })!.bevel.style, "inner");
});
