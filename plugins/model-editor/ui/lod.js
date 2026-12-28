// The 3D editor's level-of-detail maker (Blender's Decimate, Max's ProOptimizer, Unreal's / Simplygon's LOD generation) as
// pure logic (no three.js, no DOM): a triangle mesh is reduced to a share of its triangles by collapsing edges in the
// order that changes the shape least (quadric error metrics, Garland and Heckbert 1997). A game shows the full mesh up
// close and the lighter ones (LOD1, LOD2, ...) far away. Borders and texture seams are held in place by extra weight so
// open edges do not shrink and the texture does not tear; a collapse that would flip a face, fold the surface or make a
// non-manifold edge is refused. A mesh is { positions: Float32Array, index?: Uint32Array, uv?: Float32Array,
// normals?: Float32Array }; the result always has an index and keeps the corners' own uv and normal (a corner stays split
// where the uv or normal differed), so hard edges and seams look as before. The tests (packages/core/src/lod.test.ts) run this file.
import { corners, weld } from "./subdivide.js";

/** Limits: triangles taken in one call (a phone must not freeze) and the least a mesh can be reduced to. */
export const LIMITS = { tris: 300000, minTris: 4 };

/** The standard LOD chain: the share of triangles kept by LOD1, LOD2 and LOD3 (LOD0 is the original). */
export const LOD_RATIOS = [0.5, 0.25, 0.1];

/** What `decimate` throws as `error.code` when it refuses: "input" (not a usable mesh) or "big" (too many triangles). */
export class LodError extends Error {
  constructor(code, message) { super(message); this.name = "LodError"; this.code = code; }
}

