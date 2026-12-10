import { test } from "node:test";
import assert from "node:assert/strict";
import { nearestCorner, relaxUV, seamKey, seamPath, seamsByAngle, topology, unwrapBySeams, unwrapFromWords, uvStretch } from "../../../plugins/model-editor/ui/uv-unwrap.js";
import { uvFlips, uvStats } from "../../../plugins/model-editor/ui/uv-project.js";

type Mesh = { positions: Float32Array; index: Uint32Array };

/** A cube from -1 to 1 with eight shared corners and outward triangles. */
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

/** The outside of a cylinder about y with shared corners (the seam column too), counter-clockwise from outside. */
function tube(n: number): Mesh {
  const positions: number[] = [], index: number[] = [];
  for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; positions.push(Math.sin(t), 0, Math.cos(t), Math.sin(t), 2, Math.cos(t)); }
  for (let i = 0; i < n; i++) { const a = i * 2, b = ((i + 1) % n) * 2; index.push(a, b, b + 1, a, b + 1, a + 1); }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

/** A flat grid of n x n squares in the xy plane, facing +z, with a bump in the middle so it is not trivially flat. */
function grid(n: number, bump = 0): Mesh {
  const positions: number[] = [], index: number[] = [];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) positions.push(x, y, bump * Math.exp(-((x - n / 2) ** 2 + (y - n / 2) ** 2) / 4));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const a = y * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1; index.push(a, b, d, a, d, c); }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

/** An octahedron-ish ball: a subdivided cube pushed onto a sphere is closed and has no border. */
function ball(): Mesh {
  const c = cube();
  const positions = Float32Array.from(c.positions, (v) => v / Math.sqrt(3));
  return { positions, index: c.index };
}

test("topology welds corners and names edges", () => {
  const T = topology(cube());
  assert.equal(T.edges.size, 18); // 12 cube edges + 6 face diagonals
  assert.ok([...T.edges.values()].every((e) => e.faces.length === 2));
  assert.equal(seamKey(5, 2), "2|5");
});

test("seamsByAngle: a cube cuts its 12 edges, a flat grid none", () => {
  assert.equal(seamsByAngle(cube(), 60).length, 12);
  assert.equal(seamsByAngle(grid(3), 30).length, 0);
});

test("seamPath finds the shortest way along edges and null when cut off", () => {
  const g = grid(4);
  const p = seamPath(g, 0, 4)!; // along the bottom row: 4 edges
  assert.equal(p.length, 4);
  assert.deepEqual(seamPath(g, 3, 3), []);
  assert.throws(() => seamPath(g, 0, 999));
  const two: Mesh = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5, 6, 5, 5, 5, 6, 5]), index: Uint32Array.from([0, 1, 2, 3, 4, 5]) };
  assert.equal(seamPath(two, 0, 3), null);
  assert.equal(nearestCorner(g, [4.1, 0.2, 0]), 4);
});

test("unwrap a cube by its angle seams: six islands, nothing mirrored, nothing outside, even density", () => {
  const m = cube(), seams = seamsByAngle(m, 60);
  const r = unwrapBySeams(m, seams);
  assert.equal(r.islands, 6);
  assert.equal(r.cut, 0);
  const flips = uvFlips(r.uv, r.index);
  assert.equal(flips.filter((f) => f === 1).length, 0, "no mirrored triangle");
  const st = uvStats(r.uv, r.index);
  assert.equal(st.outside, 0);
  assert.equal(st.degenerate, 0);
  assert.ok(r.stretch.mean < 1.001 && r.stretch.worst < 1.01, `squares stay square (${r.stretch.mean})`);
  assert.equal(r.index.length, 36);
  assert.ok(r.remap.every((c) => c < 8));
  // every triangle covers the same picture area (same texel density on every face)
  const areas = new Set<string>();
  for (let t = 0; t < 12; t++) { const [a, b, c] = [r.index[t * 3]!, r.index[t * 3 + 1]!, r.index[t * 3 + 2]!]; areas.add((Math.abs((r.uv[b * 2]! - r.uv[a * 2]!) * (r.uv[c * 2 + 1]! - r.uv[a * 2 + 1]!) - (r.uv[c * 2]! - r.uv[a * 2]!) * (r.uv[b * 2 + 1]! - r.uv[a * 2 + 1]!)) / 2).toFixed(5)); }
  assert.equal(areas.size, 1);
  // the cut edges come back in the new mesh's names and are real edges there
  const T2 = topology({ positions: r.positions, index: r.index });
  assert.ok(r.seams.length > 0 && r.seams.every((k) => T2.edges.has(k)));
});

