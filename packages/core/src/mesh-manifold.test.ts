import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { ManifoldError, analyzeManifold, repairManifold } from "../../../plugins/model-editor/ui/mesh-manifold.js";

/** A unit cube from 8 shared corners, 12 triangles, all facing outwards (counter-clockwise seen from outside). */
function cube() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const index = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { positions, index };
}

test("a clean cube has no non-manifold edges or vertices and repair leaves it unchanged", () => {
  const c = cube();
  const a = analyzeManifold(c);
  assert.equal(a.nonManifoldEdges, 0);
  assert.equal(a.nonManifoldVertices, 0);
  assert.equal(a.boundaryEdges, 0);
  assert.equal(a.edges, 18);
  const r = repairManifold(c);
  assert.equal(r.split, 0);
  assert.equal(r.separated, 0);
  assert.deepEqual([...r.index], [...c.index]);
  assert.deepEqual([...r.positions], [...c.positions]);
  assert.equal(analyzeManifold(r).nonManifoldEdges, 0);
  assert.equal(analyzeManifold(r).nonManifoldVertices, 0);
});

test("a bow-tie vertex is split into one copy per fan", () => {
  // Two triangles that meet only at corner 0 (the origin): no shared edge, so the corner joins two fans.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0, 3, 0, 0]);
  const index = new Uint32Array([0, 1, 2, 0, 3, 4]);
  const a = analyzeManifold({ positions, index });
  assert.equal(a.nonManifoldVertices, 1);
  assert.equal(a.nonManifoldEdges, 0);
  const r = repairManifold({ positions, index });
  assert.equal(r.split, 1);
  assert.equal(r.positions.length / 3, 7);
  assert.equal(analyzeManifold(r).nonManifoldVertices, 0);
  assert.equal(analyzeManifold(r).nonManifoldEdges, 0);
  assert.deepEqual([...r.positions.subarray(18, 21)], [0, 0, 0], "the new corner sits at the same place");
  assert.deepEqual([...r.index], [0, 1, 2, 6, 3, 4]);
  assert.deepEqual([...positions], [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0, 3, 0, 0], "the input is not changed");
});

test("three faces on one edge are separated so no edge is shared by more than two", () => {
  // Three triangles all using the edge 0-1, fanning out from it.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0]);
  const index = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 1, 4]);
  const a = analyzeManifold({ positions, index });
  assert.equal(a.nonManifoldEdges, 1);
  assert.equal(a.nonManifoldVertices, 0);
  const r = repairManifold({ positions, index });
  assert.equal(r.separated, 1);
  assert.equal(r.split, 1, "the separated face leaves the other end joining two fans, so it is split too");
  assert.equal(r.positions.length / 3, 7);
  assert.equal(analyzeManifold(r).nonManifoldEdges, 0);
  assert.equal(analyzeManifold(r).nonManifoldVertices, 0);
  assert.deepEqual([...r.index], [0, 1, 2, 0, 1, 3, 5, 6, 4]);
  assert.deepEqual([...r.positions.subarray(15, 18)], [0, 0, 0], "the new corner sits at the same place");
});

test("uv and normals go along with a split corner", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0, 3, 0, 0]);
  const uv = new Float32Array([0, 0, 1, 0, 0, 1, 0.5, 0.5, 1, 1, 0.25, 0.75]);
  const normals = new Float32Array(18).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0));
  const r = repairManifold({ positions, index: new Uint32Array([0, 1, 2, 0, 3, 4]), uv, normals });
  assert.equal(r.uv!.length, 14);
  assert.equal(r.normals!.length, 21);
  assert.deepEqual([...r.uv!.subarray(12, 14)], [0, 0], "the copy keeps the corner's uv");
  assert.deepEqual([...r.normals!.subarray(18, 21)], [0, 0, 1], "the copy keeps the corner's normal");
});

test("broken input is refused", () => {
  assert.throws(() => repairManifold({ positions: new Float32Array([0, NaN, 0]) }), (e: unknown) => e instanceof ManifoldError && e.code === "input");
  assert.throws(() => repairManifold({ positions: new Float32Array(0) }), ManifoldError);
  assert.throws(() => analyzeManifold({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), index: new Uint32Array([0, 1, 9]) }), ManifoldError);
});

test("a bow-tie whose second fan has two triangles splits into one copy per fan", () => {
  // Corner 0 joins triangle (0,1,2) and a fan (0,3,4),(0,4,5) sharing edge 0-4.
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0, 3, 0, 0, 3, 1, 0,
  ]);
  const index = new Uint32Array([0, 1, 2, 0, 3, 4, 0, 4, 5]);
  const a = analyzeManifold({ positions, index });
  assert.equal(a.nonManifoldVertices, 1);
  const r = repairManifold({ positions, index });
  assert.equal(r.split, 1);
  assert.equal(r.positions.length / 3, 8);
  assert.equal(analyzeManifold(r).nonManifoldVertices, 0);
  assert.equal(analyzeManifold(r).nonManifoldEdges, 0);
  assert.deepEqual([...r.index], [0, 1, 2, 7, 3, 4, 7, 4, 5], "the fan shares one copy of the corner");
});

test("four faces on one edge separate the two extras", () => {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 1, 1, 0,
  ]);
  const index = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 1, 4, 0, 1, 5]);
  const r = repairManifold({ positions, index });
  assert.equal(r.separated, 2);
  assert.equal(analyzeManifold(r).nonManifoldEdges, 0);
  assert.equal(analyzeManifold(r).nonManifoldVertices, 0);
});
