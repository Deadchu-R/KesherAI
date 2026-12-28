import test from "node:test";
import assert from "node:assert/strict";
import { fixManifold, topology } from "./manifold-fix.js";

// By corner id: after the fix the split corners count as different vertices.
const byCorner = (index, n) => topology(index, n);

test("a bow-tie gets one corner per fan, uv and normals copied", () => {
  // two triangles that touch only at corner 0
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0]);
  const uv = Float32Array.from([0, 0, 1, 0, 0, 1, 0.5, 0, 0, 0.5]);
  const normals = Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const mesh = { positions, index: Uint32Array.from([0, 1, 2, 0, 3, 4]), uv, normals };
  assert.equal(byCorner(mesh.index, 5).badVertices, 1);
  const r = fixManifold(mesh);
  assert.equal(r.vertices, 1);
  assert.equal(r.added, 1);
  assert.equal(r.positions.length, 18);
  const t = byCorner(r.index, r.positions.length / 3);
  assert.equal(t.badVertices, 0);
  assert.equal(t.badEdges, 0);
  const c = r.index[3] === 0 ? r.index[0] : r.index[3];
  assert.notEqual(r.index[0], r.index[3]);
  assert.deepEqual(Array.from(r.positions.slice(c * 3, c * 3 + 3)), [0, 0, 0]);
  assert.deepEqual(Array.from(r.uv.slice(5 * 2, 5 * 2 + 2)), [0, 0]);
  assert.deepEqual(Array.from(r.normals.slice(15, 18)), [0, 0, 1]);
});

test("an edge shared by three faces ends with no edge of three", () => {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1]);
  const mesh = { positions, index: Uint32Array.from([0, 1, 2, 0, 1, 3, 0, 1, 4]) };
  assert.equal(byCorner(mesh.index, 5).badEdges, 1);
  const r = fixManifold(mesh);
  assert.equal(r.edges, 1);
  assert.ok(r.added > 0);
  const t = byCorner(r.index, r.positions.length / 3);
  assert.equal(t.badEdges, 0);
  assert.equal(t.badVertices, 0);
  assert.equal(r.index.length, 9);
});

test("a clean mesh comes back unchanged", () => {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const mesh = { positions, index: Uint32Array.from([0, 1, 2, 1, 3, 2]) };
  const r = fixManifold(mesh);
  assert.equal(r.added, 0);
  assert.equal(r.positions, positions);
  assert.deepEqual(Array.from(r.index), [0, 1, 2, 1, 3, 2]);
});

test("a second run changes nothing", () => {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0]);
  const r = fixManifold({ positions, index: Uint32Array.from([0, 1, 2, 0, 3, 4]) });
  assert.equal(fixManifold(r).added, 0);
});

test("a broken mesh is refused", () => {
  assert.throws(() => fixManifold({ positions: new Float32Array(0) }), { code: "input" });
});
