import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { CleanError, OPS, analyze, cleanMesh, fillHoles, flipWinding, removeLoose, meshSize, opFromWords, orientNormals, recalcNormals, repairNonManifold, unifyWinding } from "../../../plugins/model-editor/ui/mesh-clean.js";

/** A unit cube from 8 shared corners, 12 triangles, all facing outwards (counter-clockwise seen from outside). */
function cube() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const index = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { positions, index };
}
/** The signed volume of a closed mesh (positive when it faces outwards). */
function volume(p: Float32Array, idx: Uint32Array): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
    v += (p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) / 6;
  }
  return v;
}

test("the cube fixture faces outwards", () => {
  const c = cube();
  assert.ok(Math.abs(volume(c.positions, c.index) - 1) < 1e-6);
  assert.equal(meshSize(c.positions), 1);
});

test("flipWinding swaps two corners of each triangle and leaves the input alone", () => {
  const c = cube();
  const f = flipWinding(c.index);
  assert.ok(Math.abs(volume(c.positions, f) + 1) < 1e-6);
  assert.equal(c.index[1], 2);
  assert.deepEqual([...flipWinding(f)], [...c.index]);
});

test("recalcNormals turns an inside-out cube outwards and leaves a good one alone", () => {
  const c = cube();
  const good = recalcNormals(c);
  assert.equal(good.flipped, 0);
  assert.equal(good.pieces, 1);
  const inside = recalcNormals({ positions: c.positions, index: flipWinding(c.index) });
  assert.equal(inside.flipped, 12);
  assert.ok(volume(c.positions, inside.index) > 0.99);
});

test("recalcNormals makes one turned triangle agree with its neighbours", () => {
  const c = cube();
  const bad = Uint32Array.from(c.index);
  [bad[7], bad[8]] = [bad[8]!, bad[7]!]; // turn triangle 2 only
  const r = recalcNormals({ positions: c.positions, index: bad });
  assert.equal(r.flipped, 1);
  assert.deepEqual([...r.index], [...c.index]);
  assert.equal(analyze({ positions: c.positions, index: bad }).flipped, 1);
});

test("an open piece keeps its direction; each piece is decided on its own", () => {
  // Two separate triangles, one facing up and one facing down: neither is a closed piece, so neither is turned.
  const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 5, 0, 0, 5, 0, 1, 6, 0, 0]);
  const r = unifyWinding(p, new Uint32Array([0, 1, 2, 3, 4, 5]));
  assert.equal(r.flipped, 0);
  assert.equal(r.pieces, 2);
});

test("a texture seam does not cut a piece in two", () => {
  // The cube with every triangle on its own corners (like an unwrapped export): still one piece, still outwards.
  const c = cube();
  const pos = new Float32Array(c.index.length * 3);
  c.index.forEach((v, i) => pos.set(c.positions.subarray(v * 3, v * 3 + 3), i * 3));
  const idx = Uint32Array.from({ length: c.index.length }, (_, i) => i);
  const r = recalcNormals({ positions: pos, index: flipWinding(idx) });
  assert.equal(r.pieces, 1);
  assert.equal(r.flipped, 12);
});

test("cleanMesh merges doubled corners, drops flat triangles and unused corners", () => {
  const c = cube();
  // Spread the cube over 36 corners (one per triangle corner), add a stray corner and a flat triangle.
  const pos: number[] = [];
  c.index.forEach((v) => pos.push(c.positions[v * 3]!, c.positions[v * 3 + 1]!, c.positions[v * 3 + 2]!));
  pos.push(9, 9, 9); // unused
  const idx = Array.from({ length: 36 }, (_, i) => i);
  idx.push(0, 0, 1); // a flat triangle
  const r = cleanMesh({ positions: new Float32Array(pos), index: Uint32Array.from(idx) });
  assert.equal(r.positions.length / 3, 8);
  assert.equal(r.index.length / 3, 12);
  assert.equal(r.degenerate, 1);
  assert.ok(r.merged >= 28);
  assert.ok(Math.abs(volume(r.positions, r.index) - 1) < 1e-6);
});

