import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CleanApi } from "./model-clean-tool.js";

const api = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/mesh-clean.js")).href)) as CleanApi;

/**
 * Checks a mesh by corner identity (a split place counts as separate): edges with more than two triangles, and corners whose
 * triangles do not form one fan.
 */
function problems(index: Uint32Array): { heavy: number; bowties: number } {
  const edges = new Map<string, number>(), around = new Map<number, number[]>();
  const tc = index.length / 3;
  for (let t = 0; t < tc; t++) for (let k = 0; k < 3; k++) {
    const a = index[t * 3 + k]!, b = index[t * 3 + (k + 1) % 3]!, e = a < b ? `${a}|${b}` : `${b}|${a}`;
    edges.set(e, (edges.get(e) ?? 0) + 1);
    around.set(a, [...(around.get(a) ?? []), t]);
  }
  let bowties = 0;
  for (const [c, tris] of around) {
    const parent = new Map(tris.map((t) => [t, t]));
    const find = (t: number): number => (parent.get(t) === t ? t : find(parent.get(t)!));
    const other = new Map<number, number>();
    for (const t of tris) for (let k = 0; k < 3; k++) {
      const x = index[t * 3 + k]!;
      if (x === c) continue;
      const j = other.get(x);
      if (j === undefined) other.set(x, t); else parent.set(find(t), find(j));
    }
    if (new Set(tris.map(find)).size > 1) bowties++;
  }
  return { heavy: [...edges.values()].filter((n) => n > 2).length, bowties };
}

// Corners 0-4: three triangles on the edge 0-1. Corners 5-9: two triangles that only meet at corner 5 (a bow tie).
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, -1, 5, 0, 0, 5, 1, 0, 6, 0, 0, 5, -1, 0, 4, 0, 0]);
const index = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 1, 4, 5, 6, 7, 5, 8, 9]);

test("repairNonManifold makes a three-face edge and a bow-tie corner manifold", () => {
  assert.deepEqual(problems(index), { heavy: 1, bowties: 1 });
  const r = api.repairNonManifold({ positions, index });
  assert.equal(r.edges, 1);
  assert.equal(r.bowties, 1);
  assert.equal(r.index.length, index.length);
  assert.deepEqual(problems(r.index), { heavy: 0, bowties: 0 });
  assert.equal(r.positions.length, (positions.length / 3 + r.added) * 3);
  // every copy sits where the corner it copies sits
  for (let t = 0; t < index.length; t++) {
    const o = index[t]! * 3, c = r.index[t]! * 3;
    assert.deepEqual([...r.positions.subarray(c, c + 3)], [...positions.subarray(o, o + 3)]);
  }
});

test("repairNonManifold keeps uv and normals for the copies, and leaves a manifold mesh alone", () => {
  const uv = new Float32Array(positions.length / 3 * 2).map((_, i) => i);
  const r = api.repairNonManifold({ positions, index, uv });
  assert.equal(r.uv?.length, (positions.length / 3 + r.added) * 2);
  const ok = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), index: new Uint32Array([0, 1, 2, 2, 1, 3]) };
  const same = api.repairNonManifold(ok);
  assert.deepEqual([same.edges, same.bowties, same.added], [0, 0, 0]);
  assert.deepEqual([...same.index], [...ok.index]);
});
