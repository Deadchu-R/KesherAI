import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { CollisionError, SHAPES, hullsShape, shapeVolume } from "../../../plugins/model-editor/ui/collision.js";

type Mesh = { positions: number[]; index: number[] };
type Hull = { positions: Float32Array; index: Uint32Array };
/** A closed box as 12 triangles (corner i is x + 2y + 4z by bits). */
function box(mesh: Mesh, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
  const b = mesh.positions.length / 3;
  for (const z of [z0, z1]) for (const y of [y0, y1]) for (const x of [x0, x1]) mesh.positions.push(x, y, z);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  for (const [a, c, d, e] of quads) mesh.index.push(b + a!, b + c!, b + d!, b + a!, b + d!, b + e!);
}
const cube = (): Mesh => { const m: Mesh = { positions: [], index: [] }; box(m, 0, 0, 0, 2, 2, 2); return m; };
/** An L: a 4 x 1 bar and a 1 x 3 bar on top of its left end, 1 thick. */
const ell = (): Mesh => { const m: Mesh = { positions: [], index: [] }; box(m, 0, 0, 0, 4, 1, 1); box(m, 0, 1, 0, 1, 4, 1); return m; };
const inside = (h: Hull, pt: number[], slack = 1e-4) => {
  for (let t = 0; t < h.index.length; t += 3) {
    const a = h.index[t]! * 3, b = h.index[t + 1]! * 3, c = h.index[t + 2]! * 3, p = h.positions;
    const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!], v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const nn = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!], l = Math.hypot(nn[0]!, nn[1]!, nn[2]!);
    if ((nn[0]! * (pt[0]! - p[a]!) + nn[1]! * (pt[1]! - p[a + 1]!) + nn[2]! * (pt[2]! - p[a + 2]!)) / l > slack) return false;
  }
  return true;
};

test("a cube gives one hull", () => {
  const m = cube(), r = hullsShape(Float32Array.from(m.positions), Uint32Array.from(m.index));
  assert.equal(r.type, "hulls");
  assert.equal(r.hulls.length, 1);
  assert.ok(Math.abs(shapeVolume(r.hulls[0]) - 8) < 1e-3);
});

test("an L gives two or more hulls that hold every corner", () => {
  const m = ell(), pos = Float32Array.from(m.positions), r = hullsShape(pos, Uint32Array.from(m.index));
  assert.ok(r.hulls.length >= 2);
  for (let i = 0; i < pos.length; i += 3) assert.ok(r.hulls.some((h: Hull) => inside(h, [pos[i]!, pos[i + 1]!, pos[i + 2]!])), `corner ${i / 3} is in no hull`);
  const total = r.hulls.reduce((s: number, h: Hull) => s + shapeVolume(h), 0);
  assert.ok(total < 7.9, `hulls hold ${total}, the single hull holds 8`);
});

test("limits are respected", () => {
  const m = ell(), pos = Float32Array.from(m.positions), idx = Uint32Array.from(m.index);
  assert.equal(hullsShape(pos, idx, { maxHulls: 1 }).hulls.length, 1);
  for (const h of hullsShape(pos, idx, { maxHulls: 4, maxCorners: 8 }).hulls) assert.ok(h.positions.length / 3 <= 8);
  assert.ok(hullsShape(pos, idx, { maxHulls: 999 }).hulls.length <= 32);
});

test("bad input is refused and SHAPES is unchanged", () => {
  assert.throws(() => hullsShape(Float32Array.from(cube().positions), Uint32Array.from([0, 1, 99])), CollisionError);
  assert.ok(!SHAPES.includes("hulls"));
});
