// The 3D editor's unwrap by seams (Blender's Mark Seam + Unwrap, Maya's Cut UV Edges + Unfold, RizomUV's Unfold) and UV
// relax (Blender's Minimize Stretch, Maya's Relax) as pure logic: no three.js, no DOM. A seam is an edge where the surface
// is cut open; the pieces (islands) are flattened one by one with Least Squares Conformal Maps (Levy et al. 2002: the
// flattening that keeps angles as well as a flat picture can; two corners are pinned, the rest solved by conjugate
// gradients, no library), turned so the long side lies along u, scaled to the same texel density, and packed (uv-project.js
// `packUV`). Relax then evens out the inside of an island with the boundary held, by cotangent-weighted smoothing that
// never lets a triangle turn over. The same file runs in the editor's UV row, the chat tool `model_unwrap`
// (packages/core/src/model-unwrap-tool.ts) and the tests (packages/core/src/model-unwrap.test.ts).
//
// Conventions follow uv-project.js: the picture's origin is the top-left, v grows downward, a face seen from outside is not
// mirrored. Edges are named by the two welded corner numbers (`edgeKey` of bevel.js, so the editor's edge picking and
// these seams speak the same names); corners at the same place are one welded point whatever their normals or uv.

import { corners, weld } from "./subdivide.js";
import { UvError, packUV } from "./uv-project.js";

/** Most triangles worked on, most conjugate-gradient steps per island, most relax sweeps. */
export const LIMITS = { tris: 200000, cgSteps: 2500, sweeps: 500 };

/** The name of the edge between two welded corners (the smaller number first), the same as bevel.js's `edgeKey`. */
export const seamKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const P = (pos, v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];

/**
 * Checks a mesh and builds its welded topology: the welded id of each corner, the triangles in welded ids, and every edge
 * with the triangles that use it.
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null}} mesh
 * @returns {{n: number, idx: Uint32Array, tc: number, w: Uint32Array, tri: Uint32Array, ok: Uint8Array, edges: Map<string, {a: number, b: number, faces: number[]}>}}
 * @throws {UvError} for a damaged mesh ("input") or more than LIMITS.tris triangles ("big")
 */
export function topology(mesh) {
  const pos = mesh?.positions;
  if (!pos || pos.length < 9 || pos.length % 3 !== 0) throw new UvError("input", "Not a triangle mesh");
  const n = pos.length / 3, count = mesh.index ? mesh.index.length : n;
  if (count % 3 !== 0 || count < 3) throw new UvError("input", "Not a triangle mesh");
  if (count / 3 > LIMITS.tris) throw new UvError("big", "Too many triangles to unwrap");
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new UvError("input", "A corner has a damaged number");
  const idx = corners(n, mesh.index), tc = idx.length / 3;
  for (let i = 0; i < idx.length; i++) if (!(idx[i] < n)) throw new UvError("input", "A triangle names a corner that is not there");
  const w = weld(pos, n), tri = new Uint32Array(tc * 3), ok = new Uint8Array(tc), edges = new Map();
  for (let t = 0; t < tc; t++) {
    const a = w[idx[t * 3]], b = w[idx[t * 3 + 1]], c = w[idx[t * 3 + 2]];
    tri[t * 3] = a; tri[t * 3 + 1] = b; tri[t * 3 + 2] = c;
    if (a === b || b === c || c === a) continue; // a flat sliver: never part of an island's edges
    ok[t] = 1;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const k = seamKey(x, y), e = edges.get(k);
      if (e) e.faces.push(t); else edges.set(k, { a: Math.min(x, y), b: Math.max(x, y), faces: [t] });
    }
  }
  return { n, idx, tc, w, tri, ok, edges };
}

/** A triangle's normal (its length is twice the area), from welded corners. */
const faceN = (T, pos, t) => cross(sub(P(pos, T.tri[t * 3 + 1]), P(pos, T.tri[t * 3])), sub(P(pos, T.tri[t * 3 + 2]), P(pos, T.tri[t * 3])));

/**
 * The edges to cut where the surface bends by at least `angleDeg` (Blender's "Smart UV Project" splits the same way; a cube
 * gets its twelve edges, a smooth sphere none).
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null}} mesh
 * @param {number} angleDeg  1-180, default 66.
 * @returns {string[]} edge names
 */
