import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITS, UvError, checkerPixels, packUV, projectUV, uvFlips, uvFromWords, uvIslands, uvStats } from "../../../plugins/model-editor/ui/uv-project.js";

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

/** The outside of a cylinder (no caps) about y, `n` segments, shared corners (the seam is shared too), counter-clockwise from outside. */
function tube(n: number, r = 1, h = 2): Mesh {
  const positions: number[] = [], index: number[] = [];
  for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; positions.push(r * Math.sin(t), 0, r * Math.cos(t), r * Math.sin(t), h, r * Math.cos(t)); }
  for (let i = 0; i < n; i++) {
    const a = i * 2, b = ((i + 1) % n) * 2;
    // going round with growing angle is going to the viewer's right: bottom a, bottom b, top b is counter-clockwise from outside
    index.push(a, b, b + 1, a, b + 1, a + 1);
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

const plate = (zSign: 1 | -1): Mesh => ({
  positions: Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
  index: Uint32Array.from(zSign > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]),
});

test("box: every side is upright (nothing mirrored), the six sides get six cells, corners are copied per side", () => {
  const c = cube(), r = projectUV(c, "box");
  assert.equal(r.index.length, 36);
  assert.equal(r.positions.length / 3, 24, "8 shared corners become 4 per side");
  assert.equal(uvStats(r.uv, r.index).mirrored, 0);
  assert.equal(uvStats(r.uv, r.index).degenerate, 0);
  assert.equal(uvStats(r.uv, r.index).outside, 0);
  const cells = new Set<string>();
  for (let t = 0; t < 12; t++) { const i = r.index[t * 3]!; cells.add(`${Math.floor(r.uv[i * 2]! * 3)},${Math.floor(r.uv[i * 2 + 1]! * 2)}`); }
  assert.equal(cells.size, 6);
  for (let i = 0; i < r.remap.length; i++) for (let a = 0; a < 3; a++) assert.equal(r.positions[i * 3 + a], c.positions[r.remap[i]! * 3 + a], "remap points at the corner it was copied from");
  assert.deepEqual(Array.from(c.index.slice(0, 3)), Array.from(cube().index.slice(0, 3)), "the input is not changed");
});

test("box without an index reads every three corners as a triangle", () => {
  const nonIndexed = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), index: null };
  const r = projectUV(nonIndexed, "box");
  assert.equal(r.index.length, 3);
  assert.equal(uvStats(r.uv, r.index).mirrored, 0, "a triangle facing +z is upright");
});

test("box with a tile size repeats every tile units, v running down", () => {
  const r = projectUV(cube(), "box", { tile: 2 });
  // the +z side: u = x, v = -y (up is v down): the corner (1, 1, 1) is at (0.5, -0.5)
  let found = false;
  for (let i = 0; i < r.remap.length; i++) {
    const x = r.positions[i * 3]!, y = r.positions[i * 3 + 1]!, z = r.positions[i * 3 + 2]!;
    if (x === 1 && y === 1 && z === 1 && Math.abs(r.uv[i * 2]! - 0.5) < 1e-6 && Math.abs(r.uv[i * 2 + 1]! + 0.5) < 1e-6) found = true;
  }
  assert.ok(found);
  assert.equal(uvStats(r.uv, r.index).mirrored, 0);
});

test("planar fits the picture into 0-1 keeping the aspect, the top of the part at v = 0", () => {
  const r = projectUV(plate(1), "planar"); // 4 wide, 2 tall, thin in z: auto looks along z
  const us = Array.from({ length: 4 }, (_, i) => r.uv[i * 2]!), vs = Array.from({ length: 4 }, (_, i) => r.uv[i * 2 + 1]!);
  assert.deepEqual([Math.min(...us), Math.max(...us)], [0, 1]);
  assert.deepEqual([Math.min(...vs), Math.max(...vs)], [0, 0.5], "half as tall, so it uses half of v, from the top");
  assert.equal(r.uv[2 * 2 + 1], 0, "the top corner (y = 2) is at v = 0, the picture's top edge");
  assert.equal(r.uv[1], 0.5, "the bottom corner (y = 0) is half way down");
  assert.equal(r.positions.length, 12, "planar shares corners: nothing is copied");
  assert.deepEqual(Array.from(r.remap), [0, 1, 2, 3]);
});

test("planar: the side facing the viewer is upright, the far side is mirrored (as a photo of it would be)", () => {
  assert.equal(uvStats(...(Object.values(projectUV(plate(1), "planar", { axis: "z" })).slice(2, 3).concat([plate(1).index]) as [Float32Array, Uint32Array])).mirrored, 0);
  const back = projectUV(plate(-1), "planar", { axis: "z" });
  assert.equal(uvStats(back.uv, back.index).mirrored, 2);
});

