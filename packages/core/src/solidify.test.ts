import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { LIMITS, SolidifyError, shellIndex, solidify } from "../../../plugins/model-editor/ui/solidify.js";

type Mesh = { positions: Float32Array; index: Uint32Array; uv?: Float32Array; normals?: Float32Array };
type Out = Mesh & { trisBefore: number; trisAfter: number; borders: number };

/** A flat n x n grid in the x-z plane, 1 x 1, facing up (+y), with a planar uv and up normals. */
function grid(n: number): Mesh {
  const positions: number[] = [], uv: number[] = [], index: number[] = [], normals: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { positions.push(x / n, 0, z / n); uv.push(x / n, z / n); normals.push(0, 1, 0); }
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index), uv: Float32Array.from(uv), normals: Float32Array.from(normals) };
}
/** A cube from -1 to 1 with 8 shared corners, facing outwards. */
function cube(): Mesh {
  const p = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
  const i = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3];
  return { positions: Float32Array.from(p), index: Uint32Array.from(i) };
}
/** Signed volume (positive = outward). */
function volume(p: Float32Array, idx: Uint32Array): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t]! * 3, idx[t + 1]! * 3, idx[t + 2]! * 3];
    v += (p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) / 6;
  }
  return v;
}

test("a closed cube becomes a hollow shell: the inner cube is exactly the wall's thickness smaller", () => {
  const r = solidify(cube(), 0.1) as Out;
  assert.equal(r.trisBefore, 12);
  assert.equal(r.trisAfter, 24);
  assert.equal(r.borders, 0);
  // Even thickness: the inner corners sit near +-0.9 (a corner's direction is the area-weighted mean of its faces, which a 12 triangle cube does not make a true diagonal).
  assert.ok(Math.abs(volume(r.positions, r.index) - (8 - 1.8 ** 3)) < 0.02, `volume ${volume(r.positions, r.index)}`);
  const inner = Array.from(r.positions.subarray(8 * 3, 16 * 3));
  assert.ok(inner.every((v) => Math.abs(v) < 0.97 && Math.abs(v) > 0.7), "every inner corner lies inside the outer one");
});

test("without even thickness the corners move along their own direction by exactly the thickness", () => {
  const r = solidify(cube(), 0.1, { even: false }) as Out;
  const k = 0.1 / Math.sqrt(3);
  assert.ok(Math.abs(Math.abs(r.positions[8 * 3]!) - (1 - k)) < 1e-4);
});

test("outward puts the new skin outside and keeps the surface where it was", () => {
  const r = solidify(cube(), 0.1, { outward: true }) as Out;
  assert.ok(Math.abs(volume(r.positions, r.index) - (2.2 ** 3 - 8)) < 0.01, `volume ${volume(r.positions, r.index)}`);
  assert.deepEqual(Array.from(r.positions.subarray(0, 24)), Array.from(cube().positions));
});

test("a sheet becomes a slab: walls close every open edge, the volume is area times thickness, uv and normals follow", () => {
  const g = grid(3);
  const r = solidify(g, 0.05) as Out;
  assert.equal(r.borders, 12);
  assert.equal(r.trisAfter, 18 * 2 + 12 * 2);
  assert.ok(Math.abs(volume(r.positions, r.index) - 0.05) < 1e-4, `volume ${volume(r.positions, r.index)}`);
  assert.equal(r.uv!.length / 2, r.positions.length / 3);
  assert.equal(r.normals!.length, r.positions.length);
  // The inner skin's normals are turned round; a wall's normal is flat and points away from the sheet's edge.
  assert.equal(r.normals![16 * 3 + 1], -1);
  const wallStart = 32 * 3;
  assert.ok(Math.abs(Math.hypot(r.normals![wallStart]!, r.normals![wallStart + 1]!, r.normals![wallStart + 2]!) - 1) < 1e-5);
  const up = solidify(g, 0.05, { outward: true }) as Out;
  assert.ok(Math.abs(volume(up.positions, up.index) - 0.05) < 1e-4);
  assert.ok(Array.from(up.positions).filter((_, i) => i % 3 === 1).some((y) => y > 0.049));
});

test("corners at one place move together, so a texture seam does not crack the new skin", () => {
  // Two triangles that share a place but not the corner (a split vertex).
  const m: Mesh = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 1]), index: Uint32Array.from([0, 2, 1, 3, 5, 4]) };
  const r = solidify(m, 0.1) as Out;
  const y = (c: number) => r.positions[(6 + c) * 3 + 1]!;
  assert.equal(y(1), y(3));
  assert.equal(y(2), y(5));
  assert.equal(r.borders, 4, "the shared diagonal is not a border, the square's four sides are");
});

test("junk is refused with a code", () => {
  const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as InstanceType<typeof SolidifyError>).code; } return "none"; };
  assert.equal(code(() => solidify({ positions: new Float32Array(3) }, 1)), "input");
  assert.equal(code(() => solidify(cube(), 0)), "input");
  assert.equal(code(() => solidify(cube(), NaN)), "input");
  assert.equal(code(() => solidify({ positions: cube().positions, index: Uint32Array.from([0, 1, 99]) }, 1)), "input");
  const big = { positions: new Float32Array(9), index: new Uint32Array((LIMITS.tris + 1) * 3) };
  assert.equal(code(() => solidify(big, 1)), "big");
  const input = cube();
  const before = Array.from(input.positions);
  solidify(input, 0.1);
  assert.deepEqual(Array.from(input.positions), before, "the input is never changed");
});

test("shellIndex: the new skin and the walls without the copy of the part's own surface", () => {
  // One triangle: 2 skins of 1 triangle and 3 walls of 2 triangles.
  const mesh = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) };
  for (const outward of [false, true]) {
    const r = solidify(mesh, 0.1, { outward });
    const s = shellIndex(r, outward);
    assert.equal(s.length, (r.trisAfter - r.trisBefore) * 3);
    // No triangle of the shell is the part's own surface (corners 0, 1, 2 in its order).
    for (let f = 0; f < s.length / 3; f++) assert.notDeepEqual([...s.subarray(f * 3, f * 3 + 3)], [0, 1, 2]);
    // The new skin (corners 3..5) is in it.
    assert.ok([...s].some((v) => v >= 3 && v < 6));
  }
});
