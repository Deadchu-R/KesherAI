import { test } from "node:test";
import assert from "node:assert/strict";
import { projectFromView, viewBasis, ProjectError } from "./model-project-tool.js";

/** A cube from -1 to 1 with eight shared corners (the same shape as model-uv.test.ts). */
function cube(): Float32Array {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1);
  return Float32Array.from(positions);
}

const uvOf = (r: ReturnType<typeof projectFromView>, i: number): [number, number] => [r.uv[i * 2]!, r.uv[i * 2 + 1]!];
const corner = (positions: Float32Array, i: number): [number, number, number] => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];

test("a cube seen from the front fills 0..1, the top at v = 0", () => {
  const c = cube();
  const r = projectFromView(c, [0, 0, 1], [0, 1, 0]);
  assert.equal(r.uv.length, 16);
  assert.deepEqual(r.extent, { width: 2, height: 2 });
  const us = Array.from({ length: 8 }, (_, i) => uvOf(r, i)[0]);
  const vs = Array.from({ length: 8 }, (_, i) => uvOf(r, i)[1]);
  assert.deepEqual([Math.min(...us), Math.max(...us)], [0, 1]);
  assert.deepEqual([Math.min(...vs), Math.max(...vs)], [0, 1]);
  // The corner (1, 1, 1) is the top-right of the picture; (-1, -1, -1) is the bottom-left.
  const topRight = Array.from({ length: 8 }, (_, i) => i).find((i) => corner(c, i).join() === "1,1,1")!;
  const bottomLeft = Array.from({ length: 8 }, (_, i) => i).find((i) => corner(c, i).join() === "-1,-1,-1")!;
  assert.deepEqual(uvOf(r, topRight), [1, 0]);
  assert.deepEqual(uvOf(r, bottomLeft), [0, 1]);
  // The input is not changed.
  assert.deepEqual(Array.from(c), Array.from(cube()));
});

test("a cube seen from an angle keeps the aspect and stays in 0..1", () => {
  const c = cube();
  const r = projectFromView(c, [1, 0.5, 1], [0, 1, 0]);
  assert.equal(r.uv.length, 16);
  for (let i = 0; i < 8; i++) {
    const [u, v] = uvOf(r, i);
    assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, `corner ${i} is in 0..1`);
  }
  // The projected width is the longer side, so it fills 0..1; the height is centred.
  const us = Array.from({ length: 8 }, (_, i) => uvOf(r, i)[0]);
  const vs = Array.from({ length: 8 }, (_, i) => uvOf(r, i)[1]);
  assert.ok(Math.abs(Math.min(...us) + Math.max(...us) - 1) < 1e-9, "the u range is centred on 0.5");
  assert.ok(Math.abs(Math.min(...vs) + Math.max(...vs) - 1) < 1e-9, "the v range is centred on 0.5");
  assert.ok(Math.max(...us) - Math.min(...us) === 1 || Math.max(...vs) - Math.min(...vs) === 1, "the longer side fills 0..1");
  // The basis is orthonormal.
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(Math.abs(dot(r.right, r.forward)) < 1e-9 && Math.abs(dot(r.up, r.forward)) < 1e-9 && Math.abs(dot(r.right, r.up)) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...r.right) - 1) < 1e-9 && Math.abs(Math.hypot(...r.up) - 1) < 1e-9);
});

test("a plate seen from the front is half as tall, from the top", () => {
  const plate = Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]);
  const r = projectFromView(plate, [0, 0, 1], [0, 1, 0]);
  assert.deepEqual([Math.min(...Array.from({ length: 4 }, (_, i) => uvOf(r, i)[0])), Math.max(...Array.from({ length: 4 }, (_, i) => uvOf(r, i)[0]))], [0, 1]);
  assert.deepEqual([Math.min(...Array.from({ length: 4 }, (_, i) => uvOf(r, i)[1])), Math.max(...Array.from({ length: 4 }, (_, i) => uvOf(r, i)[1]))], [0, 0.5]);
  assert.equal(uvOf(r, 2)[1], 0, "the top corner (y = 2) is at v = 0");
  assert.equal(uvOf(r, 1)[1], 0.5, "the bottom corner (y = 0) is half way down");
});

test("an empty mesh gives an empty uv and a valid basis", () => {
  const r = projectFromView(new Float32Array(0), [0, 0, 1], [0, 1, 0]);
  assert.equal(r.uv.length, 0);
  assert.deepEqual(r.extent, { width: 0, height: 0 });
  assert.deepEqual(r.right, [1, 0, 0]);
  assert.deepEqual(r.up, [0, 1, 0]);
});

test("a degenerate mesh (all points on one line) still fits in 0..1", () => {
  const line = Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0]);
  const r = projectFromView(line, [0, 0, 1], [0, 1, 0]);
  assert.deepEqual(Array.from(r.uv), [0, 0, 0.5, 0, 1, 0]);
  const point = Float32Array.from([1, 2, 3, 1, 2, 3]);
  const p = projectFromView(point, [0, 0, 1], [0, 1, 0]);
  assert.deepEqual(Array.from(p.uv), [0.5, 0.5, 0.5, 0.5]);
});

test("a view direction parallel to up picks a stable fallback", () => {
  const c = cube();
  const a = projectFromView(c, [0, 1, 0], [0, 1, 0]);
  const b = projectFromView(c, [0, 1, 0], [0, 1, 0]);
  assert.deepEqual(Array.from(a.uv), Array.from(b.uv), "the same input gives the same output");
  assert.deepEqual(a.right, [0, 0, 1]);
  assert.deepEqual(a.up, [1, 0, 0]);
  for (let i = 0; i < 8; i++) {
    const [u, v] = uvOf(a, i);
    assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1);
  }
  const down = projectFromView(c, [0, -1, 0], [0, -1, 0]);
  assert.deepEqual(down.right, [0, 0, -1]);
  assert.deepEqual(down.up, [1, 0, 0]);
});

test("NaN input is refused", () => {
  assert.throws(() => projectFromView(Float32Array.from([0, 0, 0, NaN, 0, 0]), [0, 0, 1], [0, 1, 0]), ProjectError);
  assert.throws(() => projectFromView(cube(), [0, 0, NaN], [0, 1, 0]), ProjectError);
  assert.throws(() => projectFromView(cube(), [0, 0, 1], [0, NaN, 0]), ProjectError);
  assert.throws(() => projectFromView(cube(), [0, 0, 0], [0, 1, 0]), ProjectError);
  assert.throws(() => projectFromView(cube(), [0, 0, 1], [0, 0, 0]), ProjectError);
  assert.throws(() => viewBasis([0, 0, 1], [0, 1, 0, 0] as unknown as [number, number, number]), ProjectError);
});

test("the basis is orthonormal for a tilted view", () => {
  const { right, up } = viewBasis([1, 2, 3], [0, 1, 0]);
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(Math.abs(dot(right, up)) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...right) - 1) < 1e-9 && Math.abs(Math.hypot(...up) - 1) < 1e-9);
  assert.ok(Math.abs(dot(right, [1, 2, 3])) < 1e-9 && Math.abs(dot(up, [1, 2, 3])) < 1e-9);
});