export function seamsByAngle(mesh, angleDeg = 66) {
  const T = topology(mesh), out = [];
  const limit = Math.cos((Math.min(180, Math.max(1, Number(angleDeg) || 66)) * Math.PI) / 180);
  for (const [k, e] of T.edges) {
    if (e.faces.length !== 2) continue;
    const n1 = faceN(T, mesh.positions, e.faces[0]), n2 = faceN(T, mesh.positions, e.faces[1]);
    const l = len(n1) * len(n2);
    if (l > 0 && dot(n1, n2) / l <= limit + 1e-9) out.push(k);
  }
  return out;
}

/**
 * The corner nearest to a point, for choosing a seam's ends by a tap or by coordinates.
 *
 * @param {{positions: ArrayLike<number>}} mesh  @param {number[]} point  x, y, z in the mesh's space
 * @returns {number} a corner number, or -1 for an empty mesh
 */
export function nearestCorner(mesh, point) {
  const pos = mesh.positions, n = Math.floor(pos.length / 3);
  let best = -1, bd = Infinity;
  for (let i = 0; i < n; i++) {
    const d = (pos[i * 3] - point[0]) ** 2 + (pos[i * 3 + 1] - point[1]) ** 2 + (pos[i * 3 + 2] - point[2]) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/** A tiny binary min-heap of [priority, value] pairs, for the shortest path. */
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(p, v) {
    const a = this.a; a.push([p, v]);
    for (let i = a.length - 1; i > 0;) { const j = (i - 1) >> 1; if (a[j][0] <= a[i][0]) break; [a[i], a[j]] = [a[j], a[i]]; i = j; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; }
    }
    return top;
  }
}

/**
 * The shortest way along edges between two corners (Blender's "Mark Seam from path"; Maya's shortest edge path). The edges
 * can be turned into seams to cut a closed shape open.
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null}} mesh
 * @param {number} from  A corner number.  @param {number} to  A corner number.
 * @param {(key: string, edge: {a: number, b: number, faces: number[]}) => boolean} [allowed]  Edges that may be used (default all).
 * @returns {string[] | null} the edge names in order, [] when both corners are the same place, null when there is no way
 * @throws {UvError} for a damaged mesh or a corner that is not there
 */
export function seamPath(mesh, from, to, allowed) {
  const T = topology(mesh);
  if (!(from >= 0 && from < T.n && to >= 0 && to < T.n)) throw new UvError("input", "A seam end is not a corner of the mesh");
  return pathOn(T, mesh.positions, T.w[from], T.w[to], allowed);
}

/** Dijkstra over welded corners on the topology `T`; `a` and `b` are welded ids. */
function pathOn(T, pos, a, b, allowed) {
  if (a === b) return [];
  const adj = new Map();
  for (const [k, e] of T.edges) {
    if (allowed && !allowed(k, e)) continue;
    const l = len(sub(P(pos, e.a), P(pos, e.b)));
    (adj.get(e.a) ?? adj.set(e.a, []).get(e.a)).push([e.b, l, k]);
    (adj.get(e.b) ?? adj.set(e.b, []).get(e.b)).push([e.a, l, k]);
  }
  const dist = new Map([[a, 0]]), via = new Map(), heap = new Heap();
  heap.push(0, a);
  while (heap.size) {
    const [d, v] = heap.pop();
    if (d > (dist.get(v) ?? Infinity)) continue;
    if (v === b) break;
    for (const [u, l, k] of adj.get(v) ?? []) {
      const nd = d + l;
      if (nd < (dist.get(u) ?? Infinity)) { dist.set(u, nd); via.set(u, [v, k]); heap.push(nd, u); }
    }
  }
  if (!via.has(b)) return null;
  const out = [];
  for (let v = b; v !== a;) { const [p, k] = via.get(v); out.push(k); v = p; }
  return out.reverse();
}

/** Triangle -> island number through edges that are not seams and have exactly two triangles. */
function labelIslands(T, seams) {
  const parent = new Int32Array(T.tc).map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (const [k, e] of T.edges) if (e.faces.length === 2 && !seams.has(k)) { const x = find(e.faces[0]), y = find(e.faces[1]); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); }
  const ids = new Map(), of = new Int32Array(T.tc).fill(-1);
  for (let t = 0; t < T.tc; t++) if (T.ok[t]) { const r = find(t); if (!ids.has(r)) ids.set(r, ids.size); of[t] = ids.get(r); }
  return { of, count: ids.size };
}

