import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain JS plugin file, no types
import { trisToQuads, quadsToTris } from "../../../plugins/model-editor/ui/quads.js";

/** Triangulated cube with 8 shared corners, outward (counter-clockwise) winding. */
function cube() {
  const positions = Float32Array.from([0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1]);
  const faces = [[0,3,2,1],[4,5,6,7],[0,1,5,4],[2,3,7,6],[1,2,6,5],[3,0,4,7]];
  const index: number[] = [];
  for (const [a, b, c, d] of faces) index.push(a, b, c, a, c, d);
  return { positions, index: Uint32Array.from(index) };
}

/** The triangles as rotation-independent strings that keep winding, sorted. */
function triSet(positions: ArrayLike<number>, index: ArrayLike<number>): string[] {
  const out: string[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const p = [0, 1, 2].map((k) => [0, 1, 2].map((j) => positions[index[i + k] * 3 + j]).join(","));
    const r = p.indexOf([...p].sort()[0]);
    out.push([p[r], p[(r + 1) % 3], p[(r + 2) % 3]].join("|"));
  }
  return out.sort();
}

test("a triangulated cube gives 6 quads and no leftovers", () => {
  const r = trisToQuads(cube());
  assert.equal(r.quads.length, 24);
  assert.equal(r.tris.length, 0);
});

test("a bent pair over the angle limit stays triangles", () => {
  const index = Uint32Array.from([0,1,2, 0,2,3]);
  const flat = trisToQuads({ positions: Float32Array.from([0,0,0, 1,0,0, 1,1,0, 0,1,0]), index });
  assert.equal(flat.quads.length, 4);
  const bent = trisToQuads({ positions: Float32Array.from([0,0,0, 1,0,0, 1,1,0, -0.3,0.5,0.9]), index });
  assert.equal(bent.quads.length, 0);
  assert.equal(bent.tris.length, 6);
});

test("a UV seam edge is not joined", () => {
  const positions = Float32Array.from([0,0,0, 1,0,0, 1,1,0, 0,0,0, 1,1,0, 0,1,0]);
  const index = Uint32Array.from([0,1,2, 3,4,5]);
  const joined = trisToQuads({ positions, index, uv: Float32Array.from([0,0, 1,0, 1,1, 0,0, 1,1, 0,1]) });
  assert.equal(joined.quads.length, 4);
  const seam = trisToQuads({ positions, index, uv: Float32Array.from([0,0, 1,0, 1,1, 0.5,0.5, 1,1, 0,1]) });
  assert.equal(seam.quads.length, 0);
  assert.equal(seam.tris.length, 6);
});

test("back to triangles keeps every position and winding", () => {
  const m = cube();
  const back = quadsToTris(trisToQuads(m));
  assert.equal(back.length, m.index.length);
  assert.deepEqual(triSet(m.positions, back), triSet(m.positions, m.index));
});
