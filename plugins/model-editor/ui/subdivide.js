// The 3D editor's smooth subdivision (Blender's Subdivision Surface, 3ds Max's TurboSmooth) as pure logic (no three.js,
// no DOM): Loop subdivision of a triangle mesh. Every triangle becomes four and the surface is rounded; edges that
// have one neighbour only (an open border) and edges shared by more than two triangles stay straight, and a sharp
// corner of a border stays, so a border does not shrink inwards. Corners that sit at the same place (a texture or normal seam) are welded for the rounding
// only, so a seam never tears open; the picture coordinates (uv) are halved linearly and stay on their own corners.
// The tests (packages/core/src/subdivide.test.ts) run this same file.

/** Limits that keep a phone from freezing: levels at once and triangles in the result. */
export const LIMITS = { levels: [1, 3], tris: 200000 };

/** What `subdivide` throws as `error.code` when it refuses. */
export class SubdivideError extends Error {
  constructor(code, message) { super(message); this.name = "SubdivideError"; this.code = code; }
}

/** How many triangles a mesh of `tris` has after `levels` levels (each level makes four from one). */
export const trisAfter = (tris, levels) => tris * 4 ** levels;

/** The corner numbers of the triangles as one list, whether or not the mesh has an index. */
export function corners(count, index) {
  if (index) return Uint32Array.from(index);
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) out[i] = i;
  return out;
}

/**
 * Welds corners that sit at the same place: the id of each corner's place (the first corner there). Places are
 * compared at one part in a million of the mesh's size, so two exporters' tiny differences still weld.
 */