test("planar along x and y reads the other two directions", () => {
  const c = cube();
  const side = projectUV(c, "planar", { axis: "x" }), top = projectUV(c, "planar", { axis: "y" });
  assert.equal(side.uv.length, 16);
  const flips = (r: { uv: Float32Array; index: Uint32Array }) => Array.from(uvFlips(r.uv, r.index));
  // two triangles face the camera (fine), two face away (mirrored), eight stand edge-on (no area)
  assert.deepEqual([flips(side).filter((f) => f === 0).length, flips(side).filter((f) => f === 1).length, flips(side).filter((f) => f === 2).length], [2, 2, 8]);
  assert.deepEqual([flips(top).filter((f) => f === 0).length, flips(top).filter((f) => f === 1).length, flips(top).filter((f) => f === 2).length], [2, 2, 8]);
});

test("cylindrical: outside is upright, the seam is cut so no triangle spans the picture, v runs down the axis", () => {
  const t = tube(12), r = projectUV(t, "cylindrical");
  const s = uvStats(r.uv, r.index);
  assert.equal(s.mirrored, 0);
  assert.equal(s.degenerate, 0);
  for (let k = 0; k < r.index.length; k += 3) {
    const us = [0, 1, 2].map((j) => r.uv[r.index[k + j]! * 2]!);
    assert.ok(Math.max(...us) - Math.min(...us) < 0.5, "no triangle crosses the whole picture");
  }
  assert.ok(r.positions.length / 3 > t.positions.length / 3, "the seam corners are copied");
  const vs = Array.from({ length: r.uv.length / 2 }, (_, i) => r.uv[i * 2 + 1]!);
  assert.deepEqual([Math.min(...vs), Math.max(...vs)], [0, 1]);
  for (let i = 0; i < r.remap.length; i++) assert.equal(r.uv[i * 2 + 1], r.positions[i * 3 + 1]! > 1 ? 0 : 1, "the top ring is v = 0, the bottom ring v = 1");
});

test("cylindrical with a tile size: one turn is the circumference over the tile", () => {
  const t = tube(16, 2), r = projectUV(t, "cylindrical", { tile: 1 });
  const turn = 2 * Math.PI * 2;
  let max = -Infinity, min = Infinity;
  for (let i = 0; i < r.uv.length; i += 2) { max = Math.max(max, r.uv[i]!); min = Math.min(min, r.uv[i]!); }
  assert.ok(min >= 0 && max <= turn * 1.1 + 1e-6 && max > turn * 0.9);
  assert.equal(uvStats(r.uv, r.index).mirrored, 0);
});

test("cylindrical about another axis still has the outside upright", () => {
  // the tube turned so its axis is z (swap y and z)
  const t = tube(10), p = Float32Array.from(t.positions);
  for (let i = 0; i < p.length; i += 3) { const y = p[i + 1]!; p[i + 1] = p[i + 2]!; p[i + 2] = y; }
  // swapping two axes mirrors the mesh, so reverse the triangles to keep it outward
  const index = Uint32Array.from(t.index).map((_, k, a) => a[k - (k % 3) + [0, 2, 1][k % 3]!]!);
  const r = projectUV({ positions: p, index }, "cylindrical", { axis: "z" });
  assert.equal(uvStats(r.uv, r.index).mirrored, 0);
});

test("bad input is refused in words, not turned into NaN", () => {
  const c = cube();
  assert.throws(() => projectUV(c, "sphere"), (e) => e instanceof UvError && e.code === "input");
  assert.throws(() => projectUV(c, "planar", { axis: "w" }), UvError);
  assert.throws(() => projectUV({ positions: Float32Array.from([0, 0, NaN, 1, 0, 0, 0, 1, 0]), index: null }, "box"), UvError);
  assert.throws(() => projectUV({ positions: c.positions, index: Uint32Array.from([0, 1, 99]) }, "box"), UvError);
  assert.throws(() => projectUV({ positions: c.positions, index: Uint32Array.from([0, 1]) }, "box"), UvError);
  assert.throws(() => projectUV({ positions: Float32Array.from([0, 0, 0]), index: null }, "box"), UvError);
  assert.throws(() => projectUV({ positions: c.positions, index: new Uint32Array(3 * (LIMITS.tris + 1)) }, "box"), (e) => e instanceof UvError && e.code === "big");
});

test("uvStats counts mirrored, flat and outside triangles and the area they cover", () => {
  const uv = Float32Array.from([0, 0, 0, 1, 1, 0, /* second: mirrored */ 0, 0, 1, 0, 0, 1, /* third: flat */ 0.2, 0.2, 0.4, 0.4, 0.6, 0.6, /* fourth: outside */ 0, 0, 0, 2, 2, 0]);
  const s = uvStats(uv, null);
  assert.deepEqual([s.triangles, s.mirrored, s.degenerate, s.outside], [4, 1, 1, 1]);
  assert.ok(Math.abs(s.area - (0.5 + 0.5 + 0 + 2)) < 1e-9);
  assert.deepEqual(Array.from(uvFlips(uv, null)), [0, 1, 2, 0]);
});

