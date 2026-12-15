import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { addStop, applyColourGradient, applyGradient, setStopColour, stopColour, cleanStops, moveStop, removeStop, reverseStops, stopsCss, stopValue, combineMasks, cropAround, featherMask, gradientPosition, growMask, keepHole, maskBox, maskCount, maskToRgba, punchHole, selectMode, smoothMask, placeLayer, wandMask } from "../../../plugins/image-editor/ui/select.js";

/** A w*h picture from a string rows ("." = black, "#" = white, "g" = near-black grey). */
function pic(rows: string[]) {
  const h = rows.length, w = rows[0]!.length;
  const d = new Uint8ClampedArray(w * h * 4);
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    const v = c === "#" ? 255 : c === "g" ? 10 : 0;
    d.set([v, v, v, 255], (y * w + x) * 4);
  }));
  return { d, w, h };
}
const rows = (m: Uint8Array, w: number) => Array.from({ length: m.length / w }, (_, y) => [...m.slice(y * w, y * w + w)].join(""));

test("wand selects the connected area only", () => {
  const { d, w, h } = pic(["..#..", "..#..", "..#.."]);
  assert.deepEqual(rows(wandMask(d, w, h, 0, 0, { tolerance: 0 }), w), ["11000", "11000", "11000"]);
  const right = wandMask(d, w, h, 4, 1, { tolerance: 0 });
  assert.equal(maskCount(right), 6, "the two columns on the right");
});

test("contiguous false picks every matching pixel (Colour Range)", () => {
  const { d, w, h } = pic(["#.#", "...", "#.#"]);
  assert.equal(maskCount(wandMask(d, w, h, 0, 0, { tolerance: 0, contiguous: true })), 1);
  assert.equal(maskCount(wandMask(d, w, h, 0, 0, { tolerance: 0, contiguous: false })), 4);
});

test("tolerance widens the match; outside clicks select nothing", () => {
  const { d, w, h } = pic([".g.", "g#g"]);
  assert.equal(wandMask(d, w, h, 0, 0, { tolerance: 0 })[1], 0);
  assert.equal(wandMask(d, w, h, 0, 0, { tolerance: 20 })[1], 1, "10 grey is within 20 * 1.5 per channel sum");
  assert.equal(maskCount(wandMask(d, w, h, -1, 0)), 0);
  assert.equal(maskCount(wandMask(d, w, h, 3, 0)), 0);
});

test("wand does not leak diagonally and handles a snake", () => {
  const { d, w, h } = pic([".#.", "#.#", ".#."]);
  assert.equal(maskCount(wandMask(d, w, h, 1, 1, { tolerance: 0 })), 1, "diagonal neighbours are not connected");
  const snake = pic(["....", "###.", "....", ".###", "...."]);
  assert.equal(maskCount(wandMask(snake.d, snake.w, snake.h, 0, 0, { tolerance: 0 })), 14, "the background winds round the bars and stays one area");
});

test("combine modes and modifier keys", () => {
  const a = new Uint8Array([1, 1, 0, 0]), b = new Uint8Array([0, 1, 1, 0]);
  assert.deepEqual([...combineMasks(a, b, "add")], [1, 1, 1, 0]);
  assert.deepEqual([...combineMasks(a, b, "subtract")], [1, 0, 0, 0]);
  assert.deepEqual([...combineMasks(a, b, "intersect")], [0, 1, 0, 0]);
  assert.deepEqual([...combineMasks(a, b)], [0, 1, 1, 0]);
  assert.deepEqual([...combineMasks(null, b, "add")], [0, 1, 1, 0]);
  assert.equal(selectMode(false, false), "replace");
  assert.equal(selectMode(true, false), "add");
  assert.equal(selectMode(false, true), "subtract");
  assert.equal(selectMode(true, true), "intersect");
});

test("grow and shrink by pixels", () => {
  const m = new Uint8Array(25);
  m[12] = 1; // the middle of a 5x5
  assert.equal(maskCount(growMask(m, 5, 5, 1)), 9);
  assert.equal(maskCount(growMask(m, 5, 5, 2)), 25);
  assert.equal(maskCount(growMask(growMask(m, 5, 5, 1), 5, 5, -1)), 1);
  assert.equal(maskCount(growMask(m, 5, 5, -1)), 0);
  const full = new Uint8Array(25).fill(1);
  assert.equal(maskCount(growMask(full, 5, 5, -2)), 25, "the picture's edge does not eat the selection");
});

