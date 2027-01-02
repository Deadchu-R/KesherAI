import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { subdivide, maxLevels, trisAfter, LIMITS, SubdivideError } from "../../../plugins/model-editor/ui/subdivide.js";

type Mesh = { positions: Float32Array; index: Uint32Array; uv?: Float32Array };
/** A unit cube as 8 shared corners and 12 triangles (a closed surface). */
const cube = (): Mesh => ({
  positions: Float32Array.from([0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1]),
  index: Uint32Array.from([0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 2,3,7, 2,7,6, 0,4,7, 0,7,3, 1,2,6, 1,6,5]),
});
const bounds = (p: Float32Array) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, p[i]!); hi[i % 3] = Math.max(hi[i % 3]!, p[i]!); } return { lo, hi }; };

test("one level makes four triangles from one and a closed surface stays closed", () => {
  const r = subdivide(cube(), 1);
  assert.equal(r.index.length / 3, 48);
  // Closed: every edge is used by exactly two triangles.
  const edge = new Map<string, number>();
  for (let t = 0; t < r.index.length; t += 3) for (let k = 0; k < 3; k++) { const a = r.index[t + k], b = r.index[t + (k + 1) % 3]; const key = a < b ? `${a},${b}` : `${b},${a}`; edge.set(key, (edge.get(key) ?? 0) + 1); }
  assert.ok([...edge.values()].every((n) => n === 2));
});

test("a cube is rounded: it shrinks in towards its middle", () => {
  const r = subdivide(cube(), 2);
  const { lo, hi } = bounds(r.positions);
  for (let i = 0; i < 3; i++) { assert.ok(lo[i]! > 0 && hi[i]! < 1); }
});

test("an open border stays where it was (a flat quad stays flat and keeps its outline)", () => {
  const quad: Mesh = { positions: Float32Array.from([0,0,0, 1,0,0, 1,1,0, 0,1,0]), index: Uint32Array.from([0,1,2, 0,2,3]) };
  const r = subdivide(quad, 2);
  const { lo, hi } = bounds(r.positions);
  assert.deepEqual(lo, [0, 0, 0]);
  assert.deepEqual(hi, [1, 1, 0]);
  assert.equal(r.index.length / 3, 32);
});

test("a texture seam does not tear: corners at one place still end at one place", () => {
  // The cube again, but every triangle has its own three corners (as an exporter with split normals writes it).
  const c = cube(), pos: number[] = [], uv: number[] = [];
  for (const i of c.index) { pos.push(c.positions[i * 3]!, c.positions[i * 3 + 1]!, c.positions[i * 3 + 2]!); uv.push((i % 3) / 2, Math.floor(i / 3) / 3); }
  const r = subdivide({ positions: Float32Array.from(pos), uv: Float32Array.from(uv) }, 1);
  assert.equal(r.index.length / 3, 48);
  assert.equal(r.uv!.length, (r.positions.length / 3) * 2);
  // Every corner of the result is at one of the welded cube's rounded places: count the distinct places.
  const welded = subdivide(cube(), 1);
  const places = (p: Float32Array) => new Set(Array.from({ length: p.length / 3 }, (_, i) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!].map((v) => Math.round(v * 1e4)).join()));
  assert.equal(places(r.positions).size, places(welded.positions).size);
});

test("the picture coordinates of a new corner are halfway between its two ends", () => {
  const tri: Mesh = { positions: Float32Array.from([0,0,0, 2,0,0, 0,2,0]), index: Uint32Array.from([0,1,2]), uv: Float32Array.from([0,0, 1,0, 0,1]) };
  const r = subdivide(tri, 1);
  assert.equal(r.uv!.length / 2, r.positions.length / 3);
  // The corner after the three old ones is the middle of the first edge.
  assert.deepEqual([r.uv![6], r.uv![7]], [0.5, 0]);
  assert.deepEqual([r.positions[9], r.positions[10], r.positions[11]], [1, 0, 0]);
});