/**
 * Flattens one island with LSCM. Returns u,v (y-up, like the face seen from outside) per welded corner of the island.
 *
 * @param {object} T  The topology.  @param {ArrayLike<number>} pos  The corners.  @param {number[]} tris  The island's triangles.
 * @returns {Map<number, number[]>} welded corner -> [u, v], in the mesh's own size
 */
function flatten(T, pos, tris, fan) {
  // A point of the island is a fan: the triangles around one welded corner that touch through edges that are not cut. A
  // corner on a seam that the island meets twice (the cut line of a tube) is two points, so the seam really opens.
  const local = new Map(), ids = [];
  for (const t of tris) for (let j = 0; j < 3; j++) { const v = fan[t * 3 + j]; if (!local.has(v)) { local.set(v, ids.length); ids.push(v); } }
  const W = (i) => T.tri[ids[i]]; // the welded corner of a point (a fan is named by one of its own corner slots)
  const m = ids.length, out = new Map();
  if (m < 3) { ids.forEach((v, i) => out.set(v, [i, 0])); return out; }
  // Rows: each triangle gives W (complex weights of its three corners) in its own flat frame, scaled by 1/sqrt(twice the area).
  const rows = [];
  for (const t of tris) {
    const v = [0, 1, 2].map((j) => fan[t * 3 + j]), p = [0, 1, 2].map((j) => P(pos, T.tri[t * 3 + j]));
    const e1 = sub(p[1], p[0]), l1 = len(e1);
    if (l1 === 0) continue;
    const ex = [e1[0] / l1, e1[1] / l1, e1[2] / l1], nrm = cross(e1, sub(p[2], p[0])), d = len(nrm);
    if (d < 1e-30) continue;
    const ey = cross([nrm[0] / d, nrm[1] / d, nrm[2] / d], ex);
    const q = p.map((x) => { const r = sub(x, p[0]); return [dot(r, ex), dot(r, ey)]; });
    const s = 1 / Math.sqrt(d);
    const wr = [(q[2][0] - q[1][0]) * s, (q[0][0] - q[2][0]) * s, (q[1][0] - q[0][0]) * s];
    const wi = [(q[2][1] - q[1][1]) * s, (q[0][1] - q[2][1]) * s, (q[1][1] - q[0][1]) * s];
    rows.push({ i: v.map((x) => local.get(x)), a: wr, b: wi });
  }
  if (!rows.length) { ids.forEach((v, i) => out.set(v, [i, 0])); return out; }
  // Two pinned corners far apart: the farthest from the first corner, then the farthest from that one.
  const far = (from) => { let best = from, bd = -1; for (let i = 0; i < m; i++) { const d = len(sub(P(pos, W(i)), P(pos, W(from)))); if (d > bd) { bd = d; best = i; } } return best; };
  const p1 = far(far(0)), p2 = far(p1), span = len(sub(P(pos, W(p1)), P(pos, W(p2)))) || 1;
  // Start: the island flat along its two longest box sides, fitted to the pins by a similarity so the solver begins close.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m; i++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], pos[W(i) * 3 + a]); hi[a] = Math.max(hi[a], pos[W(i) * 3 + a]); }
  const order = [0, 1, 2].sort((x, y) => (hi[y] - lo[y]) - (hi[x] - lo[x])), ax = order[0], ay = order[1];
  const X = new Float64Array(2 * m);
  for (let i = 0; i < m; i++) { X[i] = pos[W(i) * 3 + ax] - lo[ax]; X[m + i] = pos[W(i) * 3 + ay] - lo[ay]; }
  const zr = X[p2] - X[p1], zi = X[m + p2] - X[m + p1], zl = Math.hypot(zr, zi);
  const tx = [0, 0], ty = [span, 0], pa = [X[p1], X[m + p1]];
  if (zl > 1e-12 * span) {
    const cr = (span * zr) / (zl * zl), ci = (-span * zi) / (zl * zl); // (span + 0i) / (z2 - z1)
    for (let i = 0; i < m; i++) { const dx = X[i] - pa[0], dy = X[m + i] - pa[1]; X[i] = dx * cr - dy * ci; X[m + i] = dx * ci + dy * cr; }
  } else X.fill(0);
  X[p1] = tx[0]; X[m + p1] = tx[1]; X[p2] = ty[0]; X[m + p2] = ty[1];
  const free = new Uint8Array(2 * m).fill(1);
  for (const p of [p1, p2]) { free[p] = 0; free[m + p] = 0; }
  // y = A x (two residual rows per triangle), z = A^T y, both only on free unknowns.
  const mulA = (x, y) => {
    for (let r = 0; r < rows.length; r++) {
      const { i, a, b } = rows[r];
      let r1 = 0, r2 = 0;
      for (let j = 0; j < 3; j++) { r1 += a[j] * x[i[j]] - b[j] * x[m + i[j]]; r2 += b[j] * x[i[j]] + a[j] * x[m + i[j]]; }
      y[r * 2] = r1; y[r * 2 + 1] = r2;
    }
  };
  const mulAt = (y, z) => {
    z.fill(0);
    for (let r = 0; r < rows.length; r++) {
      const { i, a, b } = rows[r], r1 = y[r * 2], r2 = y[r * 2 + 1];
      for (let j = 0; j < 3; j++) { z[i[j]] += a[j] * r1 + b[j] * r2; z[m + i[j]] += -b[j] * r1 + a[j] * r2; }
    }
    for (let k = 0; k < 2 * m; k++) if (!free[k]) z[k] = 0;
  };
  // Conjugate gradients on the least squares problem (CGLS): the residual is -A x for the part that is not fixed.
  const res = new Float64Array(rows.length * 2), q = new Float64Array(rows.length * 2), s = new Float64Array(2 * m), pd = new Float64Array(2 * m);
  mulA(X, res);
  for (let k = 0; k < res.length; k++) res[k] = -res[k];
  mulAt(res, s);
  pd.set(s);
  let gamma = 0;
  for (let k = 0; k < s.length; k++) gamma += s[k] * s[k];
  const g0 = gamma, steps = Math.min(LIMITS.cgSteps, 2 * m + 50);
  for (let it = 0; it < steps && gamma > 1e-22 * (g0 || 1) && g0 > 0; it++) {
    mulA(pd, q);
    let qq = 0;
    for (let k = 0; k < q.length; k++) qq += q[k] * q[k];
    if (!(qq > 0)) break;
    const alpha = gamma / qq;
    for (let k = 0; k < X.length; k++) X[k] += alpha * pd[k];
    for (let k = 0; k < res.length; k++) res[k] -= alpha * q[k];
    mulAt(res, s);
    let g1 = 0;
    for (let k = 0; k < s.length; k++) g1 += s[k] * s[k];
    const beta = g1 / gamma;
    for (let k = 0; k < pd.length; k++) pd[k] = s[k] + beta * pd[k];
    gamma = g1;
  }
  ids.forEach((v, i) => out.set(v, [X[i], X[m + i]]));
  return out;
}