test("maskToRgba is white opaque / black opaque", () => {
  assert.deepEqual([...maskToRgba(new Uint8Array([1, 0]))], [255, 255, 255, 255, 0, 0, 0, 255]);
});

test("gradient position: linear is the projection, radial the distance, both clamped", () => {
  const lin = { x0: 0, y0: 0, x1: 10, y1: 0, type: "linear" as const };
  assert.equal(gradientPosition(5, 99, lin), 0.5);
  assert.equal(gradientPosition(-4, 0, lin), 0);
  assert.equal(gradientPosition(40, 0, lin), 1);
  const rad = { x0: 5, y0: 5, x1: 10, y1: 5, type: "radial" as const };
  assert.equal(gradientPosition(5, 5, rad), 0);
  assert.equal(gradientPosition(5, 8, rad), 0.6);
  assert.equal(gradientPosition(5, 50, rad), 1);
  assert.equal(gradientPosition(1, 1, { x0: 1, y0: 1, x1: 1, y1: 1 }), 0);
});

test("applyGradient: shown at the start, hidden at the end, reversible, one-point drag does nothing", () => {
  const a = new Uint8ClampedArray(11).fill(255);
  assert.equal(applyGradient(a, 11, 1, { x0: 0, y0: 0, x1: 10, y1: 0 }), true);
  assert.deepEqual([a[0], a[5], a[10]], [255, 128, 0]);
  const r = new Uint8ClampedArray(11).fill(255);
  applyGradient(r, 11, 1, { x0: 0, y0: 0, x1: 10, y1: 0, reverse: true });
  assert.deepEqual([r[0], r[10]], [0, 255]);
  const same = new Uint8ClampedArray(3).fill(7);
  assert.equal(applyGradient(same, 3, 1, { x0: 1, y0: 1, x1: 1, y1: 1 }), false);
  assert.deepEqual([...same], [7, 7, 7]);
});

test("applyGradient: the selection limits it (and a soft one half-way), the mask offset shifts it", () => {
  const a = new Uint8ClampedArray(4).fill(255);
  applyGradient(a, 4, 1, { x0: 0, y0: 0, x1: 1, y1: 0 }, Uint8ClampedArray.of(0, 0, 255, 128));
  assert.deepEqual([...a], [255, 255, 0, 127]);
  const b = new Uint8ClampedArray(3).fill(255);
  applyGradient(b, 3, 1, { x0: 10, y0: 0, x1: 12, y1: 0, ox: 10 });
  assert.deepEqual([...b], [255, 128, 0]);
});

test("feather softens the edge, keeps the middle, and radius 0 changes nothing", () => {
  const m = new Uint8Array(21).fill(0);
  m.fill(1, 5, 16);
  const f = featherMask(m, 21, 1, 4);
  assert.ok(f[10] > 240, "the middle stays nearly fully selected");
  assert.ok(f[0] < 20, "far from the edge it is nearly clear");
  assert.ok(f[4] > 0 && f[4] < 255 && f[5] > f[4] && f[6] > f[5], "rises through the edge");
  assert.deepEqual([...featherMask(m, 21, 1, 0)], [...m].map((v) => v * 255));
  assert.equal(m[5], 1, "input untouched");
});

test("feather keeps a selection that touches the picture edge selected there", () => {
  const f = featherMask(new Uint8Array(10).fill(1), 10, 1, 6);
  assert.deepEqual([...new Set(f)], [255]);
});

test("smooth rounds a jagged edge and drops a lone speck", () => {
  const { d, w, h } = pic(["#########", "#########", "####.####", "#########", "#########"]);
  const m = wandMask(d, w, h, 0, 0, { tolerance: 0 });
  assert.equal(m[2 * w + 4], 0, "the hole is there");
  assert.equal(smoothMask(m, w, h, 1)[2 * w + 4], 1, "smoothing fills the speck-sized hole");
  assert.deepEqual([...smoothMask(m, w, h, 0)], [...m]);
});

