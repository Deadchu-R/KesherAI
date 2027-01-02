import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Mesh = { positions: number[]; index: number[]; uv?: number[] };
type Result = { quads: number[][]; tris: number[][] };
type Page = { trisToQuads(m: Mesh, o?: { maxAngleDeg?: number; keepSeams?: boolean }): Result; quadsToTriangles(r: Result): Uint32Array };
const page = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/quads.js")).href)) as Page;

/** A 2x2 grid of unit squares in the XY plane, every square split into two triangles (8 triangles). */
function grid(z: (x: number, y: number) => number = () => 0): Mesh {
  const positions: number[] = [];
  for (let y = 0; y <= 2; y++) for (let x = 0; x <= 2; x++) positions.push(x, y, z(x, y));
  const index: number[] = [];
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    const a = y * 3 + x, b = a + 1, c = a + 3, d = c + 1;
    index.push(a, b, d, a, d, c);
  }
  return { positions, index };
}

function area(m: Mesh, idx: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const p = [0, 1, 2].map((k) => m.positions.slice(idx[i + k] * 3, idx[i + k] * 3 + 3));
    const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]], v = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    out.push(Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2);
  }
  return out.sort((x, y) => x - y);
}

test("a 2x2 grid of split squares gives 4 quads and no triangles", () => {
  const r = page.trisToQuads(grid());
  assert.equal(r.quads.length, 4);
  assert.equal(r.tris.length, 0);
  assert.deepEqual(page.trisToQuads(grid()), r);
});

test("the round trip keeps every triangle's area", () => {
  const m = grid();
  const back = page.quadsToTriangles(page.trisToQuads(m));
  assert.equal(back.length, m.index.length);
  assert.deepEqual(area(m, back), area(m, m.index));
});

test("a sharp fold keeps triangles", () => {
  const folded = grid((x, y) => (x === 2 && y === 2 ? 3 : 0));
  const flat = page.trisToQuads(grid()).quads.length;
  const r = page.trisToQuads(folded, { maxAngleDeg: 30 });
  assert.ok(r.quads.length < flat);
  assert.ok(r.tris.length > 0);
  assert.equal(r.quads.length * 2 + r.tris.length, 8);
});

test("a texture seam keeps triangles unless keepSeams is off", () => {
  const m = grid();
  // Split the first square's diagonal: its second triangle gets its own corners with a shifted texture.
  const n = m.positions.length / 3;
  const uv: number[] = [];
  for (let i = 0; i < n; i++) uv.push((i % 3) / 2, Math.floor(i / 3) / 2);
  const a = m.index[3], b = m.index[4], c = m.index[5];
  m.positions.push(...[a, b, c].flatMap((v) => m.positions.slice(v * 3, v * 3 + 3)));
  uv.push(...[a, b, c].flatMap((v) => [uv[v * 2] + 0.5, uv[v * 2 + 1]]));
  m.index[3] = n; m.index[4] = n + 1; m.index[5] = n + 2;
  m.uv = uv;
  assert.equal(page.trisToQuads(m).quads.length, 3);
  assert.equal(page.trisToQuads(m, { keepSeams: false }).quads.length, 4);
});