/** Mean of the squares: the signed area of a flat triangle's u,v (y up). */
const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);

/**
 * Unwraps a mesh along its seams: cuts it into islands at the seams (and at the borders), flattens each island keeping
 * angles as well as possible, gives all islands the same texel density, turns each so its long side is along u, and packs
 * them in the 0-1 square. A closed island with no seam at all (a ball) is cut open along its longest shortest-path so it
 * can be flattened (`autoCut`, on by default). The input is not changed.
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null}} mesh
 * @param {Iterable<string>} seams  Edge names (see `seamKey`, `seamsByAngle`, `seamPath`); names that are not edges are ignored.
 * @param {{padding?: number, autoCut?: boolean}} [o]  `padding` between islands (share of the picture, default 0.01).
 * @returns {{positions: Float32Array, index: Uint32Array, uv: Float32Array, remap: Uint32Array, islands: number, cut: number, seams: string[], used: number, stretch: {mean: number, worst: number}}}
 *   a new indexed mesh: `remap[i]` is the original corner of new corner `i`, `seams` the cut edges as named in the new mesh,
 *   `cut` how many edges were cut by `autoCut`
 * @throws {UvError} for a damaged mesh, too many triangles, or a mesh with no usable triangle
 */
export function unwrapBySeams(mesh, seams, o = {}) {
  const T = topology(mesh), pos = mesh.positions, set = new Set();
  for (const k of seams ?? []) if (T.edges.has(k)) set.add(k);
  let lab = labelIslands(T, set), cut = 0;
  if (!lab.count) throw new UvError("input", "The mesh has no usable triangle");
  if (o.autoCut !== false) {
    // An island without any border cannot be laid flat: open it along the path between two far-apart corners of it.
    const open = new Uint8Array(lab.count);
    for (const [k, e] of T.edges) for (const f of e.faces) if (e.faces.length !== 2 || set.has(k)) open[lab.of[f]] = 1;
    let any = false;
    for (let isl = 0; isl < lab.count; isl++) {
      if (open[isl]) continue;
      const vs = new Set();
      lab.of.forEach((x, t) => { if (x === isl) for (let j = 0; j < 3; j++) vs.add(T.tri[t * 3 + j]); });
      const list = [...vs], a = list[0];
      const far = (from) => { let best = from, bd = -1; for (const v of list) { const d = len(sub(P(pos, v), P(pos, from))); if (d > bd) { bd = d; best = v; } } return best; };
      const b = far(far(a));
      const path = pathOn(T, pos, b, far(b), (k, e) => lab.of[e.faces[0]] === isl);
      for (const k of path ?? []) if (!set.has(k)) { set.add(k); cut++; any = true; }
    }
    if (any) lab = labelIslands(T, set);
  }
  // Fans: corner slots joined across every edge that is not cut.
  const slot = new Int32Array(T.tc * 3).map((_, i) => i);
  const root = (i) => { while (slot[i] !== i) { slot[i] = slot[slot[i]]; i = slot[i]; } return i; };
  const slotOf = (t, v) => { for (let j = 0; j < 3; j++) if (T.tri[t * 3 + j] === v) return t * 3 + j; return -1; };
  for (const [k, e] of T.edges) {
    if (e.faces.length !== 2 || set.has(k)) continue;
    for (const v of [e.a, e.b]) { const x = root(slotOf(e.faces[0], v)), y = root(slotOf(e.faces[1], v)); if (x !== y) slot[Math.max(x, y)] = Math.min(x, y); }
  }
  const fan = new Int32Array(T.tc * 3).map((_, i) => root(i));
  // Flatten every island, in the mesh's own size, with the right way round, turned so the long side is u, v then runs down.
  const byIsland = Array.from({ length: lab.count }, () => []);
  lab.of.forEach((x, t) => { if (x >= 0) byIsland[x].push(t); });
  const node = new Map(); // fan -> node number, for the packer
  const nodeUV = [];
  const uvOf = byIsland.map((tris) => {
    const flat = flatten(T, pos, tris, fan);
    let signed = 0, a3 = 0;
    for (const t of tris) {
      const [a, b, c] = [0, 1, 2].map((j) => flat.get(fan[t * 3 + j]));
      signed += area2(a, b, c);
      a3 += len(faceN(T, pos, t)) / 2;
    }
    const mirror = signed < 0 ? -1 : 1;
    let au = 0;
    for (const t of tris) { const [a, b, c] = [0, 1, 2].map((j) => flat.get(fan[t * 3 + j])); au += Math.abs(area2(a, b, c)) / 2; }
    const scale = au > 0 ? Math.sqrt(a3 / au) : 1;
    // Principal axis of the island's points, so a long island lies flat.
    let mx = 0, my = 0, cnt = 0;
    for (const p of flat.values()) { mx += p[0] * mirror; my += p[1]; cnt++; }
    mx /= cnt; my /= cnt;
    let cxx = 0, cyy = 0, cxy = 0;
    for (const p of flat.values()) { const x = p[0] * mirror - mx, y = p[1] - my; cxx += x * x; cyy += y * y; cxy += x * y; }
    const th = 0.5 * Math.atan2(2 * cxy, cxx - cyy), cs = Math.cos(th), sn = Math.sin(th);
    const res = new Map();
    for (const [v, p] of flat) {
      const x = (p[0] * mirror - mx) * scale, y = (p[1] - my) * scale;
      res.set(v, [x * cs + y * sn, -(-x * sn + y * cs)]); // rotate by -th, then v runs down
    }
    return res;
  });
  const proxy = new Uint32Array(T.tc * 3);
  const nodeOf = (isl, v) => { const k = v; let id = node.get(k); if (id === undefined) { id = node.size; node.set(k, id); nodeUV.push(uvOf[isl].get(v)); } return id; };
  for (let t = 0; t < T.tc; t++) if (lab.of[t] >= 0) for (let j = 0; j < 3; j++) proxy[t * 3 + j] = nodeOf(lab.of[t], fan[t * 3 + j]);
  const flatUV = new Float32Array(nodeUV.length * 2);
  nodeUV.forEach((p, i) => { flatUV[i * 2] = p[0]; flatUV[i * 2 + 1] = p[1]; });
  const live = [];
  for (let t = 0; t < T.tc; t++) if (lab.of[t] >= 0) live.push(t);
  const liveIdx = new Uint32Array(live.length * 3);
  live.forEach((t, i) => { for (let j = 0; j < 3; j++) liveIdx[i * 3 + j] = proxy[t * 3 + j]; });
  const packed = packUV(flatUV, liveIdx, { padding: o.padding });
  // New corners: one per (island, original corner) so normals and colours keep their own splits; uv by (island, welded corner).
  const corner = new Map(), remap = [], positions = [], uvs = [], index = new Uint32Array(live.length * 3);
  live.forEach((t, i) => {
    for (let j = 0; j < 3; j++) {
      const c = T.idx[t * 3 + j], k = c * T.tc * 3 + fan[t * 3 + j];
      let id = corner.get(k);
      if (id === undefined) {
        id = remap.length; corner.set(k, id); remap.push(c);
        positions.push(pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]);
        const nid = node.get(fan[t * 3 + j]);
        uvs.push(packed.uv[nid * 2], packed.uv[nid * 2 + 1]);
      }
      index[i * 3 + j] = id;
    }
  });
  const out = { positions: Float32Array.from(positions), index, uv: Float32Array.from(uvs), remap: Uint32Array.from(remap) };
  // The cut edges as the new mesh names them.
  const nw = weld(out.positions, out.remap.length), oldToNew = new Map();
  out.remap.forEach((c, i) => { if (!oldToNew.has(T.w[c])) oldToNew.set(T.w[c], nw[i]); });
  const named = [];
  for (const k of set) { const e = T.edges.get(k), a = oldToNew.get(e.a), b = oldToNew.get(e.b); if (a !== undefined && b !== undefined) named.push(seamKey(a, b)); }
  return { ...out, islands: lab.count, cut, seams: named, used: packed.used, stretch: uvStretch(out.positions, out.index, out.uv) };
}