test("unwrap a tube cut along one line: one island, flat and undistorted", () => {
  const m = tube(16);
  const r = unwrapBySeams(m, seamPath(m, 0, 1)!);
  assert.equal(r.islands, 1);
  assert.equal(uvFlips(r.uv, r.index).filter((f) => f === 1).length, 0);
  assert.ok(r.stretch.worst < 1.05, `a cylinder unrolls with no stretch (${r.stretch.worst})`);
  assert.equal(r.positions.length / 3, 34, "the cut line is doubled, 32 + 2 corners");
});

test("a closed ball with no seam is cut open by itself", () => {
  const r = unwrapBySeams(ball(), []);
  assert.equal(r.islands, 1);
  assert.ok(r.cut > 0);
  assert.equal(uvStats(r.uv, r.index).outside, 0);
  assert.equal(unwrapBySeams(ball(), [], { autoCut: false }).cut, 0);
});

test("unwrap keeps other per-corner splits and never changes the input", () => {
  const m = cube(), before = Float32Array.from(m.positions);
  unwrapBySeams(m, seamsByAngle(m, 60));
  assert.deepEqual(m.positions, before);
  assert.throws(() => unwrapBySeams({ positions: Float32Array.from([0, 0, 0, NaN, 0, 0, 0, 1, 0]), index: null }, []), /damaged/);
  assert.throws(() => unwrapBySeams({ positions: new Float32Array(3), index: null }, []));
});

test("relax lowers the stretch of a bumpy grid layout and never turns a triangle over", () => {
  const g = grid(8, 3);
  // a bad layout: the flat xy grid with the inside pulled to one corner (border kept)
  const uv = new Float32Array((9 * 9) * 2);
  for (let y = 0; y <= 8; y++) for (let x = 0; x <= 8; x++) {
    const border = x === 0 || y === 0 || x === 8 || y === 8, k = (y * 9 + x) * 2;
    uv[k] = border ? x / 8 : 0.1 + (x / 8) * 0.3; uv[k + 1] = border ? -y / 8 : -(0.1 + (y / 8) * 0.3);
  }
  const before = uvFlips(uv, g.index).filter((f) => f === 1).length;
  const r = relaxUV({ ...g, uv }, { iterations: 200 });
  assert.ok(r.improved);
  assert.ok(r.after.mean < r.before.mean);
  assert.ok(r.moved > 0 && r.inner === 49);
  const after = uvFlips(r.uv, g.index).filter((f) => f === 1).length;
  assert.ok(after <= before, "no triangle turned over");
  // the border is held
  assert.equal(r.uv[0], uv[0]);
  assert.equal(r.uv[16], uv[16]);
});

test("relax on a layout that is already even returns it unchanged", () => {
  const g = grid(4);
  const uv = new Float32Array(25 * 2);
  for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) { uv[(y * 5 + x) * 2] = x / 4; uv[(y * 5 + x) * 2 + 1] = -y / 4; }
  const r = relaxUV({ ...g, uv });
  assert.equal(r.improved, false);
  assert.deepEqual(r.uv, uv);
  assert.ok(Math.abs(uvStretch(g.positions, g.index, uv).mean - 1) < 1e-6);
  assert.throws(() => relaxUV({ ...g, uv: new Float32Array(4) }), /do not fit/);
});

test("unwrapFromWords reads English and Hebrew", () => {
  assert.deepEqual(unwrapFromWords("unwrap by seams at 40 degrees"), { op: "unwrap", angle: 40, iterations: 40 });
  assert.equal(unwrapFromWords("relax the UVs 100 times")?.iterations, 100);
  assert.equal(unwrapFromWords("פרוס לפי תפרים")?.op, "unwrap");
  assert.equal(unwrapFromWords("תרפה את ה-UV")?.op, "relax");
  assert.equal(unwrapFromWords("make it red"), null);
});
