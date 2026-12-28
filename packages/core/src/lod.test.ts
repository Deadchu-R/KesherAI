import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { LIMITS, LOD_RATIOS, LodError, decimate, lodChain, lodFromWords, lodName } from "../../../plugins/model-editor/ui/lod.js";

type Mesh = { positions: Float32Array; index: Uint32Array; uv?: Float32Array; normals?: Float32Array };

/** A flat n x n grid of squares (2 n^2 triangles) in the x-z plane, facing up (+y), with a planar uv. */
function grid(n: number): Mesh {
  const positions: number[] = [], uv: number[] = [], index: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { positions.push(x / n, 0, z / n); uv.push(x / n, z / n); }
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index), uv: Float32Array.from(uv) };
}
/** A lat-long sphere of radius 1 (outward facing), `lat` x `lon` bands. */
function sphere(lat: number, lon: number): Mesh {
  const positions: number[] = [], index: number[] = [];
  for (let i = 0; i <= lat; i++) for (let j = 0; j <= lon; j++) {
    const th = (i / lat) * Math.PI, ph = (j / lon) * Math.PI * 2;
    positions.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
  }
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) {
    const a = i * (lon + 1) + j, b = a + 1, c = a + lon + 1, d = c + 1;
    if (i > 0) index.push(a, b, c);
    if (i < lat - 1) index.push(b, d, c);
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}
const box = (p: Float32Array) => {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, p[i]!); hi[i % 3] = Math.max(hi[i % 3]!, p[i]!); }
  return { lo, hi };
};
/** Signed volume (positive = outward). */
function volume(p: Float32Array, idx: Uint32Array): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
    v += (p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) / 6;
  }
  return v;
}

test("a flat grid loses triangles without changing its outline or its facing", () => {
  const g = grid(16); // 512 triangles
  const r = decimate(g, 0.25);
  assert.equal(r.trisBefore, 512);
  assert.ok(r.trisAfter <= 140 && r.trisAfter >= 100, `got ${r.trisAfter}`);
  assert.deepEqual(box(r.positions), { lo: [0, 0, 0], hi: [1, 0, 1] }); // the border is held, the plane stays flat
  for (let t = 0; t < r.index.length; t += 3) { // every triangle still faces up
    const a = r.index[t]! * 3, b = r.index[t + 1]! * 3, c = r.index[t + 2]! * 3, p = r.positions;
    const cy = (p[b + 2]! - p[a + 2]!) * (p[c]! - p[a]!) - (p[b]! - p[a]!) * (p[c + 2]! - p[a + 2]!);
    assert.ok(cy > 0);
  }
  assert.equal(r.uv!.length / 2, r.positions.length / 3);
  // the uv of every kept corner is still where its place says (a planar uv: u = x, v = z)
  for (let i = 0; i < r.positions.length / 3; i++) { assert.ok(Math.abs(r.uv![i * 2]! - r.positions[i * 3]!) < 1e-5); assert.ok(Math.abs(r.uv![i * 2 + 1]! - r.positions[i * 3 + 2]!) < 1e-5); }
});

test("a sphere keeps its size and stays a closed, outward solid", () => {
  const s = sphere(24, 32);
  const before = volume(s.positions, s.index);
  const r = decimate(s, 0.2);
  assert.ok(r.trisAfter <= Math.round(r.trisBefore * 0.2) + 6, `${r.trisAfter} of ${r.trisBefore}`);
  const v = volume(r.positions, r.index);
  assert.ok(v > before * 0.8 && v < before * 1.02, `volume ${v} vs ${before}`);
  for (let i = 0; i < r.positions.length / 3; i++) assert.ok(Math.hypot(r.positions[i * 3]!, r.positions[i * 3 + 1]!, r.positions[i * 3 + 2]!) < 1.05);
  for (const i of r.index) assert.ok(i < r.positions.length / 3);
});

test("a texture seam is held: corners with different uv stay apart", () => {
  // Two 4x4 grids side by side sharing places along x = 1 but with different uv: a seam down the middle.
  const a = grid(4), b = grid(4);
  const positions = [...a.positions], uv = [...a.uv!], index = [...a.index];
  for (let i = 0; i < b.positions.length; i += 3) positions.push(b.positions[i]! + 1, b.positions[i + 1]!, b.positions[i + 2]!);
  for (let i = 0; i < b.uv!.length; i++) uv.push(b.uv![i]! * 0.5 + (i % 2 ? 0 : 0.5));
  for (const i of b.index) index.push(i + a.positions.length / 3);
  const r = decimate({ positions: Float32Array.from(positions), index: Uint32Array.from(index), uv: Float32Array.from(uv) }, 0.3);
  assert.ok(r.trisAfter < 64);
  // corners on the seam (x = 1) exist with both uv sets: the uv u of the left side reaches 1, the right side's starts at 0.5
  const seam: number[] = [];
  for (let i = 0; i < r.positions.length / 3; i++) if (Math.abs(r.positions[i * 3]! - 1) < 1e-6) seam.push(r.uv![i * 2]!);
  assert.ok(seam.some((u) => Math.abs(u - 1) < 1e-5) && seam.some((u) => Math.abs(u - 0.5) < 1e-5), `seam u values ${seam}`);
});