/**
 * How much a layout stretches the surface, as Sander's L2 stretch per triangle, scaled so a layout that is only bigger or
 * smaller than the surface (the same everywhere) counts as perfect: 1 is no stretch, 2 is about twice as stretched.
 *
 * @param {ArrayLike<number>} positions  @param {ArrayLike<number> | null} index  @param {ArrayLike<number>} uv
 * @returns {{mean: number, worst: number}} `mean` weighted by area, `worst` the largest of any triangle; both 1 for no triangle
 */
export function uvStretch(positions, index, uv) {
  const tc = Math.floor((index && index.length ? index.length : positions.length / 3) / 3);
  const at = (t, k) => (index && index.length ? index[t * 3 + k] : t * 3 + k);
  const list = [];
  let a3 = 0, au = 0;
  for (let t = 0; t < tc; t++) {
    const [i, j, k] = [at(t, 0), at(t, 1), at(t, 2)], p = [P(positions, i), P(positions, j), P(positions, k)];
    const e1 = sub(p[1], p[0]), e2 = sub(p[2], p[0]), l1 = len(e1), d = len(cross(e1, e2));
    if (l1 === 0 || d < 1e-30) continue;
    // The triangle's own flat frame: p0 = (0,0), p1 = (l1,0), p2 = (x2,y2).
    const x2 = dot(e2, e1) / l1, y2 = d / l1;
    const u = [[uv[j * 2] - uv[i * 2], uv[j * 2 + 1] - uv[i * 2 + 1]], [uv[k * 2] - uv[i * 2], uv[k * 2 + 1] - uv[i * 2 + 1]]];
    // J maps the flat frame to the picture: columns are d(uv)/dx and d(uv)/dy.
    const jx = [u[0][0] / l1, u[0][1] / l1], jy = [(u[1][0] - x2 * jx[0]) / y2, (u[1][1] - x2 * jx[1]) / y2];
    const fro = jx[0] ** 2 + jx[1] ** 2 + jy[0] ** 2 + jy[1] ** 2;
    const det = Math.abs(jx[0] * jy[1] - jx[1] * jy[0]);
    list.push({ fro, det, area: d / 2 });
    a3 += d / 2; au += det * (d / 2);
  }
  if (!list.length || !(au > 0)) return { mean: 1, worst: 1 };
  const k2 = au / a3; // picture area per surface area
  let sum = 0, worst = 1;
  for (const s of list) {
    const l2 = Math.sqrt(s.fro / 2 / k2);
    sum += l2 * s.area; if (l2 > worst) worst = l2;
  }
  return { mean: sum / a3, worst };
}

