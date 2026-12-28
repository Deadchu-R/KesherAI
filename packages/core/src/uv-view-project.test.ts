import { test } from "node:test";
import assert from "node:assert/strict";
import { UvError, projectUV, uvFlips, uvStats } from "../../../plugins/model-editor/ui/uv-project.js";

type Mesh = { positions: Float32Array; index: Uint32Array };

/** A cube from -1 to 1 with eight shared corners and outward counter-clockwise triangles. */
function cube(): Mesh {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1);
  const index: number[] = [];
  for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
    const a = (ax + 1) % 3, b = (ax + 2) % 3;
    const at = (u: number, v: number) => { const p = [0, 0, 0]; p[ax] = s; p[a] = u; p[b] = v; return (p[0]! > 0 ? 1 : 0) | (p[1]! > 0 ? 2 : 0) | (p[2]! > 0 ? 4 : 0); };
    let quad = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
    const P = (i: number) => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const [p0, p1, p2] = [P(quad[0]!), P(quad[1]!), P(quad[2]!)];
    const e1 = p1.map((x, k) => x - p0[k]!), e2 = p2.map((x, k) => x - p0[k]!);
    const nrm = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    if (nrm[ax]! * s < 0) quad = quad.reverse();
    index.push(quad[0]!, quad[1]!, quad[2]!, quad[0]!, quad[2]!, quad[3]!);
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

/** An asymmetric box so non-square aspect ratios and every axis sign are distinguishable. */
function boxMesh(): Mesh {
  const c = cube();
  const p = Float32Array.from(c.positions);
  for (let i = 0; i < p.length; i += 3) {
    p[i] = p[i]! * 2 + 1;
    p[i + 1] = p[i + 1]! * 0.75 - 0.5;
    p[i + 2] = p[i + 2]! * 1.5 + 2;
  }
  return { positions: p, index: c.index };
}

function assertUvClose(actual: Float32Array, expected: Float32Array, eps = 1e-6, label = "") {
  assert.equal(actual.length, expected.length, label);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(Math.abs(actual[i]! - expected[i]!) <= eps, `${label} [${i}]: ${actual[i]} vs ${expected[i]}`);
  }
}

test("planar view projection matches axis planar along x, y and z (fitted and tiled)", () => {
  const m = boxMesh();
  const cases: Array<{ axis: "x" | "y" | "z"; view: [number, number, number]; up: [number, number, number] }> = [
    { axis: "x", view: [-1, 0, 0], up: [0, 1, 0] },
    { axis: "y", view: [0, -1, 0], up: [0, 0, -1] },
    { axis: "z", view: [0, 0, -1], up: [0, 1, 0] },
  ];
  for (const { axis, view, up } of cases) {
    const byAxis = projectUV(m, "planar", { axis });
    const byView = projectUV(m, "planar", { view, up });
    assertUvClose(byView.uv, byAxis.uv, 1e-6, `fitted ${axis}`);
    assert.deepEqual(Array.from(byView.index), Array.from(byAxis.index));
    assert.deepEqual(Array.from(byView.remap), Array.from(byAxis.remap));

    const byAxisTile = projectUV(m, "planar", { axis, tile: 2.5 });
    const byViewTile = projectUV(m, "planar", { view, up, tile: 2.5 });
    assertUvClose(byViewTile.uv, byAxisTile.uv, 1e-6, `tiled ${axis}`);
  }
});

test("planar view projection normalizes unnormalized and non-orthogonal view/up vectors", () => {
  const m = boxMesh();
  const byAxis = projectUV(m, "planar", { axis: "z" });
  const tiltedUp = projectUV(m, "planar", { view: [0, 0, -5], up: [0, 3, 4] });
  assertUvClose(tiltedUp.uv, byAxis.uv, 1e-6, "unnormalized view + tilted up in view plane");
});

test("planar view projection from opposite direction keeps facing triangles upright and mirrors back ones", () => {
  const backPlate: Mesh = {
    positions: Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
    index: Uint32Array.from([0, 2, 1, 0, 3, 2]),
  };
  const r = projectUV(backPlate, "planar", { view: [0, 0, 1], up: [0, 1, 0] });
  assert.equal(uvStats(r.uv, r.index).mirrored, 0, "camera looking along +z sees -z plate upright");
  assert.equal(uvStats(r.uv, r.index).outside, 0);
  // x=4 is on the viewer's left when looking along +z, so it maps to u=0; y=2 is still at v=0.
  assert.equal(r.uv[1 * 2], 0);
  assert.equal(r.uv[0 * 2], 1);
  assert.equal(r.uv[2 * 2 + 1], 0);
});

test("planar view projection from an oblique angle fits in 0-1, preserves aspect and faces the camera upright", () => {
  // Quad tilted 45 degrees in XZ facing (+1, 0, +1), 2 wide in the tangent plane and 1 tall in Y.
  const s = 1 / Math.SQRT2;
  const quad: Mesh = {
    positions: Float32Array.from([
      -s, 0, s,
      s, 0, -s,
      s, 1, -s,
      -s, 1, s,
    ]),
    index: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  };
  const r = projectUV(quad, "planar", { view: [-1, 0, -1], up: [0, 1, 0] });
  const us = [0, 1, 2, 3].map((i) => r.uv[i * 2]!);
  const vs = [0, 1, 2, 3].map((i) => r.uv[i * 2 + 1]!);
  assert.ok(Math.abs(Math.min(...us)) < 1e-6 && Math.abs(Math.max(...us) - 1) < 1e-6);
  assert.ok(Math.abs(Math.min(...vs)) < 1e-6 && Math.abs(Math.max(...vs) - 0.5) < 1e-6);
  assert.equal(uvStats(r.uv, r.index).mirrored, 0);
  assert.equal(uvStats(r.uv, r.index).degenerate, 0);
  assert.deepEqual(Array.from(uvFlips(r.uv, r.index)), [0, 0]);
  assert.ok(Math.abs(r.uv[2 * 2 + 1]!) < 1e-6, "top edge sits at v = 0");
});

test("planar view projection rejects missing, malformed, zero, or parallel view/up vectors", () => {
  const m = cube();
  assert.throws(() => projectUV(m, "planar", { view: [0, 0, -1] }), (e) => e instanceof UvError && e.code === "input");
  assert.throws(() => projectUV(m, "planar", { up: [0, 1, 0] }), (e) => e instanceof UvError && e.code === "input");
  assert.throws(() => projectUV(m, "planar", { view: [0, 0, 0], up: [0, 1, 0] }), UvError);
  assert.throws(() => projectUV(m, "planar", { view: [0, 0, -1], up: [0, 0, 0] }), UvError);
  assert.throws(() => projectUV(m, "planar", { view: [0, 1, 0], up: [0, 1, 0] }), UvError);
  assert.throws(() => projectUV(m, "planar", { view: [0, 1, 0], up: [0, -2, 0] }), UvError);
  assert.throws(() => projectUV(m, "planar", { view: [0, 0, NaN], up: [0, 1, 0] }), UvError);
  assert.throws(() => projectUV(m, "planar", { view: [1, 0] as unknown as [number, number, number], up: [0, 1, 0] }), UvError);
});