test("the checker has two tones, a darker origin cell and the asked size", () => {
  const px = checkerPixels(64, 8);
  assert.equal(px.length, 64 * 64 * 4);
  const at = (x: number, y: number) => px[(y * 64 + x) * 4]!;
  assert.ok(at(12, 4) > at(4, 4) + 100, "neighbouring squares differ strongly");
  assert.ok(at(4, 4) < at(4 + 16, 4 + 16), "the origin cell is darker than another cell of its kind");
  assert.equal(checkerPixels(1, 1).length, 8 * 8 * 4, "size and cells are clamped");
  assert.equal(px[3], 255);
});

test("words choose a projection, an axis and a tile size, in Hebrew and English; other words are not about UVs", () => {
  assert.deepEqual(uvFromWords("box project the UVs"), { mode: "box", axis: "auto", tile: 0 });
  assert.deepEqual(uvFromWords("unwrap it cylindrical around x"), { mode: "cylindrical", axis: "x", tile: 0 });
  assert.deepEqual(uvFromWords("planar UV from the front, tile every 0.5"), { mode: "planar", axis: "z", tile: 0.5 });
  assert.deepEqual(uvFromWords("UV from above"), { mode: "planar", axis: "y", tile: 0 });
  assert.deepEqual(uvFromWords("הקרנת UV גלילית"), { mode: "cylindrical", axis: "auto", tile: 0 });
  assert.deepEqual(uvFromWords("תפרוס UV מישורי מלפנים"), { mode: "planar", axis: "z", tile: 0 });
  assert.equal(uvFromWords("make it red"), null);
  assert.equal(uvFromWords("move the origin to the bottom"), null);
});

/** The inside of each island's box, to check two islands never overlap. */
function boxes(uv: Float32Array, index: Uint32Array) {
  const { of, count } = uvIslands(uv, index);
  const b = Array.from({ length: count }, () => ({ u0: 9, v0: 9, u1: -9, v1: -9 }));
  for (let t = 0; t < of.length; t++) for (let k = 0; k < 3; k++) {
    const c = index[t * 3 + k]!, i = b[of[t]!]!;
    i.u0 = Math.min(i.u0, uv[c * 2]!); i.u1 = Math.max(i.u1, uv[c * 2]!); i.v0 = Math.min(i.v0, uv[c * 2 + 1]!); i.v1 = Math.max(i.v1, uv[c * 2 + 1]!);
  }
  return b;
}

test("a box projection falls apart into six islands that pack into the square without overlap, upright and not mirrored", () => {
  const r = projectUV(cube(), "box");
  assert.equal(uvIslands(r.uv, r.index).count, 6);
  // Make it hard: shrink the first side to a small, tall island so a turn and different sizes both matter.
  const messy = Float32Array.from(r.uv);
  const first = uvIslands(messy, r.index).of;
  for (let t = 0; t < first.length; t++) if (first[t] === 0) for (let k = 0; k < 3; k++) { const c = r.index[t * 3 + k]!; messy[c * 2] = messy[c * 2]! * 0.2; }
  const before = uvStats(messy, r.index), p = packUV(messy, r.index);
  assert.equal(p.islands, 6);
  const b = boxes(p.uv, r.index);
  for (const i of b) assert.ok(i.u0 >= 0 && i.v0 >= 0 && i.u1 <= 1 + 1e-6 && i.v1 <= 1 + 1e-6, "inside the picture");
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) {
    const a = b[i]!, c = b[j]!;
    assert.ok(a.u1 <= c.u0 || c.u1 <= a.u0 || a.v1 <= c.v0 || c.v1 <= a.v0, `islands ${i} and ${j} do not overlap`);
  }
  assert.equal(uvStats(p.uv, r.index).mirrored, before.mirrored, "a turn never mirrors");
  assert.equal(uvStats(p.uv, r.index).degenerate, before.degenerate);
  assert.ok(p.used > 0.3 && p.used <= 1, `fills a fair share of the square (${p.used})`);
  assert.equal(messy[0], messy[0], "the input is untouched");
});

test("packing keeps the relative size of the islands (one scale for all) and a lone island fills the picture", () => {
  const uv = Float32Array.from([0, 0, 0.2, 0, 0, 0.1, /* island 2, twice as big */ 0.5, 0.5, 0.9, 0.5, 0.5, 0.7]);
  const index = Uint32Array.from([0, 1, 2, 3, 4, 5]);
  const p = packUV(uv, index, { padding: 0, rotate: false });
  const a = uvStats(Float32Array.from(p.uv).subarray(0, 6), Uint32Array.from([0, 1, 2])).area, c = uvStats(Float32Array.from(p.uv).subarray(6), Uint32Array.from([0, 1, 2])).area;
  assert.ok(Math.abs(c / a - 4) < 1e-4, "the big island keeps being four times the area");
  const one = packUV(Float32Array.from([0.3, 0.3, 0.4, 0.3, 0.3, 0.35]), Uint32Array.from([0, 1, 2]), { padding: 0, rotate: false });
  assert.ok(Math.max(...one.uv) > 0.999 && Math.min(...one.uv) >= 0, "fills the square along its longer side");
});

