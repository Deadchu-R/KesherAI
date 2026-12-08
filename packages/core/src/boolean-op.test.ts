import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { BOOLEAN_OPS, BooleanError, booleanMeshes, loadBoolean, resetBoolean, weldMesh } from "../../../plugins/model-editor/ui/boolean-op.js";

type Mesh = { positions: number[]; index: number[] };

/** An axis-aligned box as 12 triangles (outward facing) over 8 corners. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Mesh {
  const positions = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const index = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  return { positions, index };
}

/** The volume of a closed triangle mesh (sum of signed tetrahedra). */
function volume(m: { positions: ArrayLike<number>; index: ArrayLike<number> }): number {
  let v = 0;
  const p = m.positions;
  for (let t = 0; t < m.index.length; t += 3) {
    const [a, b, c] = [m.index[t], m.index[t + 1], m.index[t + 2]].map((i) => i * 3);
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

/** The real library, from the pinned package (the page ships the same files in its vendor folder). */
async function realLoader() {
  const { default: init } = await import("manifold-3d");
  const wasm = await init();
  wasm.setup();
  return wasm;
}

const a = box(0, 0, 0, 2, 2, 2); // volume 8
const b = box(1, 1, 1, 3, 3, 3); // overlaps a in a 1x1x1 cube

test("union, subtract and intersect of two overlapping boxes have the right volumes", async () => {
  resetBoolean();
  const wasm = await loadBoolean(realLoader);
  const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-4, `${x} vs ${y}`);
  near(volume(booleanMeshes(wasm, "union", a, b)), 15);
  near(volume(booleanMeshes(wasm, "subtract", a, b)), 7);
  near(volume(booleanMeshes(wasm, "intersect", a, b)), 1);
});

test("corners repeated for each face are welded, so a three.js style mesh still works", async () => {
  const wasm = await loadBoolean(realLoader);
  // The same box as unindexed triangles: 36 corners.
  const flat = box(0, 0, 0, 2, 2, 2);
  const positions = flat.index.flatMap((i) => flat.positions.slice(i * 3, i * 3 + 3));
  assert.equal(weldMesh(positions).vertProperties.length / 3, 8);
  const r = booleanMeshes(wasm, "intersect", { positions }, b);
  assert.ok(Math.abs(volume(r) - 1) < 1e-4);
});

test("disjoint intersect is empty, and an open mesh is refused with a code", async () => {
  const wasm = await loadBoolean(realLoader);
  assert.throws(() => booleanMeshes(wasm, "intersect", a, box(5, 5, 5, 6, 6, 6)), (e: { code?: string; message?: string }) => e instanceof BooleanError && e.code === "empty");
  const open = { positions: a.positions, index: a.index.slice(0, 30) };
  assert.throws(() => booleanMeshes(wasm, "union", open, b), (e: { code?: string; message?: string }) => e instanceof BooleanError && e.code === "open");
  assert.throws(() => booleanMeshes(wasm, "bogus", a, b), (e: { code?: string; message?: string }) => e.code === "input");
});

test("weldMesh drops degenerate triangles and rejects bad numbers", () => {
  const w = weldMesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0], [0, 1, 2, 0, 3, 1]);
  assert.equal(w.triVerts.length, 3);
  assert.throws(() => weldMesh([0, 0, NaN]), (e: { code?: string; message?: string }) => e.code === "input");
  assert.throws(() => weldMesh([0, 0, 0], [0, 1, 2]), (e: { code?: string; message?: string }) => e.code === "input");
});

test("the library loads lazily, once, and a failed load can be tried again with a fallback error", async () => {
  resetBoolean();
  let calls = 0;
  await assert.rejects(loadBoolean(async () => { calls++; throw new Error("no wasm"); }), (e: { code?: string; message?: string }) => e.code === "load" && /no wasm/.test(e.message));
  const fake = { id: "fake" };
  const [x, y] = await Promise.all([loadBoolean(async () => { calls++; return fake; }), loadBoolean(async () => { calls++; return fake; })]);
  assert.equal(x, fake);
  assert.equal(y, fake);
  assert.equal(calls, 2); // one failed try, one load shared by both callers
  resetBoolean();
});

test("every operation of the menu is known and the shipped WASM equals the pinned package's", () => {
  assert.deepEqual(BOOLEAN_OPS, ["union", "subtract", "intersect"]);
  const pkg = createRequire(import.meta.url).resolve("manifold-3d/manifold.wasm");
  const shipped = readFileSync(new URL("../../../plugins/model-editor/ui/vendor/manifold/manifold-wasm.js", import.meta.url), "utf8");
  const b64 = /export default "([^"]+)"/.exec(shipped)?.[1] ?? "";
  assert.ok(Buffer.from(b64, "base64").equals(readFileSync(pkg)), "run node tools/vendor-manifold.mjs");
});
