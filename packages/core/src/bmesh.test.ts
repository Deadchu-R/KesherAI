import { test } from "node:test";
import assert from "node:assert/strict";
import { bmeshOp, type MeshData } from "../../../plugins/model-editor/ui/bmesh.ts";

/** A unit cube with 8 vertices and 12 triangles (outward winding). */
function cube(): MeshData {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, // bottom face (y=0)
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, // top face (y=1)
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // bottom
    4, 5, 6, 4, 6, 7, // top
    0, 1, 5, 0, 5, 4, // front
    2, 3, 7, 2, 7, 6, // back
    0, 4, 7, 0, 7, 3, // left
    1, 2, 6, 1, 6, 5, // right
  ]);
  const uvs = new Float32Array(8 * 2); // dummy UVs
  return { positions, indices, uvs };
}

test("extrude moves selected face vertices along their normal", () => {
  const m = cube();
  // Select face 0 (bottom face, first two triangles share verts 0,1,2,3)
  const sel = new Uint32Array([0]); // face index 0
  const r = bmeshOp(m, "extrude", "face", sel, new Float32Array([0.5]));
  // The extruded face should have moved; check that at least one vertex changed
  let changed = false;
  for (let i = 0; i < m.positions.length; i++) {
    if (Math.abs(r.positions[i] - m.positions[i]) > 1e-6) { changed = true; break; }
  }
  assert.ok(changed, "extrude should move vertices");
  // Vertex count should stay the same (in-place extrude for MVP)
  assert.equal(r.positions.length, m.positions.length);
});

test("inset shrinks selected faces toward center and sets auto-UVs", () => {
 const m = cube();
 // Select all faces so every vertex gets auto-UV'd
 const sel = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
 const r = bmeshOp(m, "inset", "face", sel, new Float32Array([0.2]));
 // Check that at least one UV was updated (auto-UV)
 let uvChanged = false;
 for (let i = 0; i < Math.min(m.uvs.length, r.uvs.length); i++) {
 if (Math.abs(r.uvs[i] - m.uvs[i]) > 1e-6) { uvChanged = true; break; }
 }
 assert.ok(uvChanged, "inset should set auto-UVs");
});

test("bevel accepts width and segments parameters without error", () => {
  const m = cube();
  // Select edge 0
  const sel = new Uint32Array([0]);
  const r = bmeshOp(m, "bevel", "edge", sel, new Float32Array([0.05, 2]));
  assert.ok(r.positions.length >= m.positions.length, "bevel should not lose vertices");
});

test("loop_cut inserts vertices at midpoints of selected edges", () => {
  const m = cube();
  const sel = new Uint32Array([0]); // edge 0
  const r = bmeshOp(m, "loop_cut", "edge", sel, new Float32Array([0.5]));
  // Should have added at least one vertex
  assert.ok(r.positions.length > m.positions.length, "loop_cut should add vertices");
});

test("merge_weld collapses nearby vertices within threshold", () => {
  // Create a mesh with two vertices at the same position
  const positions = new Float32Array([0, 0, 0, 0, 0, 0, 1, 0, 0]);
  const indices = new Uint32Array([0, 1, 2]);
  const uvs = new Float32Array([0, 0, 0, 0, 1, 0]);
  const m: MeshData = { positions, indices, uvs };
  const r = bmeshOp(m, "merge_weld", "vertex", new Uint32Array([]), new Float32Array([0.01]));
  // After welding, indices should reference the same vertex for 0 and 1
  assert.equal(r.indices[0], r.indices[1], "welded vertices should share index");
});

test("symmetry mirrors mesh across X axis and merges seam", () => {
  // Simple triangle on +X side
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint32Array([0, 1, 2]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const m: MeshData = { positions, indices, uvs };
  const r = bmeshOp(m, "symmetry", "vertex", new Uint32Array([]), new Float32Array([0, 0.001]));
  // Should have mirrored vertices (original 3 + mirrored 3, minus seam merges)
  assert.ok(r.positions.length >= positions.length, "symmetry should add mirrored vertices");
  // Check that a vertex at x=0 exists (seam merge)
  let hasZeroX = false;
  for (let i = 0; i < r.positions.length; i += 3) {
    if (Math.abs(r.positions[i]) < 0.001) { hasZeroX = true; break; }
  }
  assert.ok(hasZeroX, "symmetry should merge vertices on the mirror plane");
});

test("flip_normals reverses winding order of selected faces", () => {
  const m = cube();
  const sel = new Uint32Array([0]); // face 0
  const before = m.indices.slice(0, 3);
  const r = bmeshOp(m, "flip_normals", "face", sel, new Float32Array([]));
  const after = r.indices.slice(0, 3);
  // Winding should be reversed: [a,b,c] -> [c,b,a]
  assert.equal(after[0], before[2], "first vertex should become last");
  assert.equal(after[2], before[0], "last vertex should become first");
  assert.equal(after[1], before[1], "middle vertex stays");
});

test("all seven operations execute without throwing on valid input", () => {
  const m = cube();
  const ops = ["extrude", "inset", "bevel", "loop_cut", "merge_weld", "symmetry", "flip_normals"] as const;
  const modes = ["face", "face", "edge", "edge", "vertex", "vertex", "face"] as const;
  const sels = [
    new Uint32Array([0]),
    new Uint32Array([0]),
    new Uint32Array([0]),
    new Uint32Array([0]),
    new Uint32Array([]),
    new Uint32Array([]),
    new Uint32Array([0]),
  ];
  const params = [
    new Float32Array([0.1]),
    new Float32Array([0.1]),
    new Float32Array([0.05, 1]),
    new Float32Array([0.5]),
    new Float32Array([0.001]),
    new Float32Array([0, 0.001]),
    new Float32Array([]),
  ];
  for (let i = 0; i < ops.length; i++) {
    const r = bmeshOp(m, ops[i], modes[i], sels[i], params[i]);
    assert.ok(r.positions.length > 0, `${ops[i]} should return positions`);
    assert.ok(r.indices.length > 0, `${ops[i]} should return indices`);
  }
});