export function weld(pos, n) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n * 3; i++) { if (pos[i] < lo) lo = pos[i]; if (pos[i] > hi) hi = pos[i]; }
  const q = 1e6 / (hi - lo || 1);
  const seen = new Map(), id = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * q)},${Math.round(pos[i * 3 + 1] * q)},${Math.round(pos[i * 3 + 2] * q)}`;
    const first = seen.get(k);
    if (first === undefined) { seen.set(k, i); id[i] = i; } else id[i] = first;
  }
  return id;
}

/**
 * The creased edges of a mesh as corner pairs ([a, b], or [a, b, weight] when the weight is between 0 and 1; `weights` runs parallel to `keys`, missing = 1), from their names "a|b" (two welded corners, as `weld` numbers them; the
 * names bevel.js gives a tapped edge). Names that do not fit the mesh are ignored.
 */
export function creasePairs(keys, count, weights) {
  const out = [];
  (keys ?? []).forEach((k, at) => {
    const m = typeof k === "string" ? /^(\d+)\|(\d+)$/.exec(k) : null;
    if (!m || Number(m[1]) >= count || Number(m[2]) >= count) return;
    const wt = weights?.[at], pick = typeof wt === "number" && Number.isFinite(wt) ? Math.min(1, Math.max(0, wt)) : 1; // a bare edge list (old files) is weight 1
    if (pick >= 1) out.push([Number(m[1]), Number(m[2])]);
    else if (pick > 0) out.push([Number(m[1]), Number(m[2]), pick]);
  });
  return out;
}

/** One level of Loop subdivision of `mesh` = { positions, index?, uv?, creases?: corner pairs }; returns the same shape (always indexed). */
function once(mesh) {
  const pos = mesh.positions, uv = mesh.uv ?? null, n = pos.length / 3;
  const idx = corners(n, mesh.index), tc = idx.length / 3;
  const w = weld(pos, n);
  const ek = (a, b) => (a < b ? a * n + b : b * n + a); // an edge by its two welded places (numbers stay exact below 2^53)
  // Edges and the places the opposite corners are: [count, opposite1, opposite2] by welded edge.
  const edges = new Map();
  const nbrs = Array.from({ length: n }, () => null); // by welded place: the places it shares an edge with
  const add = (a, b, o) => {
    const k = ek(a, b), e = edges.get(k);
    if (e) { e[0]++; if (e[0] === 2) e[2] = o; } else edges.set(k, [1, o, -1]);
    (nbrs[a] ??= new Set()).add(b);
    (nbrs[b] ??= new Set()).add(a);
  };
  for (let t = 0; t < tc; t++) {
    const a = w[idx[t * 3]], b = w[idx[t * 3 + 1]], c = w[idx[t * 3 + 2]];
    add(a, b, c); add(b, c, a); add(c, a, b);
  }
  // Creased edges (Blender's Edge Crease at full): they stay sharp, rounded only along themselves.
  // An edge may carry a weight 0..1 (third number): 1 is sharp, less blends the sharp and the smooth rule; it is reduced each level.
  const creased = new Set(), weight = new Map(); // creased: the full ones; weight: every creased edge's weight
  for (const [i, j, wt] of mesh.creases ?? []) {
    const k = ek(w[i], w[j]), c = wt === undefined ? 1 : Math.min(1, wt);
    if (w[i] === w[j] || !edges.has(k) || !(c > 0)) continue;
    weight.set(k, Math.max(c, weight.get(k) ?? 0));
    if (weight.get(k) >= 1) creased.add(k);
  }
  // Even corners: each place's new position (by the places around it); every corner at that place gets it.
  const moved = new Float32Array(n * 3);
  const at = (p, i) => pos[p * 3 + i];
  /** Whether the border passes through `p` nearly straight: the directions to `a` and `b` are nearly opposite (angle over about 154 degrees). */
  const straight = (p, a, b) => {
    let d = 0, la = 0, lb = 0;
    for (let i = 0; i < 3; i++) { const x = at(a, i) - at(p, i), y = at(b, i) - at(p, i); d += x * y; la += x * x; lb += y * y; }
    return la > 0 && lb > 0 && d / Math.sqrt(la * lb) < -0.9;
  };
  for (let p = 0; p < n; p++) {
    if (w[p] !== p) continue;
    const ring = nbrs[p];
    for (let i = 0; i < 3; i++) moved[p * 3 + i] = at(p, i);
    if (!ring) continue;
    const open = [], bad = [];
    for (const q of ring) { const e = edges.get(ek(p, q)); if (e[0] === 1) open.push(q); else if (e[0] > 2) bad.push(q); }
    if (bad.length) continue; // shared by more than two triangles: not a surface here, stays
    let sharpAt = null, share = 1; // the sharp rule's position (when creases meet here) and how much of it counts
    if (weight.size && !open.length) {
      const sharp = [...ring].filter((q) => weight.has(ek(p, q)));
      // Two creases run through the point: it slides along them. Three or more make a corner that stays. One ends here: smooth.
      if (sharp.length >= 2) {
        share = sharp.reduce((s, q) => s + weight.get(ek(p, q)), 0) / sharp.length;
        sharpAt = sharp.length > 2 ? [at(p, 0), at(p, 1), at(p, 2)] : [0, 1, 2].map((i) => 0.75 * at(p, i) + 0.125 * (at(sharp[0], i) + at(sharp[1], i)));
        if (share >= 1) { for (let i = 0; i < 3; i++) moved[p * 3 + i] = sharpAt[i]; continue; }
      }
    }
    if (open.length) {
      // Along a smooth border the point slides on it; at a sharp corner of the border (the two ends not nearly opposite) it stays.
      if (open.length === 2 && straight(p, open[0], open[1])) for (let i = 0; i < 3; i++) moved[p * 3 + i] = 0.75 * at(p, i) + 0.125 * (at(open[0], i) + at(open[1], i));
      continue;
    }
    const k = ring.size, beta = k === 3 ? 3 / 16 : 3 / (8 * k);
    for (let i = 0; i < 3; i++) {
      let s = 0; for (const q of ring) s += at(q, i);
      const smooth = (1 - k * beta) * at(p, i) + beta * s;
      moved[p * 3 + i] = sharpAt ? (1 - share) * smooth + share * sharpAt[i] : smooth;
    }
  }
  const outPos = [], outUv = [];
  for (let i = 0; i < n; i++) {
    const p = w[i];
    outPos.push(moved[p * 3], moved[p * 3 + 1], moved[p * 3 + 2]);
    if (uv) outUv.push(uv[i * 2], uv[i * 2 + 1]);
  }
  // Odd corners: one on each edge of each triangle, shared by the triangles that use the same two corners.
  const mid = new Map(), out = [], next = [];
  const odd = (i, j) => {
    const key = i < j ? i * n + j : j * n + i, hit = mid.get(key);
    if (hit !== undefined) return hit;
    const a = w[i], b = w[j], e = edges.get(ek(a, b)), id = outPos.length / 3;
    const ring = e[0] === 2 && !creased.has(ek(a, b)) ? [a, b, e[1], e[2]] : null; // an inside edge is rounded by the two corners across it
    const part = weight.get(ek(a, b)), share = part !== undefined && part < 1 && e[0] === 2 ? part : 0; // a partial crease: blend of the smooth and the sharp edge point
    for (let c = 0; c < 3; c++) {
      const half = 0.5 * (at(a, c) + at(b, c)), round = 0.375 * (at(a, c) + at(b, c)) + 0.125 * (at(e[1], c) + at(e[2], c));
      outPos.push(ring ? round : share ? (1 - share) * round + share * half : half);
    }
    if (uv) outUv.push(0.5 * (uv[i * 2] + uv[j * 2]), 0.5 * (uv[i * 2 + 1] + uv[j * 2 + 1]));
    mid.set(key, id);
    if (creased.has(ek(a, b))) next.push([i, id], [id, j]); // the two halves stay creased
    else if (part !== undefined && 2 * part - 1 > 0) next.push([i, id, 2 * part - 1], [id, j, 2 * part - 1]); // a partial crease loses strength each level
    return id;
  };
  for (let t = 0; t < tc; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const ab = odd(a, b), bc = odd(b, c), ca = odd(c, a);
    out.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
  }
  return { positions: Float32Array.from(outPos), index: Uint32Array.from(out), ...(uv ? { uv: Float32Array.from(outUv) } : {}), ...(next.length ? { creases: next } : {}) };
}

/**
 * Rounds a triangle mesh by Loop subdivision.
 *
 * @param mesh - { positions: x,y,z list, index?: triangle corners, uv?: u,v list (two per corner), creases?: corner pairs of edges to keep sharp }.
 * @param levels - How many times (1 to 3; each makes four triangles from one).
 * @returns { positions, index, uv? }, all typed arrays, and `creases` (the creased edges' halves) when any were given; the result is always indexed.
 * @throws SubdivideError with code "input" (not a triangle mesh) or "big" (more than LIMITS.tris triangles after).
 */
export function subdivide(mesh, levels = 1) {
  const pos = mesh?.positions;
  if (!pos || pos.length < 9 || pos.length % 3 !== 0 || !pos.every?.call(pos, Number.isFinite)) throw new SubdivideError("input", "Not a triangle mesh");
  const idx = mesh.index;
  const count = idx ? idx.length : pos.length / 3;
  if (count % 3 !== 0 || count < 3) throw new SubdivideError("input", "Not a triangle mesh");
  if (idx) for (let i = 0; i < idx.length; i++) if (!(idx[i] < pos.length / 3)) throw new SubdivideError("input", "A triangle names a corner that is not there");
  if (mesh.uv && mesh.uv.length !== (pos.length / 3) * 2) throw new SubdivideError("input", "The picture coordinates do not fit the corners");
  const lv = Math.min(LIMITS.levels[1], Math.max(LIMITS.levels[0], Math.round(Number(levels)) || 1));
  if (trisAfter(count / 3, lv) > LIMITS.tris) throw new SubdivideError("big", "Too many triangles");
  let m = { positions: Float32Array.from(pos), index: idx ?? null, ...(mesh.uv ? { uv: Float32Array.from(mesh.uv) } : {}), creases: mesh.creases };
  for (let i = 0; i < lv; i++) m = once(m);
  return m;
}

/** The most levels that keep a mesh of `tris` triangles within the limit (0 when even one level is too many). */
export function maxLevels(tris) {
  let l = 0;
  while (l < LIMITS.levels[1] && trisAfter(tris, l + 1) <= LIMITS.tris) l++;
  return l;
}
