import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { quadsToTris, trisToQuads } from "../../../plugins/model-editor/ui/quads.js";

/** A flat grid of n x n cells in the xz plane, two triangles per cell. */
function grid(n: number): { p: number[]; idx: number[] } {
  const p: number[] = [], idx: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) p.push(i, 0, j);
  const at = (i: number, j: number) => j * (n + 1) + i;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) idx.push(at(i, j), at(i, j + 1), at(i + 1, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1));
  return { p, idx };
}

test("a triangulated grid becomes all quads", () => {
  const { p, idx } = grid(4);
  const r = trisToQuads(p, idx);
  assert.equal(r.quads.length, 16);
  assert.equal(r.tris.length, 0);
  assert.deepEqual(r.stats, { tris: 32, quads: 16, left: 0 });
  assert.deepEqual(trisToQuads(p, idx), r);
});

test("a sharp 90 degree fold stays split", () => {
  // Two triangles meeting at a right angle along the edge 0-1.
  const p = [0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 0];
  const r = trisToQuads(p, [0, 1, 2, 1, 0, 3]);
  assert.equal(r.quads.length, 0);
  assert.equal(r.tris.length, 2);
  // Two flat cells folded along the middle line pair only inside each cell.
  const f = [0, 0, 0, 1, 0, 0, 2, 1, 0, 0, 0, 1, 1, 0, 1, 2, 1, 1];
  const g = trisToQuads(f, [0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5], { maxFaceAngle: 20 });
  assert.equal(g.quads.length + g.tris.length / 2, 2);
});

test("a seam stops pairing", () => {
  const p = [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1];
  const idx = [0, 1, 2, 2, 1, 3];
  assert.equal(trisToQuads(p, idx, { uv: new Float32Array(8) }).quads.length, 1);
  // The second triangle gets its own corners with other uv.
  const p2 = [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1];
  const uv = new Float32Array([0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1].map((v, i) => (i >= 6 ? v + 0.5 : v)));
  assert.equal(trisToQuads(p2, [0, 1, 2, 3, 4, 5], { uv }).quads.length, 0);
});

test("quadsToTris round-trips the triangle count", () => {
  const { p, idx } = grid(3);
  const r = trisToQuads(p, idx);
  assert.equal(quadsToTris(r.quads, r.tris, p).length, idx.length);
  // The shorter diagonal of a long thin quad.
  const out = quadsToTris([[0, 1, 2, 3]], [], [0, 0, 0, 1, 0, 0, 3, 0, 1, 0, 0, 1]);
  assert.equal(out.length, 6);
});