test("hard edges keep their own side normals", () => {
  // A cube from 24 corners (a normal per side) reduced as far as it goes: it must not collapse into a blob.
  const P: number[] = [], N: number[] = [], I: number[] = [];
  const sides: Array<[number[], number[], number[]]> = [[[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]]];
  for (const [n, u, v] of sides) {
    const base = P.length / 3;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { for (let k = 0; k < 3; k++) P.push(n[k]! + u[k]! * s + v[k]! * t); N.push(...n); }
    I.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const r = decimate({ positions: Float32Array.from(P), index: Uint32Array.from(I), normals: Float32Array.from(N) }, 0.5);
  assert.ok(r.trisAfter <= 12 && r.trisAfter >= 4);
  assert.equal(r.normals!.length, r.positions.length);
  // every kept corner still has one of the cube's six side normals (no blended, rounded ones)
  for (let i = 0; i < r.normals!.length; i += 3) assert.equal(Math.abs(r.normals![i]!) + Math.abs(r.normals![i + 1]!) + Math.abs(r.normals![i + 2]!), 1);
});

test("ratio 1 keeps every triangle, the least is a handful, and bad input is explained", () => {
  const g = grid(4);
  assert.equal(decimate(g, 1).trisAfter, 32);
  assert.ok(decimate(g, 0).trisAfter <= 8);
  assert.throws(() => decimate(g, 1.5), (e: unknown) => e instanceof LodError && e.code === "input");
  assert.throws(() => decimate(g, NaN), LodError);
  assert.throws(() => decimate({ positions: new Float32Array(0), index: new Uint32Array(0) }, 0.5), LodError);
  assert.throws(() => decimate({ positions: new Float32Array([0, NaN, 0]), index: new Uint32Array(0) }, 0.5), LodError);
  assert.throws(() => decimate({ positions: g.positions, index: new Uint32Array([0, 1, 999]) }, 0.5), LodError);
  assert.throws(() => decimate({ ...g, uv: new Float32Array(3) }, 0.5), LodError);
  const big = { positions: new Float32Array(9), index: new Uint32Array((LIMITS.tris + 1) * 3) };
  assert.throws(() => decimate(big, 0.5), (e: unknown) => e instanceof LodError && e.code === "big");
  const input = grid(4), copy = Float32Array.from(input.positions);
  decimate(input, 0.5);
  assert.deepEqual(input.positions, copy);
});

test("an open mesh without an index and with a hole still reduces", () => {
  const g = grid(8);
  const flat: number[] = [], uv: number[] = [];
  for (const i of g.index) { flat.push(g.positions[i * 3]!, g.positions[i * 3 + 1]!, g.positions[i * 3 + 2]!); uv.push(g.uv![i * 2]!, g.uv![i * 2 + 1]!); }
  const r = decimate({ positions: Float32Array.from(flat), uv: Float32Array.from(uv) } as never, 0.5);
  assert.ok(r.trisAfter <= 70 && r.trisAfter > 10, `${r.trisAfter}`);
});

test("lodChain makes LOD1..3 with fewer triangles each; names fit Unity and Unreal", () => {
  const chain = lodChain(sphere(24, 32));
  assert.equal(chain.length, LOD_RATIOS.length);
  assert.deepEqual(chain.map((c: { level: number }) => c.level), [1, 2, 3]);
  const tris = chain.map((c: { mesh: { trisAfter: number } }) => c.mesh.trisAfter);
  assert.ok(tris[0] > tris[1] && tris[1] > tris[2], `${tris}`);
  assert.deepEqual(lodChain(grid(1), [0.5, 0.25]), []); // two triangles cannot go lower
  assert.equal(lodName("Chair", 2), "Chair_LOD2");
  assert.equal(lodName("Chair_LOD0", 1), "Chair_LOD1");
});

test("words about reducing, Hebrew and English", () => {
  assert.deepEqual(lodFromWords("reduce to 25%"), { ratio: 0.25 });
  assert.deepEqual(lodFromWords("decimate it to 30 percent"), { ratio: 0.3 });
  assert.deepEqual(lodFromWords("פשט ל-30 אחוז"), { ratio: 0.3 });
  assert.deepEqual(lodFromWords("make a low poly version"), { ratio: 0.5 });
  assert.deepEqual(lodFromWords("simplify to a quarter"), { ratio: 0.25 });
  assert.equal(lodFromWords("make it red"), null);
});

test("maxError stops above the ratio and says so; without it the result is the old one", () => {
  const s = sphere(24, 32);
  const plain = decimate(s, 0.1), same = decimate(s, 0.1, {});
  assert.deepEqual(plain, same);
  assert.equal("stopped" in plain, false);
  const cut = decimate(s, 0.1, { maxError: 0.005 });
  assert.equal(cut.stopped, "error");
  assert.ok(cut.trisAfter > plain.trisAfter, `${cut.trisAfter} > ${plain.trisAfter}`);
  assert.ok(Math.abs(cut.reached - cut.trisAfter / cut.trisBefore) < 1e-9 && cut.reached > 0.1);
  assert.equal(decimate(s, 0.9, { maxError: 10 }).stopped, "target");
  const chain = lodChain(s, [0.5, 0.1], { maxError: 0.005 });
  assert.ok(chain.every((c: { mesh: { stopped?: string } }) => c.mesh.stopped !== undefined));
});

test("words with an error limit, Hebrew and English", () => {
  assert.deepEqual(lodFromWords("reduce to 25% but keep the error under 1 cm"), { ratio: 0.25, maxError: 0.01 });
  assert.deepEqual(lodFromWords("פשט ל-30 אחוז אבל שגיאה מתחת ל-2 מ״מ"), { ratio: 0.3, maxError: 0.002 });
});
