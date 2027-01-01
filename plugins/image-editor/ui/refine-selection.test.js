import { test } from "node:test";
import assert from "node:assert/strict";
import { rasterizeSelection, trimapFromMask, selectionToTrimap } from "./refine-selection.js";

const rows = (m, w) => Array.from({ length: m.length / w }, (_, y) => [...m.slice(y * w, y * w + w)].join(""));
const count = (m, v) => Array.from(m).filter((x) => x === v).length;

test("rect rasterizes to the pixels whose centres fall inside it", () => {
  const m = rasterizeSelection({ type: "rect", x: 1, y: 1, w: 2, h: 2 }, 5, 5);
  assert.deepEqual(rows(m, 5), ["00000", "01100", "01100", "00000", "00000"]);
  // Fractional corners still cover the same pixels; a zero-size rect selects nothing.
  assert.equal(count(rasterizeSelection({ type: "rect", x: 1.2, y: 1.2, w: 1.6, h: 1.6 }, 5, 5), 1), 4);
  assert.equal(count(rasterizeSelection({ type: "rect", x: 0, y: 0, w: 0, h: 3 }, 5, 5), 1), 0);
});

test("ellipse rasterizes by the pixel centre, corners cut off", () => {
  const m = rasterizeSelection({ type: "ellipse", cx: 2, cy: 2, rx: 2, ry: 2 }, 5, 5);
  assert.deepEqual(rows(m, 5), ["01100", "11110", "11110", "01100", "00000"]);
  assert.equal(count(rasterizeSelection({ type: "ellipse", cx: 2, cy: 2, rx: 0, ry: 2 }, 5, 5), 1), 0);
});

test("lasso rasterizes a closed polygon by even-odd ray casting", () => {
  const m = rasterizeSelection({ type: "lasso", points: [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 1, y: 4 }] }, 5, 5);
  assert.deepEqual(rows(m, 5), ["00000", "01100", "01000", "00000", "00000"]);
  assert.equal(count(rasterizeSelection({ type: "lasso", points: [{ x: 1, y: 1 }, { x: 4, y: 1 }] }, 5, 5), 1), 0, "two points are not a polygon");
});

test("a mask array is copied, and a wrong length selects nothing", () => {
  const src = new Uint8Array([1, 0, 1, 0]);
  assert.deepEqual([...rasterizeSelection({ type: "mask", mask: src }, 2, 2)], [1, 0, 1, 0]);
  assert.deepEqual([...rasterizeSelection({ type: "mask", mask: new Uint8Array(3) }, 2, 2)], [0, 0, 0, 0]);
  assert.deepEqual([...rasterizeSelection(null, 2, 2)], [0, 0, 0, 0]);
  assert.deepEqual([...rasterizeSelection({ type: "nope" }, 2, 2)], [0, 0, 0, 0]);
});

test("trimapFromMask marks a band of the given width round the edge", () => {
  const m = new Uint8Array(25);
  m[12] = 1; // one pixel in the middle of a 5x5
  const band1 = trimapFromMask(m, 5, 5, 1);
  assert.equal(count(band1, 2), 0, "the single pixel is inside the band");
  assert.equal(count(band1, 1), 9, "the 3x3 round it is unknown");
  assert.equal(count(band1, 0), 16);
  const band0 = trimapFromMask(m, 5, 5, 0);
  assert.equal(count(band0, 2), 1);
  assert.equal(count(band0, 1), 0);
  assert.equal(count(band0, 0), 24);
});

test("selectionToTrimap expands and contracts by pixels", () => {
  const rect = { type: "rect", x: 1, y: 1, w: 2, h: 2 };
  assert.equal(count(selectionToTrimap(rect, 5, 5, { expand: 1 }).alpha, 255), 16, "2x2 grown by 1 is 4x4");
  assert.equal(count(selectionToTrimap(rect, 5, 5, { contract: 1 }).alpha, 255), 0, "2x2 shrunk by 1 is gone");
  assert.equal(count(selectionToTrimap(rect, 5, 5).alpha, 255), 4, "no change by default");
});

test("selectionToTrimap feathers into a 0..255 alpha and marks the unknown band", () => {
  const rect = { type: "rect", x: 3, y: 3, w: 3, h: 3 };
  const hard = selectionToTrimap(rect, 9, 9, { feather: 0, unknown: 1 });
  assert.equal(count(hard.alpha, 255), 9);
  assert.ok([...hard.alpha].every((v) => v === 0 || v === 255), "feather 0 is hard");
  assert.equal(count(hard.trimap, 2), 1, "only the centre is far enough from the edge to stay foreground");
  assert.equal(count(hard.trimap, 1), 24, "the 3x3 and the ring round it are unknown");
  assert.equal(count(hard.trimap, 0), 56);

  const soft = selectionToTrimap(rect, 9, 9, { feather: 2, unknown: 1 });
  assert.ok([...soft.alpha].every((v) => v >= 0 && v <= 255), "alpha stays in range");
  assert.ok([...soft.alpha].some((v) => v > 0 && v < 255), "the edge fades");
  assert.equal(soft.alpha[0], 0, "far outside is clear");
  assert.ok(soft.alpha[4 * 9 + 4] > 0 && soft.alpha[4 * 9 + 4] < 255, "the centre is softened, not hard");
  assert.equal(soft.w, 9);
  assert.equal(soft.h, 9);
  assert.equal(soft.alpha.length, 81);
  assert.equal(soft.trimap.length, 81);
});