test("gradient stops: cleaned, sorted, merged; fewer than two give the plain fade", () => {
  assert.deepEqual(cleanStops(undefined), [{ p: 0, v: 1 }, { p: 1, v: 0 }]);
  assert.deepEqual(cleanStops([{ p: 0.5, v: 0.5 }]), [{ p: 0, v: 1 }, { p: 1, v: 0 }]);
  assert.deepEqual(cleanStops([{ p: 2, v: -3 }, { p: "x", v: 1 }, { p: 0.3, v: 1 }, { p: 0.305, v: 0.2 }]), [{ p: 0.305, v: 0.2 }, { p: 1, v: 0 }]);
  assert.equal(cleanStops(Array.from({ length: 80 }, (_, i) => ({ p: i / 80, v: 1 }))).length, 16);
});

test("gradient stops: linear between stops, the ends hold, and add / move / remove / reverse keep them valid", () => {
  const st = [{ p: 0.2, v: 1 }, { p: 0.6, v: 0 }, { p: 1, v: 1 }];
  assert.equal(stopValue(st, 0), 1);
  assert.ok(Math.abs(stopValue(st, 0.4) - 0.5) < 1e-9);
  assert.ok(Math.abs(stopValue(st, 0.8) - 0.5) < 1e-9);
  assert.equal(stopValue(st, 1), 1);
  assert.deepEqual(addStop(st, 0.4, 0.3).map((x) => x.p), [0.2, 0.4, 0.6, 1]);
  assert.equal(addStop(st, 0.601, 0.9).length, 3);
  assert.deepEqual(moveStop(st, 1, 0.1, 0.5).map((x) => x.p), [0.1, 0.2, 1]);
  assert.equal(removeStop(st, 1).length, 2);
  assert.equal(removeStop(removeStop(st, 1), 0).length, 2);
  assert.deepEqual(reverseStops([{ p: 0, v: 1 }, { p: 0.25, v: 0.5 }, { p: 1, v: 0 }]), [{ p: 0, v: 0 }, { p: 0.75, v: 0.5 }, { p: 1, v: 1 }]);
  assert.ok(stopsCss(st).startsWith("linear-gradient(to right, rgba(255,255,255,1) 20.0%"));
});

test("applyGradient with stops: a dip in the middle, Reverse flips it, and no stops keeps the plain fade", () => {
  const dip = [{ p: 0, v: 1 }, { p: 0.5, v: 0 }, { p: 1, v: 1 }];
  const a = new Uint8ClampedArray(11).fill(7);
  applyGradient(a, 11, 1, { x0: 0, y0: 0, x1: 10, y1: 0, stops: dip });
  assert.deepEqual([a[0], a[5], a[10]], [255, 0, 255]);
  const r = new Uint8ClampedArray(11);
  applyGradient(r, 11, 1, { x0: 0, y0: 0, x1: 10, y1: 0, stops: [{ p: 0, v: 1 }, { p: 0.2, v: 0 }, { p: 1, v: 0 }], reverse: true });
  assert.deepEqual([r[0], r[8], r[10]], [0, 0, 255]);
  const plain = new Uint8ClampedArray(11);
  applyGradient(plain, 11, 1, { x0: 0, y0: 0, x1: 10, y1: 0, stops: [{ p: 0, v: 1 }, { p: 1, v: 0 }] });
  assert.deepEqual([plain[0], plain[5], plain[10]], [255, 128, 0]);
});

test("gradient stops keep a valid #rrggbb colour and drop anything else; move and reverse keep it", () => {
  const st = cleanStops([{ p: 0, v: 1, c: "#FF0000" }, { p: 1, v: 1, c: "red; x" }]);
  assert.equal(st[0].c, "#ff0000");
  assert.equal("c" in st[1], false);
  assert.equal(moveStop(st, 0, 0.2, 1)[0].c, "#ff0000");
  assert.equal(reverseStops(st)[1].c, "#ff0000");
  assert.equal(setStopColour(st, 1, "#00ff00")[1].c, "#00ff00");
  assert.equal(setStopColour(st, 1, "javascript:1"), st);
  assert.equal(addStop(st, 0.5, 1, "#0000ff")[1].c, "#0000ff");
});

test("stopColour mixes the stops' colours (white without one) and the ends hold", () => {
  const st = cleanStops([{ p: 0, v: 1, c: "#000000" }, { p: 1, v: 1, c: "#ff0000" }]);
  assert.deepEqual(stopColour(st, 0.5).map(Math.round), [128, 0, 0]);
  assert.deepEqual(stopColour(st, 2), [255, 0, 0]);
  assert.deepEqual(stopColour(cleanStops(null), 0.3), [255, 255, 255]);
});