/** A binary min-heap of [cost, ...] entries ordered by their first number. */
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(e) {
    const a = this.a;
    a.push(e);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

/** The error of putting a vertex at (x, y, z) with quadric `q` (ten numbers: the upper half of a symmetric 4x4). */
function qerr(q, o, x, y, z) {
  return q[o] * x * x + 2 * q[o + 1] * x * y + 2 * q[o + 2] * x * z + 2 * q[o + 3] * x
    + q[o + 4] * y * y + 2 * q[o + 5] * y * z + 2 * q[o + 6] * y
    + q[o + 7] * z * z + 2 * q[o + 8] * z + q[o + 9];
}

/** Adds the plane (a, b, c, d), weighted by w, to the quadric of vertex v. */
function addPlane(q, v, a, b, c, d, w) {
  const o = v * 10;
  q[o] += w * a * a; q[o + 1] += w * a * b; q[o + 2] += w * a * c; q[o + 3] += w * a * d;
  q[o + 4] += w * b * b; q[o + 5] += w * b * c; q[o + 6] += w * b * d;
  q[o + 7] += w * c * c; q[o + 8] += w * c * d; q[o + 9] += w * d * d;
}

/**
 * Reduces a mesh to a share of its triangles.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array, normals?: Float32Array}} mesh
 * @param {number} ratio share of the triangles to keep, 0 to 1 (1 returns the mesh as an indexed copy, tidied)
 * @param {{keepBorders?: boolean, maxError?: number}} [o] `keepBorders` (default true) holds open edges and texture seams in place;
 *   `maxError` (model units) stops the collapsing before the ratio when the next collapse would move the surface further than that
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, trisBefore: number, trisAfter: number, reached?: number, stopped?: "target" | "error" | "exhausted"}}
 *   `reached` (the share of triangles kept) and `stopped` (why) are there only when `maxError` was given
 * @throws {LodError} for a broken mesh, a ratio that is not a number from 0 to 1, or too many triangles
 */
export function decimate(mesh, ratio, o = {}) {
  const pos = mesh?.positions;
  if (!pos || pos.length % 3 || !pos.length) throw new LodError("input", "The mesh has no corners.");
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new LodError("input", "The mesh has a broken corner.");
  if (!(ratio >= 0 && ratio <= 1)) throw new LodError("input", "The ratio must be from 0 to 1.");
  const n = pos.length / 3, uv = mesh.uv ?? null, nm = mesh.normals ?? null;
  if ((uv && uv.length !== n * 2) || (nm && nm.length !== n * 3)) throw new LodError("input", "An attribute does not fit the corners.");
  const idx = corners(n, mesh.index);
  if (idx.length % 3) throw new LodError("input", "The triangles are not whole.");
  const tc = idx.length / 3;
  if (tc > LIMITS.tris) throw new LodError("big", "Too many triangles.");
  for (let i = 0; i < idx.length; i++) if (idx[i] >= n) throw new LodError("input", "A triangle points at a missing corner.");
  const keepBorders = o.keepBorders !== false;

  // Vertices are places (corners at the same place count as one, so a seam is not a hole); each triangle keeps its own corners.
  const w = weld(pos, n), vid = new Int32Array(n).fill(-1);
  let V = 0;
  for (let i = 0; i < n; i++) if (w[i] === i) vid[i] = V++;
  const vp = new Float64Array(V * 3);
  for (let i = 0; i < n; i++) if (vid[i] >= 0) for (let k = 0; k < 3; k++) vp[vid[i] * 3 + k] = pos[i * 3 + k];
  const tv = new Int32Array(tc * 3), alive = new Uint8Array(tc).fill(1), vt = Array.from({ length: V }, () => new Set());
  let live = 0;
  for (let t = 0; t < tc; t++) {
    for (let k = 0; k < 3; k++) tv[t * 3 + k] = vid[w[idx[t * 3 + k]]];
    const a = tv[t * 3], b = tv[t * 3 + 1], c = tv[t * 3 + 2];
    if (a === b || b === c || a === c) { alive[t] = 0; continue; }
    live++;
    vt[a].add(t); vt[b].add(t); vt[c].add(t);
  }
  // The picture coordinates of each triangle's own corners; they move along with a collapse (below) so the texture does not swim.
  const cuv = uv ? new Float64Array(tc * 6) : null;
  if (cuv) for (let i = 0; i < idx.length; i++) { cuv[i * 2] = uv[idx[i] * 2]; cuv[i * 2 + 1] = uv[idx[i] * 2 + 1]; }
  const trisBefore = live;
  const target = Math.max(LIMITS.minTris, Math.round(live * ratio));

  const normalOf = (t, sub) => { // the triangle's normal (length = twice its area), with an optional replaced vertex [v, x, y, z]
    const p = (k) => { const v = tv[t * 3 + k]; return sub && sub[0] === v ? [sub[1], sub[2], sub[3]] : [vp[v * 3], vp[v * 3 + 1], vp[v * 3 + 2]]; };
    const a = p(0), b = p(1), c = p(2);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  };

  // Quadrics: the sum of the squared distances to the planes of the triangles around a vertex (area-weighted).
  const Q = new Float64Array(V * 10);
  const edgeInfo = new Map(); // edge key -> { count, seam }
  const ek = (a, b) => (a < b ? a * V + b : b * V + a);
  for (let t = 0; t < tc; t++) {
    if (!alive[t]) continue;
    const nrm = normalOf(t), len = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (len > 0) {
      const a = nrm[0] / len, b = nrm[1] / len, c = nrm[2] / len, p = tv[t * 3];
      const d = -(a * vp[p * 3] + b * vp[p * 3 + 1] + c * vp[p * 3 + 2]);
      for (let k = 0; k < 3; k++) addPlane(Q, tv[t * 3 + k], a, b, c, d, len / 2);
    }
    for (let k = 0; k < 3; k++) {
      const a = tv[t * 3 + k], b = tv[t * 3 + (k + 1) % 3], key = ek(a, b);
      let e = edgeInfo.get(key);
      if (!e) { e = { count: 0, seam: false, ca: -1, cb: -1 }; edgeInfo.set(key, e); }
      e.count++;
      const lo = a < b ? k : (k + 1) % 3, hi = a < b ? (k + 1) % 3 : k; // corners at the smaller / larger vertex
      const cl = idx[t * 3 + lo], ch = idx[t * 3 + hi];
      if (e.ca < 0) { e.ca = cl; e.cb = ch; } else if (!e.seam) {
        const same = (x, y) => (!uv || (Math.abs(uv[x * 2] - uv[y * 2]) <= 1e-5 && Math.abs(uv[x * 2 + 1] - uv[y * 2 + 1]) <= 1e-5))
          && (!nm || nm[x * 3] * nm[y * 3] + nm[x * 3 + 1] * nm[y * 3 + 1] + nm[x * 3 + 2] * nm[y * 3 + 2] >= 0.98);
        if (!same(e.ca, cl) || !same(e.cb, ch)) e.seam = true;
      }
    }
  }
  if (keepBorders) {
    // A plane through each held edge and square to its triangle: moving a vertex off the edge costs a lot.
    for (let t = 0; t < tc; t++) {
      if (!alive[t]) continue;
      const nrm = normalOf(t), tl = Math.hypot(nrm[0], nrm[1], nrm[2]);
      if (!tl) continue;
      for (let k = 0; k < 3; k++) {
        const a = tv[t * 3 + k], b = tv[t * 3 + (k + 1) % 3], e = edgeInfo.get(ek(a, b));
        if (!(e.count === 1 || e.seam)) continue;
        const ex = vp[b * 3] - vp[a * 3], ey = vp[b * 3 + 1] - vp[a * 3 + 1], ez = vp[b * 3 + 2] - vp[a * 3 + 2], el = Math.hypot(ex, ey, ez);
        if (!el) continue;
        // direction square to the edge and to the face normal
        let px = ey * nrm[2] - ez * nrm[1], py = ez * nrm[0] - ex * nrm[2], pz = ex * nrm[1] - ey * nrm[0];
        const pl = Math.hypot(px, py, pz);
        if (!pl) continue;
        px /= pl; py /= pl; pz /= pl;
        const d = -(px * vp[a * 3] + py * vp[a * 3 + 1] + pz * vp[a * 3 + 2]), wgt = el * el * 1000;
        addPlane(Q, a, px, py, pz, d, wgt); addPlane(Q, b, px, py, pz, d, wgt);
      }
    }
  }

  const stamp = new Int32Array(V), dead = new Uint8Array(V);
  const heap = new Heap();
  /** The cheapest place for the edge's new vertex and what it costs: an end or the middle. */
  const best = (a, b) => {
    const q = new Float64Array(10);
    for (let i = 0; i < 10; i++) q[i] = Q[a * 10 + i] + Q[b * 10 + i];
    const cand = [[vp[a * 3], vp[a * 3 + 1], vp[a * 3 + 2], 0], [vp[b * 3], vp[b * 3 + 1], vp[b * 3 + 2], 1],
      [(vp[a * 3] + vp[b * 3]) / 2, (vp[a * 3 + 1] + vp[b * 3 + 1]) / 2, (vp[a * 3 + 2] + vp[b * 3 + 2]) / 2, 0.5]]; // the last number: how far from a towards b
    let at = 0, cost = Infinity;
    cand.forEach((c, i) => { const e = qerr(q, 0, c[0], c[1], c[2]); if (e < cost) { cost = e; at = i; } });
    return { cost: Math.max(0, cost), p: cand[at] };
  };
  const pushEdge = (a, b) => { const r = best(a, b); heap.push([r.cost, a, b, stamp[a], stamp[b], r.p]); };
  for (const key of edgeInfo.keys()) pushEdge(Math.floor(key / V), key % V);

  /** Whether collapsing b into a at point p keeps the surface a surface: no face flips, none shrinks to nothing, no edge gets a third face. */
  const ok = (a, b, p) => {
    const shared = [];
    for (const t of vt[b]) if (vt[a].has(t)) shared.push(t);
    const na = new Set(), nb = new Set();
    for (const t of vt[a]) for (let k = 0; k < 3; k++) { const v = tv[t * 3 + k]; if (v !== a && v !== b) na.add(v); }
    for (const t of vt[b]) for (let k = 0; k < 3; k++) { const v = tv[t * 3 + k]; if (v !== a && v !== b) nb.add(v); }
    let common = 0;
    for (const v of na) if (nb.has(v)) common++;
    if (common !== shared.length) return false; // the link condition: only the corners opposite the shared faces may be shared
    for (const [v, other] of [[a, b], [b, a]]) for (const t of vt[v]) {
      if (vt[other].has(t)) continue;
      const before = normalOf(t), after = normalOf(t, [v, p[0], p[1], p[2]]);
      const lb = Math.hypot(before[0], before[1], before[2]), la = Math.hypot(after[0], after[1], after[2]);
      if (la < lb * 1e-3 || la === 0) return false;
      if ((before[0] * after[0] + before[1] * after[1] + before[2] * after[2]) / (lb * la || 1) < 0.2) return false;
    }
    return true;
  };

  /** The slot (0..2) of vertex v in triangle t. */
  const slot = (t, v) => (tv[t * 3] === v ? 0 : tv[t * 3 + 1] === v ? 1 : 2);
  /**
   * Before b is collapsed into a at the point s of the way from a to b: shifts the uv of the corners at a and b the way the
   * triangles that hold both (the edge's own) say the uv changes along the edge, so a smooth uv stays smooth. A corner whose
   * uv none of them has (the other side of a seam) is left as it is.
   */
  const moveUv = (a, b, s) => {
    const along = [];
    for (const t of vt[b]) if (vt[a].has(t)) {
      const ia = (t * 3 + slot(t, a)) * 2, ib = (t * 3 + slot(t, b)) * 2;
      along.push([cuv[ia], cuv[ia + 1], cuv[ib] - cuv[ia], cuv[ib + 1] - cuv[ia + 1], cuv[ib], cuv[ib + 1]]);
    }
    const shift = (t, v, from, k) => {
      const i = (t * 3 + slot(t, v)) * 2;
      const e = along.find((d) => Math.abs(d[from] - cuv[i]) < 1e-4 && Math.abs(d[from + 1] - cuv[i + 1]) < 1e-4);
      if (e) { cuv[i] += k * e[2]; cuv[i + 1] += k * e[3]; }
    };
    if (s === 0) { for (const t of vt[b]) if (!vt[a].has(t)) shift(t, b, 4, -1); return; } // a stays; b's corners go back to a's uv
    for (const t of vt[a]) if (!vt[b].has(t)) shift(t, a, 0, s);
    for (const t of vt[b]) if (!vt[a].has(t)) shift(t, b, 4, s - 1);
  };

  const maxErr = Number.isFinite(o.maxError) && o.maxError >= 0 ? o.maxError * o.maxError : null; // the quadric error is a squared distance
  let stopped = "target";
  while (live > target) {
    if (!heap.size) { stopped = "exhausted"; break; }
    const [cost, a, b, sa, sb, p] = heap.pop();
    if (dead[a] || dead[b] || stamp[a] !== sa || stamp[b] !== sb) continue;
    if (maxErr !== null && cost > maxErr) { stopped = "error"; break; }
    if (!ok(a, b, p)) continue;
    if (cuv) moveUv(a, b, p[3]);
    for (const t of [...vt[b]]) {
      if (vt[a].has(t)) { alive[t] = 0; live--; vt[a].delete(t); for (let k = 0; k < 3; k++) vt[tv[t * 3 + k]].delete(t); continue; }
      for (let k = 0; k < 3; k++) if (tv[t * 3 + k] === b) tv[t * 3 + k] = a;
      vt[a].add(t);
    }
    vt[b].clear();
    dead[b] = 1;
    vp[a * 3] = p[0]; vp[a * 3 + 1] = p[1]; vp[a * 3 + 2] = p[2];
    for (let i = 0; i < 10; i++) Q[a * 10 + i] += Q[b * 10 + i];
    stamp[a]++;
    const around = new Set();
    for (const t of vt[a]) for (let k = 0; k < 3; k++) { const v = tv[t * 3 + k]; if (v !== a) around.add(v); }
    for (const v of around) pushEdge(a, v);
  }

  // The result: one corner for each (place, uv, normal) a surviving triangle uses.
  const keyOf = new Map(), outPos = [], outUv = [], outNm = [], outIdx = [];
  for (let t = 0; t < tc; t++) {
    if (!alive[t]) continue;
    for (let k = 0; k < 3; k++) {
      const c = idx[t * 3 + k], v = tv[t * 3 + k];
      const key = `${v}|${uv ? `${Math.round(cuv[(t * 3 + k) * 2] * 1e5)},${Math.round(cuv[(t * 3 + k) * 2 + 1] * 1e5)}` : ""}|${nm ? `${Math.round(nm[c * 3] * 500)},${Math.round(nm[c * 3 + 1] * 500)},${Math.round(nm[c * 3 + 2] * 500)}` : ""}`;
      let at = keyOf.get(key);
      if (at === undefined) {
        at = outPos.length / 3;
        keyOf.set(key, at);
        outPos.push(vp[v * 3], vp[v * 3 + 1], vp[v * 3 + 2]);
        if (uv) outUv.push(cuv[(t * 3 + k) * 2], cuv[(t * 3 + k) * 2 + 1]);
        if (nm) outNm.push(nm[c * 3], nm[c * 3 + 1], nm[c * 3 + 2]);
      }
      outIdx.push(at);
    }
  }
  return { positions: Float32Array.from(outPos), index: Uint32Array.from(outIdx), ...(uv ? { uv: Float32Array.from(outUv) } : {}), ...(nm ? { normals: Float32Array.from(outNm) } : {}), trisBefore, trisAfter: outIdx.length / 3, ...(maxErr !== null ? { reached: trisBefore ? outIdx.length / 3 / trisBefore : 1, stopped } : {}) };
}

/**
 * The LOD chain of a mesh: the original as LOD0 and one reduced copy for each ratio.
 *
 * @param {object} mesh the mesh (see `decimate`)
 * @param {number[]} [ratios] shares of the triangles to keep, each between 0 and 1 and smaller than the one before
 *   (default LOD_RATIOS); a ratio that gives the same triangle count as the one before is left out
 * @param {{maxError?: number}} [o] `maxError`: passed to `decimate` for every level
 * @returns {Array<{level: number, ratio: number, mesh: object}>} level 1, 2, ... (LOD0 is the caller's own mesh)
 */
export function lodChain(mesh, ratios = LOD_RATIOS, o = {}) {
  const out = [];
  let prev = Infinity;
  for (const r of [...ratios].filter((x) => x > 0 && x < 1).sort((a, b) => b - a)) {
    const m = decimate(mesh, r, o.maxError === undefined ? {} : { maxError: o.maxError });
    if (m.trisAfter >= Math.min(prev, m.trisBefore)) continue;
    prev = m.trisAfter;
    out.push({ level: out.length + 1, ratio: r, mesh: m });
  }
  return out;
}

/** The name of a LOD part, in the form Unity (`_LOD1`) and Unreal (`_LOD1`) read when they import a model. */
export const lodName = (base, level) => `${String(base).replace(/_LOD\d+$/i, "")}_LOD${level}`;

/**
 * The reduction a sentence asks for ("reduce to 25%", "make a low poly version", "פשט ל-30 אחוז", "LOD ב-50%"), or null
 * when it is not about reducing. A share without a number means half. Hebrew and English.
 * @param {string} words
 * A limit on the error ("but keep the error under 1 cm", "שגיאה מתחת ל-2 מ״מ") comes back as `maxError` in model units (meters).
 * @param {string} words
 * @returns {{ratio: number, maxError?: number} | null}
 */
export function lodFromWords(words) {
  const all = String(words).toLowerCase();
  if (!/decimat|reduce|simplif|low[- ]?poly|lod\b|fewer (triangles|polygons|faces)|פשט|הפחת|הקטן.*(משולשים|פוליגונים)|פחות (משולשים|פוליגונים)|לואו פולי|רמת פירוט/.test(all)) return null;
  const err = /(?:error|deviation|tolerance|שגיאה|סטייה|טעות)[^\d]{0,30}?(\d+(?:\.\d+)?)\s*(millimet\w*|centimet\w*|meters?|metres?|mm|cm|m(?![a-z])|מילימטר|סנטימטר|מטר|מ["״]מ|ס["״]מ|מ(?![א-ת]))/.exec(all);
  const w = err ? all.replace(err[0], " ") : all; // so the number of the limit is not read as the share
  if (err) {
    const u = err[2], unit = /^(mil|mm|מילי|מ["״]מ)/.test(u) ? 0.001 : /^(cent|cm|סנטי|ס["״]מ)/.test(u) ? 0.01 : 1;
    const maxError = Number(err[1]) * unit;
    const base = lodFromWords(w);
    return base && maxError > 0 ? { ...base, maxError } : base;
  }
  const pct = /(\d{1,3}(?:\.\d+)?)\s*(%|percent|אחוז)/.exec(w) ?? /(?:to|ל|ב)-?\s*(\d{1,3}(?:\.\d+)?)\b/.exec(w);
  if (pct) { const v = Number(pct[1]) / 100; if (v > 0 && v < 1) return { ratio: v }; }
  const frac = /(?:to|ל)\s*0?\.(\d+)/.exec(w);
  if (frac) { const v = Number(`0.${frac[1]}`); if (v > 0 && v < 1) return { ratio: v }; }
  if (/quarter|רבע/.test(w)) return { ratio: 0.25 };
  if (/tenth|עשירית/.test(w)) return { ratio: 0.1 };
  return { ratio: 0.5 };
}
