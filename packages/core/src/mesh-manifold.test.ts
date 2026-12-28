import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { repairNonManifold } from "../../../plugins/model-editor/ui/mesh-manifold.js";

/** Counts undirected edges used by more than two faces, and corners whose faces form more than one fan. */
function problems(index: Uint32Array): { edges: number; corners: number } {
  const edgeFaces = new Map<string, number>();
  const around = new Map<number, number[][]>();
  for (let t = 0; t < index.length; t += 3) {
    const tri = [index[t]!, index[t + 1]!, index[t + 2]!];
    for (let k = 0; k < 3; k++) {
      const a = tri[k]!, b = tri[(k + 1) % 3]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edgeFaces.set(key, (edgeFaces.get(key) ?? 0) + 1);
      const l = around.get(a) ?? [];
      l.push(tri);
      around.set(a, l);
    }
  }
  let corners = 0;
  for (const [v, tris] of around) {
    const parts: number[][] = [];
    for (const tri of tris) {
      const ends = tri.filter((x) => x !== v);
      const hit = parts.filter((p) => ends.some((e) => p.includes(e)));
      const merged = [...new Set([...ends, ...hit.flat()])];
      for (const h of hit) parts.splice(parts.indexOf(h), 1);
      parts.push(merged);
    }
    if (parts.length > 1) corners++;
  }
  return { edges: [...edgeFaces.values()].filter((n) => n > 2).length, corners };
}

test("a bow-tie (two triangles meeting at one corner) is split into two corners", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0]);
  const index = new Uint32Array([0, 1, 2, 0, 3, 4]);
  assert.equal(problems(index).corners, 1);
  const r = repairNonManifold({ positions, index });
  assert.equal(r.corners, 1);
  assert.equal(r.edges, 0);
  assert.equal(r.split, 1);
  assert.equal(r.positions.length, 18);
  assert.deepEqual([...r.positions.slice(15, 18)], [0, 0, 0]);
  assert.deepEqual(problems(r.index), { edges: 0, corners: 0 });
  assert.equal(positions.length, 15); // the input is untouched
});

test("an edge with three faces keeps two and splits the third off", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1]);
  const index = new Uint32Array([0, 1, 2, 1, 0, 3, 0, 1, 4]);
  assert.equal(problems(index).edges, 1);
  const r = repairNonManifold({ positions, index, uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1, 0.5, 0.5]) });
  assert.equal(r.edges, 1);
  assert.equal(r.split, 2);
  assert.deepEqual(problems(r.index), { edges: 0, corners: 0 });
  assert.equal(r.uv.length, 14);
  assert.deepEqual([...r.uv.slice(10, 14)], [0, 0, 1, 0]); // copies keep the uv of their source corner
});

test("a clean mesh comes out the same", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const index = new Uint32Array([0, 1, 2, 2, 1, 3]);
  const r = repairNonManifold({ positions, index });
  assert.equal(r.split, 0);
  assert.deepEqual([...r.index], [...index]);
  assert.deepEqual([...r.positions], [...positions]);
});
