import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { quadify } from "../../../plugins/model-editor/ui/quadify.js";

/** A flat 2x2 grid of unit squares in the z=0 plane, 9 shared corners, 8 triangles, all facing +z. */
function grid() {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 2, 0, 0,
    0, 1, 0, 1, 1, 0, 2, 1, 0,
    0, 2, 0, 1, 2, 0, 2, 2, 0,
  ]);
  const index = new Uint32Array([
    0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4,
    3, 4, 7, 3, 7, 6, 4, 5, 8, 4, 8, 7,
  ]);
  return { positions, index };
}

/** The total area of the triangles in `idx` over `p`. */
function area(p: Float32Array, idx: Uint32Array): number {
  let total = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    total += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return total;
}

test("a flat 2x2 grid becomes 4 quads and no triangles", () => {
  const g = grid();
  const r = quadify(g);
  assert.equal(r.quads.length / 4, 4);
  assert.equal(r.triangles.length, 0);
  assert.equal(r.toTriangles().length, g.index.length);
});

test("a sharp 90-degree fold is not joined", () => {
  // Two triangles sharing an edge, one in the z=0 plane and one standing up in the y=0 plane.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1]);
  const index = new Uint32Array([0, 1, 2, 1, 3, 2]);
  const r = quadify({ positions, index });
  assert.equal(r.quads.length, 0);
  assert.equal(r.triangles.length / 3, 2);
});

test("the round trip back to triangles keeps the same area", () => {
  const g = grid();
  const r = quadify(g);
  assert.ok(Math.abs(area(g.positions, r.toTriangles()) - area(g.positions, g.index)) < 1e-9);
  assert.ok(Math.abs(area(g.positions, g.index) - 4) < 1e-9);
});
