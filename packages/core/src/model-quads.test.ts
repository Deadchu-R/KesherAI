import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { quadsToTris, trisToQuads } from "../../../plugins/model-editor/ui/quads.js";

type Tri = number[];

/** An n x n flat grid in the xy plane, two triangles per cell, facing +z. */
function grid(n: number, z: (x: number, y: number) => number = () => 0) {
  const positions: number[] = [];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) positions.push(x, y, z(x, y));
  const index: number[] = [];
  const v = (x: number, y: number) => y * (n + 1) + x;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) index.push(v(x, y), v(x + 1, y), v(x + 1, y + 1), v(x, y), v(x + 1, y + 1), v(x, y + 1));
  return { positions, index };
}

/** Area-weighted signed area per triangle, summed: the surface's total area (so a round trip can be compared). */
function area(positions: number[], tris: Tri[]) {
  let sum = 0;
  for (const [a, b, c] of tris) {
    const p = (i: number) => positions.slice(i * 3, i * 3 + 3);
    const [pa, pb, pc] = [p(a!), p(b!), p(c!)];
    const u = pb.map((q, i) => q! - pa[i]!), w = pc.map((q, i) => q! - pa[i]!);
    sum += Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!) / 2;
  }
  return sum;
}

test("a flat grid becomes all quads", () => {
  const { positions, index } = grid(4);
  const r = trisToQuads(positions, index);
  assert.equal(r.quads.length, 16);
  assert.equal(r.tris.length, 0);
  for (const q of r.quads) assert.equal(new Set(q).size, 4);
});

test("a seam edge stays split", () => {
  // One unit square as two triangles; vertices 0 and 2 are duplicated (4, 5) on the other triangle with different uvs.
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0];
  const index = [0, 1, 2, 4, 5, 3];
  const flat = trisToQuads(positions, index, { uvs: [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 1] });
  assert.equal(flat.quads.length, 1);
  const seam = trisToQuads(positions, index, { uvs: [0, 0, 1, 0, 1, 1, 0, 1, 0.5, 0, 1, 1] });
  assert.equal(seam.quads.length, 0);
  assert.equal(seam.tris.length, 2);
  const nrm = trisToQuads(positions, index, { normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 1] });
  assert.equal(nrm.quads.length, 0);
});

test("a non-planar pair stays triangles", () => {
  // Fold the square along the diagonal 0-2 by lifting vertex 3 (z = 3): about 72 degrees between the triangles.
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 3];
  const index = [0, 1, 2, 0, 2, 3];
  const r = trisToQuads(positions, index);
  assert.equal(r.quads.length, 0);
  assert.equal(r.tris.length, 2);
  assert.equal(trisToQuads(positions, index, { maxAngle: 89 }).quads.length, 1);
});

test("a concave pair stays triangles", () => {
  // Vertex 3 lies inside the corner, so the quad 0-1-2-3 is an arrowhead.
  const positions = [0, 0, 0, 2, 0, 0, 2, 2, 0, 1.5, 0.5, 0];
  const r = trisToQuads(positions, [0, 1, 2, 0, 2, 3]);
  assert.equal(r.quads.length, 0);
});

test("round trip keeps the same surface", () => {
  const { positions, index } = grid(3, (x, y) => 0.1 * x * y);
  const r = trisToQuads(positions, index);
  assert.ok(r.quads.length > 0);
  const back = quadsToTris(r.quads, positions).concat(r.tris);
  assert.equal(back.length, index.length / 3);
  assert.ok(Math.abs(area(positions, back) - area(positions, Array.from({ length: index.length / 3 }, (_, t) => index.slice(t * 3, t * 3 + 3)))) < 0.2);
  const flat = grid(3);
  const fr = trisToQuads(flat.positions, flat.index);
  const fb = quadsToTris(fr.quads).concat(fr.tris);
  assert.equal(area(flat.positions, fb), 9);
  assert.equal(quadsToTris([[0, 1, 2, 3]]).length, 2);
});
