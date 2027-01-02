import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { DEFAULT_MAX_ANGLE, angleFromWords, opFromWords, quadify } from "../../../plugins/model-editor/ui/quadify.js";

test("a two-triangle square gives one quad", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const r = quadify({ positions, index: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  assert.equal(r.joined, 1);
  assert.deepEqual(Array.from(r.polygons.sizes), [4]);
  assert.equal(r.polygons.corners.length, 4);
  assert.deepEqual(Array.from(r.polygons.corners).sort(), [0, 1, 2, 3]);
});

test("a folded pair over the limit stays two triangles", () => {
  // The second triangle is folded up by 90 degrees.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 1]);
  const index = new Uint32Array([0, 1, 2, 0, 2, 4]);
  const r = quadify({ positions, index });
  assert.equal(r.joined, 0);
  assert.deepEqual(Array.from(r.polygons.sizes), [3, 3]);
});

test("a gentle fold under the limit joins", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0.2]);
  const r = quadify({ positions, index: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  assert.equal(r.joined, 1);
});

test("a seam edge is never joined", () => {
  // The diagonal is split: the corners of the second triangle have their own uvs.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0.5, 0.5, 0.2, 0.9, 0, 1]);
  const index = new Uint32Array([0, 1, 2, 3, 4, 5]);
  assert.equal(quadify({ positions, index, uv }).joined, 0);
  const same = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  assert.equal(quadify({ positions, index, uv: same }).joined, 1);
});

test("a hard edge (normals change) is never joined", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(quadify({ positions, index: new Uint32Array([0, 1, 2, 3, 4, 5]), normals }).joined, 0);
});

test("a concave quad is not made", () => {
  // An arrow head: the shared diagonal joins (0,0) and (1,1), and the quad is reflex at (0.4, 0.4).
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0.4, 0.4, 0, 0, 1, 0]);
  const r = quadify({ positions, index: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  assert.equal(r.joined, 0);
});

test("a subdivided plane gives all quads", () => {
  const n = 4;
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) positions.set([x, y, 0], (y * (n + 1) + x) * 3);
  const tris: number[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
      tris.push(a, b, d, a, d, c);
    }
  }
  const r = quadify({ positions, index: Uint32Array.from(tris) });
  assert.equal(r.joined, n * n);
  assert.equal(r.polygons.sizes.length, n * n);
  assert.ok(Array.from(r.polygons.sizes as Uint16Array).every((s) => s === 4));
});

test("words", () => {
  assert.equal(DEFAULT_MAX_ANGLE, 40);
  assert.equal(opFromWords("tris to quads"), "quadify");
  assert.equal(opFromWords("הפוך משולשים למרובעים"), "quadify");
  assert.equal(opFromWords("flip normals"), null);
  assert.equal(angleFromWords("tris to quads at 30 degrees"), 30);
  assert.equal(angleFromWords("tris to quads"), 40);
});
