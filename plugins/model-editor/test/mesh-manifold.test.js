import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, cleanMesh, countNonManifold, repairNonManifold } from "../ui/mesh-clean.js";

const CUBE_P = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
const CUBE_I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];

/** Two unit cubes that touch along one edge (x = 1, y = 1), as 16 separate corners. */
function twoCubes() {
  const positions = [...CUBE_P];
  for (let i = 0; i < 8; i++) positions.push(CUBE_P[i * 3] + 1, CUBE_P[i * 3 + 1] + 1, CUBE_P[i * 3 + 2]);
  return { positions: new Float32Array(positions), index: new Uint32Array([...CUBE_I, ...CUBE_I.map((i) => i + 8)]) };
}

/** Two triangles that meet only at the corner 0 (a bow-tie). */
function bowTie() {
  return { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0]), index: new Uint32Array([0, 1, 2, 0, 3, 4]) };
}

test("analyze counts the shared edge of two cubes and the bow-tie corner", () => {
  const c = analyze(twoCubes());
  assert.equal(c.nonManifoldEdges, 1);
  assert.equal(c.nonManifoldCorners, 0);
  const b = analyze(bowTie());
  assert.equal(b.nonManifoldEdges, 0);
  assert.equal(b.nonManifoldCorners, 1);
  const ok = analyze({ positions: new Float32Array(CUBE_P), index: new Uint32Array(CUBE_I) });
  assert.deepEqual([ok.nonManifoldEdges, ok.nonManifoldCorners], [0, 0]);
});

test("two cubes on an edge: the extra faces go and the touching corners are split", () => {
  const r = repairNonManifold(twoCubes());
  assert.equal(r.edges, 1);
  assert.equal(r.trisRemoved, 2);
  assert.equal(r.index.length / 3, 22);
  assert.equal(r.corners, 0, "the cubes have their own corners, so nothing is left to split");
  assert.equal(r.positions.length / 3, 16);
  assert.deepEqual(countNonManifold(r), { edges: 0, corners: 0 });
  const again = repairNonManifold(r);
  assert.deepEqual([again.edges, again.corners, again.trisRemoved, again.added], [0, 0, 0, 0]);
});

test("two cubes that share their edge corners: the edge is fixed and the shared corners are split", () => {
  const p = [...CUBE_P];
  // Cube B reuses A's corners 2 and 6 (x = 1, y = 1) and has its own other six.
  const own = [], map = new Map([[0, 2], [4, 6]]);
  let next = 8;
  for (let i = 0; i < 8; i++) if (!map.has(i)) { map.set(i, next++); p.push(CUBE_P[i * 3] + 1, CUBE_P[i * 3 + 1] + 1, CUBE_P[i * 3 + 2]); }
  own.push(...CUBE_I.map((i) => map.get(i)));
  const m = { positions: new Float32Array(p), index: new Uint32Array([...CUBE_I, ...own]) };
  assert.deepEqual(countNonManifold(m), { edges: 1, corners: 0 }, "the fans are still joined through the shared edge");
  const r = repairNonManifold(m);
  assert.equal(r.edges, 1);
  assert.equal(r.trisRemoved, 2);
  assert.equal(r.corners, 2);
  assert.equal(r.added, 2);
  assert.deepEqual(countNonManifold(r), { edges: 0, corners: 0 });
});

test("the bow-tie corner is duplicated, with its uv and normal, and nothing is removed", () => {
  const m = bowTie();
  const uv = new Float32Array([0.5, 0.5, 1, 0, 0, 1, 0, 0, 1, 1]), normals = new Float32Array(15);
  for (let i = 0; i < 5; i++) normals[i * 3 + 2] = 1;
  const r = repairNonManifold({ ...m, uv, normals });
  assert.equal(r.corners, 1);
  assert.equal(r.added, 1);
  assert.equal(r.trisRemoved, 0);
  assert.equal(r.index.length, 6);
  assert.notEqual(r.index[0], r.index[3]);
  assert.deepEqual(Array.from(r.positions.subarray(15, 18)), [0, 0, 0]);
  assert.equal(r.uv.length, 12);
  assert.equal(r.normals.length, 18);
  assert.deepEqual(countNonManifold(r), { edges: 0, corners: 0 });
  assert.equal(m.positions.length, 15, "the input is not changed");
});

test("a clean cube is returned the same, and cleanMesh results do not depend on the repair", () => {
  const cube = { positions: new Float32Array(CUBE_P), index: new Uint32Array(CUBE_I) };
  const r = repairNonManifold(cube);
  assert.deepEqual([r.edges, r.corners, r.trisRemoved, r.added], [0, 0, 0, 0]);
  assert.deepEqual(Array.from(r.index), CUBE_I);
  assert.equal(Object.hasOwn(cleanMesh(cube), "edges"), false);
});