/**
 * Evens out the inside of the islands of a layout with their borders held (Blender's "Minimize Stretch", Maya's "Relax"):
 * every inner point moves toward the cotangent-weighted average of its neighbours, a little each sweep, and a move that
 * would turn a triangle over is not made. Border points (a seam, an open edge) do not move, so islands keep their place and
 * outline. If the layout does not get less stretched the original is returned. The input is not changed.
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null, uv: ArrayLike<number>}} mesh
 * @param {{iterations?: number, strength?: number}} [o]  `iterations` 1-500 (default 40); `strength` 0.05-1 (default 1).
 * @returns {{uv: Float32Array, moved: number, before: {mean: number, worst: number}, after: {mean: number, worst: number}, improved: boolean, inner: number}}
 *   `moved` points that moved, `inner` free points
 * @throws {UvError} for a damaged mesh, or UVs that do not fit the corners ("input")
 */
export function relaxUV(mesh, o = {}) {
  const T = topology(mesh), pos = mesh.positions, uv = mesh.uv;
  if (!uv || uv.length !== T.n * 2) throw new UvError("input", "The picture coordinates do not fit the corners");
  for (let i = 0; i < uv.length; i++) if (!Number.isFinite(uv[i])) throw new UvError("input", "The layout has a damaged number");
  const sweeps = Math.min(LIMITS.sweeps, Math.max(1, Math.round(Number(o.iterations) || 40))), strength = Math.min(1, Math.max(0.05, Number(o.strength) || 1));
  // A point of the layout = a welded corner with one picture position (a seam splits a corner into two points).
  const nodes = new Map(), cur = [];
  const nodeOf = (c) => {
    const k = `${T.w[c]}|${Math.round(uv[c * 2] * 1e5)}|${Math.round(uv[c * 2 + 1] * 1e5)}`;
    let id = nodes.get(k);
    if (id === undefined) { id = cur.length; nodes.set(k, id); cur.push([uv[c * 2], uv[c * 2 + 1]]); }
    return id;
  };
  const tn = new Int32Array(T.tc * 3).fill(-1);
  for (let t = 0; t < T.tc; t++) if (T.ok[t]) for (let j = 0; j < 3; j++) tn[t * 3 + j] = nodeOf(T.idx[t * 3 + j]);
  // Border points: an edge with one triangle, more than two, or two triangles that do not share both of its picture points.
  const border = new Uint8Array(cur.length);
  for (const e of T.edges.values()) {
    let edgeOk = e.faces.length === 2;
    const pairs = e.faces.map((f) => {
      const r = {};
      for (let j = 0; j < 3; j++) { const w = T.tri[f * 3 + j]; if (w === e.a || w === e.b) r[w] = tn[f * 3 + j]; }
      return r;
    });
    if (edgeOk && (pairs[0][e.a] !== pairs[1][e.a] || pairs[0][e.b] !== pairs[1][e.b])) edgeOk = false;
    if (!edgeOk) for (const f of e.faces) for (let j = 0; j < 3; j++) { const w = T.tri[f * 3 + j]; if (w === e.a || w === e.b) border[tn[f * 3 + j]] = 1; }
  }
  // Neighbours with the cotangent of the angle opposite each edge (half from each side), kept positive.
  const nb = Array.from({ length: cur.length }, () => []), inc = Array.from({ length: cur.length }, () => []);
  for (let t = 0; t < T.tc; t++) {
    if (!T.ok[t]) continue;
    const p = [0, 1, 2].map((j) => P(pos, T.tri[t * 3 + j]));
    for (let c = 0; c < 3; c++) {
      const e1 = sub(p[(c + 1) % 3], p[c]), e2 = sub(p[(c + 2) % 3], p[c]), cr = len(cross(e1, e2));
      const cot = cr > 1e-30 ? Math.max(1e-3, dot(e1, e2) / cr / 2) : 1e-3;
      const a = tn[t * 3 + ((c + 1) % 3)], b = tn[t * 3 + ((c + 2) % 3)];
      nb[a].push([b, cot]); nb[b].push([a, cot]);
      inc[tn[t * 3 + c]].push(t);
    }
  }
  const sign = new Int8Array(T.tc), orient = (t, p) => area2(p[tn[t * 3]], p[tn[t * 3 + 1]], p[tn[t * 3 + 2]]);
  for (let t = 0; t < T.tc; t++) if (T.ok[t]) { const a = orient(t, cur); sign[t] = a > 1e-20 ? 1 : a < -1e-20 ? -1 : 0; }
  const start = cur.map((p) => [p[0], p[1]]);
  const flatOut = (nodesUV) => { const r = Float32Array.from(uv); for (let c = 0; c < T.n; c++) { const id = nodes.get(`${T.w[c]}|${Math.round(uv[c * 2] * 1e5)}|${Math.round(uv[c * 2 + 1] * 1e5)}`); if (id !== undefined) { r[c * 2] = nodesUV[id][0]; r[c * 2 + 1] = nodesUV[id][1]; } } return r; };
  const before = uvStretch(pos, mesh.index ?? null, uv);
  let inner = 0;
  for (let i = 0; i < cur.length; i++) if (!border[i] && nb[i].length) inner++;
  for (let s = 0; s < sweeps; s++) {
    for (let i = 0; i < cur.length; i++) {
      if (border[i] || !nb[i].length) continue;
      let sw = 0, sx = 0, sy = 0;
      for (const [j, w] of nb[i]) { sw += w; sx += w * cur[j][0]; sy += w * cur[j][1]; }
      const old = cur[i], next = [old[0] + strength * (sx / sw - old[0]), old[1] + strength * (sy / sw - old[1])];
      cur[i] = next;
      let flips = false;
      for (const t of inc[i]) if (sign[t] !== 0) { const a = orient(t, cur); if (sign[t] > 0 ? a <= 1e-20 : a >= -1e-20) { flips = true; break; } }
      if (flips) cur[i] = old;
    }
  }
  const result = flatOut(cur), after = uvStretch(pos, mesh.index ?? null, result);
  if (!(after.mean < before.mean - 1e-6)) return { uv: Float32Array.from(uv), moved: 0, before, after: before, improved: false, inner };
  let moved = 0;
  for (let i = 0; i < cur.length; i++) if (Math.abs(cur[i][0] - start[i][0]) + Math.abs(cur[i][1] - start[i][1]) > 1e-7) moved++;
  return { uv: result, moved, before, after, improved: true, inner };
}

