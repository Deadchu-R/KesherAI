// Triangles to quads for the 3D editor as pure logic (no three.js, no DOM), like Blender's "Tris to Quads".
// Neighbouring triangles are paired when their shared edge is not a seam, the pair is flat enough and convex.
// editor.js may call it later; the tests (packages/core/src/model-quads.test.ts) run this file.

export const DEFAULTS = { maxAngle: 40 };

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const at = (p, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
const posKey = (p, i) => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
const same = (arr, size, i, j) => { for (let k = 0; k < size; k++) if (Math.abs(arr[i * size + k] - arr[j * size + k]) > 1e-6) return false; return true; };

/** The face normal of corners a, b, c (not unit length; zero for a degenerate triangle). */
const faceNormal = (p, a, b, c) => cross(sub(at(p, b), at(p, a)), sub(at(p, c), at(p, a)));

/**
 * True when vertices i and j (different indices, same place) differ in uv or normal, so the edge through them is a seam.
 * @param {{uvs?: ArrayLike<number>, normals?: ArrayLike<number>}} o
 */
const split = (o, i, j) => i !== j && ((o.uvs && !same(o.uvs, 2, i, j)) || (o.normals && !same(o.normals, 3, i, j)));

/**
 * Judge one pair: triangle `a` (u, v, w) and triangle `b` (v, u, d) sharing the edge u-v.
 * @returns {{quad: number[], score: number} | null} the quad (w, u, d, v) with a shape score (1 = perfect rectangle), or null.
 */
function judge(p, a, b, u, v, w, d, maxAngle) {
  const na = faceNormal(p, u, v, w);
  const nb = faceNormal(p, v, u, d);
  const la = len(na), lb = len(nb);
  if (!la || !lb) return null;
  const cosFlat = dot(na, nb) / (la * lb);
  if (cosFlat < Math.cos((maxAngle * Math.PI) / 180) - 1e-9) return null;
  const quad = [w, u, d, v];
  const n = [na[0] + nb[0], na[1] + nb[1], na[2] + nb[2]];
  let worst = 0;
  for (let k = 0; k < 4; k++) {
    const prev = at(p, quad[(k + 3) % 4]), cur = at(p, quad[k]), next = at(p, quad[(k + 1) % 4]);
    const e1 = sub(cur, prev), e2 = sub(next, cur);
    if (dot(cross(e1, e2), n) <= 0) return null;
    const lens = len(e1) * len(e2);
    if (!lens) return null;
    const angle = Math.acos(Math.max(-1, Math.min(1, -dot(e1, e2) / lens)));
    worst = Math.max(worst, Math.abs(angle - Math.PI / 2));
  }
  return { quad, score: 1 - worst / (Math.PI / 2) - (1 - cosFlat) * 0.5 };
}

/**
 * Pair triangles into quads, best shape first (greedy). Triangles are neighbours when they share an edge by position;
 * the edge is a seam (not merged) when the uv or the normal differs between the two sides.
 * @param {ArrayLike<number>} positions flat x, y, z per vertex
 * @param {ArrayLike<number>} index three vertex indices per triangle
 * @param {{maxAngle?: number, uvs?: ArrayLike<number>, normals?: ArrayLike<number>}} [o] maxAngle in degrees (default 40); uvs (2 per vertex) and normals (3 per vertex) mark seams
 * @returns {{quads: number[][], tris: number[][]}} quads as 4 vertex indices (same winding as the triangles), and the triangles left over
 */
export function trisToQuads(positions, index, o = {}) {
  const maxAngle = Number.isFinite(o.maxAngle) ? o.maxAngle : DEFAULTS.maxAngle;
  const triCount = Math.floor(index.length / 3);
  const tri = (t) => [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]];
  const edges = new Map(); // "posA|posB" (sorted) -> [{t, from, to}]
  for (let t = 0; t < triCount; t++) {
    const c = tri(t);
    for (let k = 0; k < 3; k++) {
      const from = c[k], to = c[(k + 1) % 3], pa = posKey(positions, from), pb = posKey(positions, to);
      const key = pa < pb ? `${pa}|${pb}` : `${pb}|${pa}`;
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push({ t, from, to, third: c[(k + 2) % 3] });
    }
  }
  const pairs = [];
  for (const list of edges.values()) {
    if (list.length !== 2) continue; // border or non-manifold edge
    const [x, y] = list;
    if (x.t === y.t) continue;
    // x runs u -> v, so y must run v -> u (same winding); otherwise the pair is flipped and stays apart.
    if (posKey(positions, x.from) !== posKey(positions, y.to) || posKey(positions, x.to) !== posKey(positions, y.from)) continue;
    if (split(o, x.from, y.to) || split(o, x.to, y.from)) continue;
    const j = judge(positions, x.t, y.t, x.from, x.to, x.third, y.third, maxAngle);
    if (j) pairs.push({ a: x.t, b: y.t, ...j });
  }
  pairs.sort((p, q) => q.score - p.score || p.a - q.a || p.b - q.b);
  const used = new Set();
  const quads = [];
  for (const p of pairs) {
    if (used.has(p.a) || used.has(p.b)) continue;
    used.add(p.a); used.add(p.b);
    quads.push(p.quad);
  }
  const tris = [];
  for (let t = 0; t < triCount; t++) if (!used.has(t)) tris.push(tri(t));
  return { quads, tris };
}

/**
 * The way back: split each quad into two triangles along its shorter diagonal (or 0-2 when no positions are given).
 * @param {number[][]} quads 4 vertex indices each
 * @param {ArrayLike<number>} [positions] flat x, y, z per vertex, to pick the diagonal
 * @returns {number[][]} triangles with the quad's winding
 */
export function quadsToTris(quads, positions) {
  const out = [];
  for (const [a, b, c, d] of quads) {
    const flip = positions && len(sub(at(positions, b), at(positions, d))) < len(sub(at(positions, a), at(positions, c)));
    out.push(flip ? [a, b, d] : [a, b, c], flip ? [b, c, d] : [a, c, d]);
  }
  return out;
}
