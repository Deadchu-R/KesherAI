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
 * The creased edges of a mesh as corner pairs, from their names "a|b" (two welded corners, as `weld` numbers them; the
 * names bevel.js gives a tapped edge). Names that do not fit the mesh are ignored.
 */
export function creasePairs(keys, count) {
  const out = [];
  for (const k of keys ?? []) {
    const m = /^(\d+)\|(\d+)$/.exec(k);
    if (m && Number(m[1]) < count && Number(m[2]) < count) out.push([Number(m[1]), Number(m[2])]);
  }
  return out;
}

/** A crease weight as 0..1: a missing or non-numeric one is 1 (fully sharp, as creases were before weights), the rest is clamped. */
function creaseWeight(x) {
  const v = Number(x);
  return x === undefined || x === null || Number.isNaN(v) ? 1 : Math.min(1, Math.max(0, v));
}

/** The weight of each half of a creased edge on the next level: a full crease stays full, a partial one is halved (it fades out level by level). */
function halveWeight(wt) {
  return wt >= 1 ? 1 : wt / 2;
}

/** One level of Loop subdivision of `mesh` = { positions, index?, uv?, creases?: corner pairs, weights?: 0..1 per crease (missing = 1) }; returns the same shape (always indexed). */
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
  // Creased edges (Blender's Edge Crease): edge -> weight 0..1 (1 = fully sharp, rounded only along itself; 0 = not creased, so left out).
  const creased = new Map();
  (mesh.creases ?? []).forEach(([i, j], c) => {
    const wt = creaseWeight(mesh.weights?.[c]);
    if (wt > 0 && w[i] !== w[j] && edges.has(ek(w[i], w[j]))) creased.set(ek(w[i], w[j]), wt);
  });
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
    // The smooth position; a crease blends from it towards the sharp one by the mean weight of the creases at the point.
    const smoothAt = (i) => { const k = ring.size, beta = k === 3 ? 3 / 16 : 3 / (8 * k); let s = 0; for (const q of ring) s += at(q, i); return (1 - k * beta) * at(p, i) + beta * s; };
    if (creased.size && !open.length) {
      const sharp = [...ring].filter((q) => creased.has(ek(p, q)));
      // Two creases run through the point: it slides along them. Three or more make a corner that stays. One ends here: smooth.
      if (sharp.length >= 2) {
        const t = sharp.reduce((a, q) => a + creased.get(ek(p, q)), 0) / sharp.length;
        for (let i = 0; i < 3; i++) {
          const hard = sharp.length > 2 ? at(p, i) : 0.75 * at(p, i) + 0.125 * (at(sharp[0], i) + at(sharp[1], i));
          moved[p * 3 + i] = t >= 1 ? hard : (1 - t) * smoothAt(i) + t * hard;
        }
        continue;
      }
    }
    if (open.length) {
      // Along a smooth border the point slides on it; at a sharp corner of the border (the two ends not nearly opposite) it stays.
      if (open.length === 2 && straight(p, open[0], open[1])) for (let i = 0; i < 3; i++) moved[p * 3 + i] = 0.75 * at(p, i) + 0.125 * (at(open[0], i) + at(open[1], i));
      continue;
    }
    for (let i = 0; i < 3; i++) moved[p * 3 + i] = smoothAt(i);
  }
  const outPos = [], outUv = [];
  for (let i = 0; i < n; i++) {
    const p = w[i];
    outPos.push(moved[p * 3], moved[p * 3 + 1], moved[p * 3 + 2]);
    if (uv) outUv.push(uv[i * 2], uv[i * 2 + 1]);
  }
  // Odd corners: one on each edge of each triangle, shared by the triangles that use the same two corners.
  const mid = new Map(), out = [], next = [], nextW = [];
  const odd = (i, j) => {
    const key = i < j ? i * n + j : j * n + i, hit = mid.get(key);
    if (hit !== undefined) return hit;
    const a = w[i], b = w[j], e = edges.get(ek(a, b)), id = outPos.length / 3;
    const wt = creased.get(ek(a, b)) ?? 0;
    const ring = e[0] === 2 && wt < 1 ? [a, b, e[1], e[2]] : null; // an inside edge is rounded by the two corners across it
    for (let c = 0; c < 3; c++) {
      const half = 0.5 * (at(a, c) + at(b, c));
      const smooth = ring ? 0.375 * (at(a, c) + at(b, c)) + 0.125 * (at(ring[2], c) + at(ring[3], c)) : half;
      outPos.push(wt > 0 && ring ? (1 - wt) * smooth + wt * half : smooth); // a partly creased edge lies between the smooth and the sharp position
    }
    if (uv) outUv.push(0.5 * (uv[i * 2] + uv[j * 2]), 0.5 * (uv[i * 2 + 1] + uv[j * 2 + 1]));
    mid.set(key, id);
    if (wt > 0) { next.push([i, id], [id, j]); nextW.push(halveWeight(wt), halveWeight(wt)); } // the two halves stay creased
    return id;
  };
  for (let t = 0; t < tc; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const ab = odd(a, b), bc = odd(b, c), ca = odd(c, a);
    out.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
  }
  return { positions: Float32Array.from(outPos), index: Uint32Array.from(out), ...(uv ? { uv: Float32Array.from(outUv) } : {}), ...(next.length ? { creases: next } : {}), ...(nextW.some((x) => x < 1) ? { weights: nextW } : {}) };
}

/**
 * Rounds a triangle mesh by Loop subdivision.
 *
 * @param mesh - { positions: x,y,z list, index?: triangle corners, uv?: u,v list (two per corner), creases?: corner pairs of edges to keep sharp, weights?: optional 0..1 per crease pair (1 = sharp, 0 = smooth, between = blend; missing = 1) }.
 * @param levels - How many times (1 to 3; each makes four triangles from one).
 * @returns { positions, index, uv? }, all typed arrays, and `creases` (the creased edges' halves) when any were given (and `weights` once any is partial); the result is always indexed.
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
  let m = { positions: Float32Array.from(pos), index: idx ?? null, ...(mesh.uv ? { uv: Float32Array.from(mesh.uv) } : {}), creases: mesh.creases, weights: mesh.weights };
  for (let i = 0; i < lv; i++) m = once(m);
  return m;
}

/** The most levels that keep a mesh of `tris` triangles within the limit (0 when even one level is too many). */
export function maxLevels(tris) {
  let l = 0;
  while (l < LIMITS.levels[1] && trisAfter(tris, l + 1) <= LIMITS.tris) l++;
  return l;
}
