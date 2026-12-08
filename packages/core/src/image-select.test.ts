import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { combineMasks, growMask, maskCount, maskToRgba, selectMode, wandMask } from "../../../plugins/image-editor/ui/select.js";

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
