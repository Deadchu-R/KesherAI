import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { QuadError, facesToTriangles, trisToQuads } from "../../../plugins/model-editor/ui/quads.js";

/** An n x n grid of unit squares in the xy plane, each split into two triangles (counter-clockwise seen from +z). */
function grid(n: number): { positions: Float32Array; index: Uint32Array } {
  const p: number[] = [], idx: number[] = [];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) p.push(x, y, 0);
  const at = (x: number, y: number) => y * (n + 1) + x;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) idx.push(at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y), at(x + 1, y + 1), at(x, y + 1));
  return { positions: Float32Array.from(p), index: Uint32Array.from(idx) };
}
/** A cube with 8 shared corners, 12 triangles, facing outward. */
function cube(): { positions: Float32Array; index: Uint32Array } {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 4, 7, 3]];
  const index: number[] = [];
  for (const [a, b, c, d] of faces) index.push(a!, b!, c!, a!, c!, d!);
  return { positions, index: Uint32Array.from(index) };
}

test("a flat grid turns fully into quads", () => {
  const g = grid(4), r = trisToQuads(g.positions, g.index);
  assert.equal(r.quads.length, 16);
  assert.equal(r.triangles.length, 0);
  assert.equal(facesToTriangles(g.positions, r.quads, r.triangles).length, g.index.length);
});

test("a cube becomes 6 quads", () => {
  const c = cube(), r = trisToQuads(c.positions, c.index);
  assert.equal(r.quads.length, 6);
  assert.equal(r.triangles.length, 0);
});

test("a bent pair stays triangles, unless the limit is raised", () => {
  const index = Uint32Array.from([0, 1, 2, 0, 2, 3]);
  const bent = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 1]); // folded along the diagonal, about 55 degrees
  assert.equal(trisToQuads(bent, index).quads.length, 0);
  assert.equal(trisToQuads(bent, index).triangles.length, 2);
  assert.equal(trisToQuads(bent, index, { maxAngle: 90, maxShape: 1 }).quads.length, 1);
});

test("a UV seam or a hard edge is kept", () => {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]); // the diagonal corners are split
  const index = Uint32Array.from([0, 1, 2, 3, 4, 5]);
  assert.equal(trisToQuads(positions, index).quads.length, 1); // no attributes: joined
  const uvs = Float32Array.from([0, 0, 1, 0, 1, 1, 0.5, 0.5, 1, 1, 0, 1]);
  assert.equal(trisToQuads(positions, index, { uvs }).quads.length, 0);
  const normals = Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1]);
  assert.equal(trisToQuads(positions, index, { normals }).quads.length, 0);
});

test("a concave pair is refused", () => {
  const positions = Float32Array.from([0, 0, 0, 2, 0, 0, 0.5, 0.5, 0, 0, 2, 0]); // an arrowhead
  const index = Uint32Array.from([0, 1, 2, 0, 2, 3]);
  const r = trisToQuads(positions, index);
  assert.equal(r.quads.length, 0);
  assert.equal(r.triangles.length, 2);
});

test("a broken mesh is refused", () => {
  assert.throws(() => trisToQuads(new Float32Array(3), new Uint32Array([0, 0, 5])), QuadError);
});