test("applyColourGradient lays the colours over the pixels by the stops' amount, within the cover", () => {
  const stops = [{ p: 0, v: 1, c: "#ff0000" }, { p: 1, v: 0, c: "#0000ff" }];
  const px = new Uint8ClampedArray(3 * 4); // transparent
  assert.equal(applyColourGradient(px, 3, 1, { x0: 0, y0: 0, x1: 2, y1: 0, stops }), true);
  assert.deepEqual([...px.slice(0, 4)], [255, 0, 0, 255]); // start: full red
  assert.equal(px[11], 0); // end: nothing painted
  assert.ok(px[7] > 100 && px[7] < 150); // middle: about half
  const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
  applyColourGradient(white, 2, 1, { x0: 0, y0: 0, x1: 1, y1: 0, stops }, Uint8ClampedArray.of(0, 255));
  assert.deepEqual([...white.slice(0, 4)], [255, 255, 255, 255]); // outside the cover: untouched
  assert.equal(applyColourGradient(white, 2, 1, { x0: 1, y0: 1, x1: 1, y1: 1, stops }), false);
});

test("placeLayer puts a layer's pixels in their place on a picture-sized buffer, cut at the edges, transparent elsewhere", () => {
  const src = Uint8ClampedArray.from([1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255, 4, 4, 4, 255]); // 2x2
  const out = placeLayer(src, 2, 2, 1, 1, 4, 3);
  assert.equal(out.length, 4 * 3 * 4);
  assert.deepEqual([...out.slice((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 8)], [1, 1, 1, 255, 2, 2, 2, 255]);
  assert.deepEqual([...out.slice((2 * 4 + 1) * 4, (2 * 4 + 1) * 4 + 8)], [3, 3, 3, 255, 4, 4, 4, 255]);
  assert.equal(out[3], 0, "outside the layer: transparent");
  const cut = placeLayer(src, 2, 2, -1, -1, 3, 3); // only the bottom-right pixel is inside
  assert.deepEqual([...cut.slice(0, 4)], [4, 4, 4, 255]);
  assert.equal(cut.reduce((a, v) => a + (v ? 1 : 0), 0), 4);
  assert.equal(placeLayer(src, 2, 2, 9, 9, 3, 3).every((v) => v === 0), true, "fully outside: empty");
});

test("the wand on a placed layer ignores what other layers show", () => {
  const src = new Uint8ClampedArray(2 * 4).fill(0);
  for (let i = 0; i < 2; i++) src.set([200, 0, 0, 255], i * 4); // a 2x1 red layer
  const data = placeLayer(src, 2, 1, 1, 0, 4, 1);
  const hit = wandMask(data, 4, 1, 1, 0, { tolerance: 10, contiguous: true });
  assert.deepEqual([...hit], [0, 1, 1, 0]);
});

test("crop-and-stitch: the box around the selection, a square crop with room, the hole punched and kept", () => {
  const w = 200, h = 100, m = new Uint8Array(w * h);
  for (let y = 40; y < 50; y++) for (let x = 90; x < 110; x++) m[y * w + x] = 1;
  assert.equal(maskBox(new Uint8Array(4), 2, 2), null);
  const box = maskBox(m, w, h);
  assert.deepEqual(box, { x: 90, y: 40, w: 20, h: 10 });
  const c = cropAround(box, w, h);
  assert.deepEqual(c, { x: 58, y: 3, w: 84, h: 84 }, "square, 32 px of room, kept inside the picture");
  assert.deepEqual(cropAround({ x: 0, y: 0, w: 200, h: 100 }, w, h), { x: 0, y: 0, w: 200, h: 100 }, "never bigger than the picture");
  const rgba = new Uint8ClampedArray(c.w * c.h * 4);
  punchHole(rgba, m, w, c);
  const at = (x: number, y: number) => ((y - c.y) * c.w + (x - c.x)) * 4 + 3;
  assert.equal(rgba[at(95, 45)], 0, "the selected pixel is the hole");
  assert.equal(rgba[at(60, 10)], 255, "the rest is opaque");
  keepHole(rgba.fill(255), m, w, c);
  assert.equal(rgba[at(95, 45)], 255);
  assert.equal(rgba[at(60, 10)], 0, "outside the selection the stitch leaves the picture as it was");
});