test("junk and too-big meshes are refused with a code, never a crash", () => {
  const code = (m: unknown, l?: number) => { try { subdivide(m, l); return "none"; } catch (e) { return e instanceof SubdivideError ? e.code : "other"; } };
  assert.equal(code(null), "input");
  assert.equal(code({ positions: [0, 0, 0, 1, 0, 0] }), "input");
  assert.equal(code({ positions: Float32Array.from([0,0,0, 1,0,0, 0,1,NaN]) }), "input");
  assert.equal(code({ positions: Float32Array.from([0,0,0, 1,0,0, 0,1,0]), index: Uint32Array.from([0, 1, 9]) }), "input");
  assert.equal(code({ positions: Float32Array.from([0,0,0, 1,0,0, 0,1,0]), uv: Float32Array.from([0, 0]) }), "input");
  assert.equal(code({ positions: new Float32Array(3 * 3 * 60000) }, 3), "big");
  assert.equal(code(cube(), 99), "none"); // levels are clamped to 3
});

test("levels allowed follow the triangle limit", () => {
  assert.equal(trisAfter(12, 2), 192);
  assert.equal(maxLevels(12), 3);
  assert.equal(maxLevels(LIMITS.tris), 0);
  assert.equal(maxLevels(LIMITS.tris / 4), 1);
});

test("edge creases: a fully creased cube keeps its corners and volume, and the creases are halved for the next level", async () => {
  const { creasePairs, subdivide: sd } = await import("../../../plugins/model-editor/ui/subdivide.js");
  const { sharpEdges } = await import("../../../plugins/model-editor/ui/bevel.js");
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const index = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  const creases = creasePairs([...sharpEdges({ positions, index }, 30), "junk", "0|99"], 8);
  assert.equal(creases.length, 12);
  const sharp = sd({ positions, index, creases }, 2), soft = sd({ positions, index }, 2);
  const span = (p: Float32Array) => Math.max(...p) - Math.min(...p);
  assert.equal(span(sharp.positions), 1);
  assert.ok(span(soft.positions) < 0.95);
  assert.equal(sharp.creases.length, 48);
  assert.equal(soft.creases, undefined);
  // Every corner of the sharp result lies on the cube's surface.
  for (let i = 0; i < sharp.positions.length; i += 3) assert.ok([0, 1, 2].some((k) => sharp.positions[i + k] === 0 || sharp.positions[i + k] === 1));
});

test("partial crease weights: half weight lands between smooth and sharp, old bare lists mean weight 1", async () => {
  const { creasePairs, subdivide: sd } = await import("../../../plugins/model-editor/ui/subdivide.js");
  const { sharpEdges } = await import("../../../plugins/model-editor/ui/bevel.js");
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const index = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  const keys = sharpEdges({ positions, index }, 30) as string[];
  // Old files: no weights means weight 1 (bare pairs); weight 0 is dropped; a weight in between gets a third number.
  assert.deepEqual(creasePairs(["0|1"], 8), [[0, 1]]);
  assert.deepEqual(creasePairs(["0|1", "1|2", "2|3"], 8, [0.5, 0, 1]), [[0, 1, 0.5], [2, 3]]);
  const reach = (p: Float32Array) => p[18]! + p[19]! + p[20]!; // where the corner (1, 1, 1) went: 3 stays, smaller is rounded
  const at = (w: number) => sd({ positions, index, creases: creasePairs(keys, 8, keys.map(() => w)) }, 1);
  const smooth = sd({ positions, index }, 1), half = at(0.5), full = at(1);
  assert.equal(reach(full.positions), 3);
  assert.ok(reach(smooth.positions) < 2.9);
  assert.ok(reach(half.positions) > reach(smooth.positions) && reach(half.positions) < reach(full.positions));
  assert.deepEqual(at(0).positions, smooth.positions);
  assert.deepEqual(full.positions, sd({ positions, index, creases: creasePairs(keys, 8) }, 1).positions);
  // The weight is reduced per level (w -> 2w - 1): half is gone after one level, three quarters becomes a half.
  assert.equal(half.creases, undefined);
  const quarter = at(0.75);
  assert.equal(quarter.creases.length, 24); // 12 edges, two halves each
  assert.ok(quarter.creases.every((c: number[]) => c[2] === 0.5));
});