test("merging by distance joins close corners but keeps a texture seam when there is a uv", () => {
  const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.001, 0, 0, 1, 1, 0]);
  const idx = new Uint32Array([0, 1, 2, 3, 1, 4]);
  const same = cleanMesh({ positions: p, index: idx, uv: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 1]) }, { distance: 0.01 });
  assert.equal(same.positions.length / 3, 4);
  const seam = cleanMesh({ positions: p, index: idx, uv: new Float32Array([0, 0, 1, 0, 0, 1, 0.5, 0.5, 1, 1]) }, { distance: 0.01 });
  assert.equal(seam.positions.length / 3, 5);
  assert.equal(seam.uv!.length, 10);
  const exact = cleanMesh({ positions: p, index: idx }, { distance: 0 });
  assert.equal(exact.positions.length / 3, 5);
  assert.equal(analyze({ positions: p, index: idx }, 0.01).doubles, 1);
});

test("a mesh without an index, switches off and broken input", () => {
  const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const r = cleanMesh({ positions: p });
  assert.equal(r.positions.length / 3, 3);
  assert.deepEqual([...r.index], [0, 1, 2, 0, 1, 2]);
  const keep = cleanMesh({ positions: new Float32Array([...p, 7, 7, 7]), index: new Uint32Array([0, 1, 2]) }, { unused: false, merge: false });
  assert.equal(keep.positions.length / 3, 7);
  assert.throws(() => cleanMesh({ positions: new Float32Array([0, NaN, 0]) }), (e: unknown) => e instanceof CleanError && e.code === "input");
  assert.throws(() => cleanMesh({ positions: p, index: new Uint32Array([0, 1, 9]) }), CleanError);
  assert.throws(() => cleanMesh({ positions: p, uv: new Float32Array(2) }), CleanError);
  assert.throws(() => cleanMesh({ positions: new Float32Array(0) }), CleanError);
});

test("words about clean-up, Hebrew and English", () => {
  assert.equal(opFromWords("merge by distance"), "clean");
  assert.equal(opFromWords("remove doubles"), "clean");
  assert.equal(opFromWords("נקה את הרשת"), "clean");
  assert.equal(opFromWords("flip the normals"), "flip");
  assert.equal(opFromWords("הפוך את הנורמלים"), "flip");
  assert.equal(opFromWords("fix the normals so they face outside"), "recalc");
  assert.equal(opFromWords("recalculate normals"), "recalc");
  assert.equal(opFromWords("make it red"), null);
  assert.deepEqual(OPS, ["clean", "recalc", "flip", "fill", "loose", "manifold"]);
});

test("normals go along: a hard edge stays split, and orientNormals follows the winding", () => {
  // Two triangles sharing an edge at the same place but with normals 90 degrees apart (a hard edge): not merged.
  const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const n = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
  const r = cleanMesh({ positions: p, index: new Uint32Array([0, 1, 2, 3, 4, 5]), normals: n });
  assert.equal(r.positions.length / 3, 6);
  assert.equal(r.normals!.length, 18);
  const soft = cleanMesh({ positions: p, index: new Uint32Array([0, 1, 2, 3, 4, 5]), normals: new Float32Array(18).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0)) });
  assert.equal(soft.positions.length / 3, 4);
  const flipped = orientNormals(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Uint32Array([0, 2, 1]));
  assert.deepEqual([...flipped].map((v) => v + 0), [0, 0, -1, 0, 0, -1, 0, 0, -1]);
  assert.throws(() => cleanMesh({ positions: p, normals: new Float32Array(3) }), CleanError);
});