/**
 * What a sentence asks for about seams ("unwrap by seams", "mark seams at 40 degrees and unwrap", "relax the UVs",
 * "פרוס לפי תפרים", "תרפה את ה-UV"), or null when it is not about them. Hebrew and English.
 *
 * @param {string} words
 * @returns {{op: "unwrap" | "relax", angle: number, iterations: number} | null} `angle` is the seam angle (66 when none is given), `iterations` the relax sweeps (40 when none)
 */
export function unwrapFromWords(words) {
  const w = String(words).toLowerCase();
  const relax = /\brelax|minimi[sz]e stretch|even out (the )?uvs?|תרפה|רפה|שחרר את ה[\s-]?uv|הפחת מתיחה/.test(w);
  const unwrap = /seam|unwrap by|smart uv|unfold|תפר|תפרים|פרוס|פריסה לפי/.test(w);
  if (!relax && !unwrap) return null;
  const ang = /(\d+(?:\.\d+)?)\s*(?:°|deg|degree|מעל|מעלות)/.exec(w), it = /(\d+)\s*(?:iteration|sweep|times|פעמים|סבבים)/.exec(w);
  return {
    op: unwrap ? "unwrap" : "relax",
    angle: ang ? Math.min(180, Math.max(1, Number(ang[1]))) : 66,
    iterations: it ? Math.min(LIMITS.sweeps, Math.max(1, Number(it[1]))) : 40,
  };
}
