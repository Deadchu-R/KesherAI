import { test } from "node:test";
import assert from "node:assert/strict";
import { lodChain, lodName } from "../ui/lod.js";

test("builds LOD1–LOD3 from the original mesh at the editor's default ratios", () => {
  const size = 16;
  const positions = [], index = [];
  for (let z = 0; z <= size; z++) for (let x = 0; x <= size; x++) {
    positions.push(x, 0, z);
    if (x === size || z === size) continue;
    const a = z * (size + 1) + x, b = a + 1, c = a + size + 1, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  const original = { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
  const levels = lodChain(original);
  assert.deepEqual([lodName("Terrain", 0), ...levels.map(({ level }) => lodName("Terrain", level))],
    ["Terrain_LOD0", "Terrain_LOD1", "Terrain_LOD2", "Terrain_LOD3"]);
  assert.deepEqual(levels.map(({ ratio }) => ratio), [0.5, 0.25, 0.1]);
  let previous = index.length / 3;
  for (const { mesh, ratio } of levels) {
    const triangles = mesh.index.length / 3;
    assert.equal(mesh.trisBefore, index.length / 3);
    assert.equal(triangles, mesh.trisAfter);
    assert.ok(triangles < previous);
    assert.ok(triangles <= Math.ceil(mesh.trisBefore * ratio));
    previous = triangles;
  }
  assert.deepEqual(original.positions, Float32Array.from(positions));
  assert.deepEqual(original.index, Uint32Array.from(index));
});
