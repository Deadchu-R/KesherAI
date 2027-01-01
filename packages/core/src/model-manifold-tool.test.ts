import { test } from "node:test";
import assert from "node:assert/strict";
import { findManifoldIssues, repairManifold, type IndexedMesh } from "./model-manifold-tool.js";
import { CUBE_I, CUBE_P } from "./model-fixture.js";

/** The unit cube from the fixture, as a plain mesh. */
const cube = (): IndexedMesh => ({ positions: [...CUBE_P], indices: [...CUBE_I] });

/** The cube without its last two triangles: a square hole in the top. */
const cubeWithHole = (): IndexedMesh => ({ positions: [...CUBE_P], indices: CUBE_I.slice(0, 30) });

/** Two cubes sharing only vertex 0 (a bow-tie vertex). */
function twoCubesSharingVertex(): IndexedMesh {
  const positions = [...CUBE_P];
  const indices = [...CUBE_I];
  const offset = 8;
  for (let i = 0; i < CUBE_P.length; i += 3) positions.push(CUBE_P[i]! + 2, CUBE_P[i + 1]!, CUBE_P[i + 2]!);
  for (const v of CUBE_I) indices.push(v === 0 ? 0 : v + offset);
  return { positions, indices };
}

test("a closed cube has no issues", () => {
  assert.deepEqual(findManifoldIssues(cube()), []);
});

test("a cube with a hole reports its four boundary edges", () => {
  const issues = findManifoldIssues(cubeWithHole());
  assert.equal(issues.length, 4);
  assert.ok(issues.every((i) => i.kind === "boundary-edge"));
  assert.deepEqual(
    issues.map((i) => (i.kind === "boundary-edge" ? [i.a, i.b] : [])).sort((x, y) => x[0] - y[0] || x[1] - y[1]),
    [[1, 2], [1, 5], [2, 6], [5, 6]],
  );
});

test("an edge used by three faces is a multi-edge", () => {
  const mesh = cube();
  mesh.indices.push(0, 2, 1);
  const issues = findManifoldIssues(mesh);
  assert.ok(issues.some((i) => i.kind === "multi-edge" && i.a === 0 && i.b === 2 && i.faces.length === 3));
});

test("two cubes sharing one vertex report a bow-tie vertex", () => {
  const issues = findManifoldIssues(twoCubesSharingVertex());
  assert.deepEqual(issues.filter((i) => i.kind === "bow-tie-vertex"), [{ kind: "bow-tie-vertex", vertex: 0, components: 2 }]);
});

test("a repeated corner and a repeated face are degenerate and duplicate", () => {
  const mesh = cube();
  mesh.indices.push(0, 0, 1, 0, 2, 1);
  const issues = findManifoldIssues(mesh);
  assert.ok(issues.some((i) => i.kind === "degenerate-face" && i.face === 12));
  assert.ok(issues.some((i) => i.kind === "duplicate-face" && i.face === 13 && i.firstFace === 0));
});

test("a face turned the wrong way disagrees with its neighbours", () => {
  const mesh = cube();
  mesh.indices[0] = 0;
  mesh.indices[1] = 1;
  mesh.indices[2] = 2;
  const issues = findManifoldIssues(mesh);
  assert.ok(issues.some((i) => i.kind === "inconsistent-winding"));
});

test("repair drops degenerate and duplicate faces and keeps the input", () => {
  const mesh = cube();
  mesh.indices.push(0, 0, 1, 0, 2, 1);
  const before = [...mesh.indices];
  const r = repairManifold(mesh);
  assert.deepEqual(mesh.indices, before);
  assert.equal(r.counts.removedDegenerate, 1);
  assert.equal(r.counts.removedDuplicates, 1);
  assert.equal(r.mesh.indices.length, 36);
  assert.deepEqual(findManifoldIssues(r.mesh), []);
});

test("repair flips a face so neighbours agree", () => {
  const mesh = cube();
  mesh.indices[0] = 0;
  mesh.indices[1] = 1;
  mesh.indices[2] = 2;
  const r = repairManifold(mesh);
  // The first face keeps its winding, so the one turned face makes the other eleven turn.
  assert.equal(r.counts.flipped, 11);
  assert.deepEqual(findManifoldIssues(r.mesh), []);
});

test("repair fills a small hole with a fan and leaves a big one open", () => {
  const r = repairManifold(cubeWithHole());
  assert.equal(r.counts.filled, 1);
  assert.equal(r.counts.added, 2);
  assert.equal(r.mesh.indices.length, 36);
  assert.deepEqual(findManifoldIssues(r.mesh), []);
  const small = repairManifold(cubeWithHole(), { maxHoleEdges: 3 });
  assert.equal(small.counts.filled, 0);
  assert.equal(small.counts.left, 1);
  assert.equal(small.mesh.indices.length, 30);
});

test("repair can skip every step", () => {
  const mesh = cubeWithHole();
  mesh.indices.push(0, 0, 1);
  const r = repairManifold(mesh, { removeDegenerate: false, removeDuplicates: false, fixWinding: false, fillHoles: false });
  assert.deepEqual(r.counts, { removedDegenerate: 0, removedDuplicates: 0, flipped: 0, filled: 0, added: 0, left: 0 });
  assert.equal(r.mesh.indices.length, mesh.indices.length);
});