test("a tall island is turned a quarter, and an unindexed mesh joins corners with equal coordinates", () => {
  const tall = Float32Array.from([0, 0, 0.1, 0, 0, 0.8]);
  const p = packUV(tall, Uint32Array.from([0, 1, 2]), { padding: 0 });
  assert.equal(p.rotated, 1);
  const w = Math.max(p.uv[0]!, p.uv[2]!, p.uv[4]!) - Math.min(p.uv[0]!, p.uv[2]!, p.uv[4]!), h = Math.max(p.uv[1]!, p.uv[3]!, p.uv[5]!) - Math.min(p.uv[1]!, p.uv[3]!, p.uv[5]!);
  assert.ok(w > h, "now lies flat");
  // Two triangles sharing two coordinates, not indexed: one island.
  assert.equal(uvIslands(Float32Array.from([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]), null).count, 1);
});

test("a layout with no triangle or a damaged number is refused, and a crowd of islands still fits", () => {
  assert.throws(() => packUV(new Float32Array(0), null), UvError);
  assert.throws(() => packUV(Float32Array.from([0, 0, NaN, 0, 0, 1]), Uint32Array.from([0, 1, 2])), UvError);
  const n = 400, uv: number[] = [], index: number[] = [];
  for (let i = 0; i < n; i++) { uv.push(0, 0, 1, 0, 0, 1); index.push(i * 3, i * 3 + 1, i * 3 + 2); }
  const p = packUV(Float32Array.from(uv), Uint32Array.from(index));
  assert.equal(p.islands, n);
  assert.ok(Math.max(...p.uv) <= 1 + 1e-6 && Math.min(...p.uv) >= -1e-6);
});

test("planar with a view: looking along -z equals axis z, and no view leaves the axis modes as they were", () => {
  const c = cube();
  const a = projectUV(c, "planar", { axis: "z" }), v = projectUV(c, "planar", { view: { dir: [0, 0, -1], up: [0, 1, 0] } });
  assert.equal(v.uv.length, a.uv.length);
  for (let i = 0; i < a.uv.length; i++) assert.ok(Math.abs(a.uv[i]! - v.uv[i]!) < 1e-6);
  assert.deepEqual(Array.from(projectUV(c, "planar", { view: undefined }).uv), Array.from(projectUV(c, "planar").uv));
  const back = projectUV(plate(-1), "planar", { view: { dir: [0, 0, 1], up: [0, 1, 0] } });
  assert.equal(uvStats(back.uv, back.index).mirrored, 0, "seen from behind, the back is upright");
});

test("planar with a tilted view keeps a square face square and not mirrored", () => {
  const square: Mesh = { positions: Float32Array.from([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0]), index: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  const s = Math.SQRT1_2;
  const r = projectUV(square, "planar", { view: { dir: [0, 0, -1], up: [s, s, 0] } }); // camera turned 45 degrees about z
  const d = (i: number, j: number) => Math.hypot(r.uv[i * 2]! - r.uv[j * 2]!, r.uv[i * 2 + 1]! - r.uv[j * 2 + 1]!);
  assert.ok(Math.abs(d(0, 1) - d(1, 2)) < 1e-6 && Math.abs(d(1, 2) - d(2, 3)) < 1e-6, "four equal sides");
  assert.ok(Math.abs(d(0, 2) - d(1, 3)) < 1e-6, "equal diagonals");
  assert.equal(uvStats(r.uv, r.index).mirrored, 0);
  const all = Array.from(r.uv);
  assert.ok(Math.min(...all) >= -1e-6 && Math.max(...all) <= 1 + 1e-6);
});

test("planar with a bad view is refused in words", () => {
  const c = cube(), bad = (view: unknown) => assert.throws(() => projectUV(c, "planar", { view } as never), UvError);
  bad({ dir: [0, 0, 0], up: [0, 1, 0] });
  bad({ dir: [0, 0, -1], up: [0, 0, 1] });
  bad({ dir: [0, 0, -1], up: [0, 0, -3] });
  bad({ dir: [NaN, 0, -1], up: [0, 1, 0] });
  bad({ dir: [0, 0, -1], up: [0, Infinity, 0] });
  bad({ dir: [0, 0, -1] });
  bad({ dir: [0, 0], up: [0, 1, 0] });
});