/** A cube with eight shared corners; `skip` face numbers are left out (a hole). Faces: 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z. */
function openCube(skip: number[]) {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1);
  const index: number[] = [];
  let f = 0;
  for (let ax = 0; ax < 3; ax++) for (const sg of [-1, 1]) {
    const a = (ax + 1) % 3, b = (ax + 2) % 3;
    const at = (u: number, v: number) => { const p = [0, 0, 0]; p[ax] = sg; p[a] = u; p[b] = v; return (p[0]! > 0 ? 1 : 0) | (p[1]! > 0 ? 2 : 0) | (p[2]! > 0 ? 4 : 0); };
    let quad = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
    const P = (i: number) => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const [p0, p1, p2] = [P(quad[0]!), P(quad[1]!), P(quad[2]!)];
    const e1 = p1.map((x, k) => x - p0[k]!), e2 = p2.map((x, k) => x - p0[k]!);
    const nrm = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    if (nrm[ax]! * sg < 0) quad = quad.reverse();
    if (!skip.includes(f++)) index.push(quad[0]!, quad[1]!, quad[2]!, quad[0]!, quad[2]!, quad[3]!);
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

/** Every undirected edge is used exactly twice and once in each direction: a closed, consistently turned surface. */
function closedAndConsistent(positions: Float32Array, index: Uint32Array): boolean {
  const key = (p: number) => `${positions[p * 3]!.toFixed(4)},${positions[p * 3 + 1]!.toFixed(4)},${positions[p * 3 + 2]!.toFixed(4)}`;
  const dir = new Map<string, number>();
  for (let t = 0; t < index.length; t += 3) for (let j = 0; j < 3; j++) { const k = `${key(index[t + j]!)}>${key(index[t + (j + 1) % 3]!)}`; dir.set(k, (dir.get(k) ?? 0) + 1); }
  for (const [k, c] of dir) { const [a, b] = k.split(">"); if (c !== 1 || dir.get(`${b}>${a}`) !== 1) return false; }
  return true;
}

test("fillHoles closes a missing cube face with two triangles that agree with the rest", () => {
  const m = openCube([5]);
  assert.equal(closedAndConsistent(m.positions, m.index), false);
  const r = fillHoles(m);
  assert.equal(r.filled, 1);
  assert.equal(r.added, 2);
  assert.equal(r.left, 0);
  assert.equal(r.index.length, 36);
  assert.equal(closedAndConsistent(r.positions, r.index), true);
  assert.equal(m.positions.length, 24, "the input is not changed");
});

test("fillHoles caps two holes, gives the cap its own normal and copies uv, and leaves long loops open", () => {
  const m = openCube([0, 1]);
  const uv = Float32Array.from({ length: 16 }, (_, i) => i / 16), normals = new Float32Array(24).fill(0.5);
  const r = fillHoles({ ...m, uv, normals });
  assert.equal(r.filled, 2);
  assert.equal(closedAndConsistent(r.positions, r.index), true);
  assert.equal(r.uv!.length, r.positions.length / 3 * 2);
  assert.equal(r.normals!.length, r.positions.length);
  const capNormal = Array.from(r.normals!.subarray(24 * 1, 24 * 1 + 3));
  assert.ok(Math.abs(Math.hypot(...capNormal) - 1) < 1e-5, "unit cap normal");
  const long = fillHoles(m, { maxEdges: 3 });
  assert.equal(long.filled, 0);
  assert.equal(long.left, 2);
});

test("fillHoles caps a concave L-shaped hole without folding", () => {
  // An L-shaped prism (five unit squares tall 1) with its top missing: the only hole is the L loop of 8 unit edges.
  const squares = [[0, 0], [1, 0], [2, 0], [0, 1], [0, 2]];
  const positions: number[] = [], id = new Map<string, number>();
  const vert = (x: number, y: number, z: number) => { const k = `${x},${y},${z}`; if (!id.has(k)) { id.set(k, id.size); positions.push(x, y, z); } return id.get(k)!; };
  const index: number[] = [], edges = new Map<string, [number, number, number, number]>();
  for (const [x, y] of squares) {
    const c = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as const; // counter-clockwise from +z
    index.push(vert(...c[0], 0), vert(...c[3], 0), vert(...c[2], 0), vert(...c[0], 0), vert(...c[2], 0), vert(...c[1], 0)); // bottom faces down
    for (let i = 0; i < 4; i++) {
      const [a, b] = [c[i]!, c[(i + 1) % 4]!], k = [a, b].map((p) => p.join(",")).sort().join("|");
      if (edges.has(k)) edges.delete(k); else edges.set(k, [a[0], a[1], b[0], b[1]]);
    }
  }
  for (const [ax, ay, bx, by] of edges.values()) {
    // The unit edge was found once with a direction; the outside is to its right only when it runs counter-clockwise, which it does for the kept one.
    index.push(vert(ax, ay, 0), vert(bx, by, 0), vert(bx, by, 1), vert(ax, ay, 0), vert(bx, by, 1), vert(ax, ay, 1));
  }
  const m = { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
  const r = fillHoles(m, { maxEdges: 12 });
  assert.equal(r.filled, 1);
  assert.equal(r.left, 0);
  assert.equal(r.added, 10, "twelve corners on the loop need ten triangles");
  assert.equal(closedAndConsistent(r.positions, r.index), true);
  let area = 0;
  for (let t = m.index.length; t < r.index.length; t += 3) {
    const [A, B, C] = [0, 1, 2].map((k) => [r.positions[r.index[t + k]! * 3]!, r.positions[r.index[t + k]! * 3 + 1]!]);
    const s = ((B![0]! - A![0]!) * (C![1]! - A![1]!) - (B![1]! - A![1]!) * (C![0]! - A![0]!)) / 2;
    assert.ok(s > 0, "every cap triangle faces up (no fold)");
    area += s;
  }
  assert.ok(Math.abs(area - 5) < 1e-5, `cap area ${area}`);
});

test("removeLoose drops floating bits and keeps the big piece", () => {
  const c = openCube([]);
  const positions = Float32Array.from([...c.positions, 10, 10, 10, 11, 10, 10, 10, 11, 10, 20, 20, 20, 21, 20, 20, 20, 21, 20]);
  const index = Uint32Array.from([...c.index, 8, 9, 10, 11, 12, 13]);
  const r = removeLoose({ positions, index });
  assert.equal(r.pieces, 3);
  assert.equal(r.removed, 2);
  assert.equal(r.trisRemoved, 2);
  assert.equal(r.index.length, 36);
  assert.equal(r.positions.length, 24);
  const keep = removeLoose({ positions, index }, { minShare: 0 });
  assert.equal(keep.removed, 0);
  const small = removeLoose({ positions, index }, { minTris: 2 });
  assert.equal(small.removed, 2);
  assert.equal(opFromWords("fill the holes"), "fill");
  assert.equal(opFromWords("remove loose pieces"), "loose");
  assert.equal(opFromWords("סגור את החורים"), "fill");
});

/** The most faces any edge has, counting corners by their number (not by place). */
function maxEdgeFaces(index: Uint32Array): number {
  const c = new Map<string, number>();
  for (let t = 0; t < index.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = index[t + j]!, b = index[t + (j + 1) % 3]!, k = a < b ? `${a}|${b}` : `${b}|${a}`;
    c.set(k, (c.get(k) ?? 0) + 1);
  }
  return Math.max(0, ...c.values());
}

test("repairNonManifold drops a doubled face and splits a fin that shares an edge with a cube", () => {
  const c = cube();
  const doubled = repairNonManifold({ positions: c.positions, index: Uint32Array.from([...c.index, ...c.index.subarray(0, 6)]) });
  assert.equal(doubled.doubles, 2);
  assert.equal(doubled.index.length, 36);
  assert.equal(doubled.added, 0);
  assert.ok(closedAndConsistent(doubled.positions, doubled.index));
  // A fin: one triangle on the cube's edge 0-1 (already used by two cube triangles).
  const fin = repairNonManifold({ positions: Float32Array.from([...c.positions, 0.5, -1, -1]), index: Uint32Array.from([...c.index, 0, 8, 1]) });
  assert.equal(fin.edges, 1);
  assert.ok(maxEdgeFaces(fin.index) <= 2);
  assert.equal(fin.index.length, 39);
  assert.equal(fin.added, 2);
  assert.ok(Math.abs(volume(fin.positions, fin.index.subarray(0, 36)) - 1) < 1e-6);
});

test("repairNonManifold gives each of two cubes touching at one corner its own corner", () => {
  const c = cube();
  const positions = [...c.positions];
  for (let i = 1; i < 8; i++) positions.push(c.positions[i * 3]! + 1, c.positions[i * 3 + 1]! + 1, c.positions[i * 3 + 2]! + 1);
  // The second cube's corner 0 is the first cube's corner 6 (the point 1,1,1); its other corners follow at 8...14.
  const b = Array.from(c.index, (i) => (i === 0 ? 6 : i + 7));
  const m = { positions: Float32Array.from(positions), index: Uint32Array.from([...c.index, ...b]) };
  const r = repairNonManifold(m);
  assert.equal(r.pinched, 1);
  assert.equal(r.added, 1);
  assert.equal(r.positions.length, m.positions.length + 3);
  const first = new Set(r.index.subarray(0, 36)), second = new Set(r.index.subarray(36));
  assert.ok(![...first].some((i) => second.has(i)), "no corner is shared by both cubes");
  assert.ok(maxEdgeFaces(r.index) <= 2);
  assert.ok(Math.abs(volume(r.positions, r.index.subarray(0, 36)) - 1) < 1e-6);
  assert.ok(Math.abs(volume(r.positions, r.index.subarray(36)) - 1) < 1e-6);
  const same = repairNonManifold(c);
  assert.equal(same.added + same.doubles + same.edges + same.pinched, 0);
});

test("the manifold op is known by words", () => {
  assert.ok(OPS.includes("manifold"));
  assert.equal(opFromWords("fix non-manifold edges"), "manifold");
  assert.equal(opFromWords("תקן קצוות לא סעפתיים"), "manifold");
});

/** A cube with the top face missing and a square patch (an island) floating inside the opening. */
function cubeWithIsland() {
  const m = openCube([5]);
  const positions = Float32Array.from([...m.positions, -0.5, -0.5, 1, 0.5, -0.5, 1, 0.5, 0.5, 1, -0.5, 0.5, 1]);
  return { positions, index: Uint32Array.from([...m.index, 8, 9, 10, 8, 10, 11]) };
}
function flatArea(p: Float32Array, idx: Uint32Array, from = 0, to = idx.length): number {
  let s = 0;
  for (let t = from; t < to; t += 3) {
    const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
    s += Math.abs((p[b]! - p[a]!) * (p[c + 1]! - p[a + 1]!) - (p[b + 1]! - p[a + 1]!) * (p[c]! - p[a]!)) / 2;
  }
  return s;
}

test("fillHoles bridges an island inside a hole instead of covering it", () => {
  const m = cubeWithIsland(), before = m.index.length;
  const r = fillHoles(m);
  assert.equal(r.filled, 1);
  assert.equal(r.islands, 1);
  assert.equal(r.left, 0);
  assert.ok(closedAndConsistent(r.positions, r.index));
  assert.ok(Math.abs(flatArea(r.positions, r.index, before) - 3) < 1e-5, "the cap is the opening minus the island");
  for (let t = before; t < r.index.length; t += 3) {
    let x = 0, y = 0;
    for (let j = 0; j < 3; j++) { x += r.positions[r.index[t + j]! * 3]! / 3; y += r.positions[r.index[t + j]! * 3 + 1]! / 3; }
    assert.ok(Math.abs(x) >= 0.5 - 1e-6 || Math.abs(y) >= 0.5 - 1e-6, "no cap triangle sits on the island");
  }
});

test("fillHoles with smooth adds inner corners to the cap and keeps it closed", () => {
  const m = cubeWithIsland(), plain = fillHoles(m), r = fillHoles(m, { smooth: 1 });
  assert.equal(r.filled, 1);
  assert.equal(r.added, plain.added * 3);
  assert.ok(closedAndConsistent(r.positions, r.index));
  assert.ok(Math.abs(flatArea(r.positions, r.index, m.index.length) - 3) < 1e-5);
  assert.equal(fillHoles(openCube([5])).added, 2);
  assert.equal(fillHoles(openCube([5]), { smooth: 0 }).added, 2);
});
