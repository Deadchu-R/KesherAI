// The 3D editor's Tris to Quads (Blender's Tris to Quads) as pure logic (no three.js, no DOM): neighbouring triangles that
// share an edge are paired into one quad when the two are close to flat and the quad is convex and not too skewed. The
// best pairs go first (greedy), each triangle is used once, and a pair is never made across a seam: where the uv or the
// normal of a shared corner differs between the two triangles the edge counts as split, like in mesh-clean.js.
// `quadsToTris` gives the triangle index list back, each quad cut on its shorter diagonal. Nothing here changes its
// input; the result is the same every time. The tests (packages/core/src/model-quads.test.ts) run this file.

/** Most triangles one call takes; more would freeze a phone for no gain. */
export const MAX_TRIS = 1000000;

const DEG = Math.PI / 180;

function sub(p, a, b) { return [p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]]; }
function cross(u, v) { return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; }
function dot(u, v) { return u[0] * v[0] + u[1] * v[1] + u[2] * v[2]; }
function len(u) { return Math.hypot(u[0], u[1], u[2]); }

/** The corners as a flat list (a mesh without an index is read as triangles in order). */
function cornerList(positions, indices) {
  if (indices) return indices;
  const out = new Array(positions.length / 3);
  for (let i = 0; i < out.length; i++) out[i] = i;
  return out;
}

/** True when corners `a` and `b` carry the same uv and normal (or when there is no uv / normal to compare). */
function sameCorner(a, b, o) {
  if (a === b) return true;
  const { uv, normals } = o;
  if (uv && (uv[a * 2] !== uv[b * 2] || uv[a * 2 + 1] !== uv[b * 2 + 1])) return false;
  if (normals) for (let k = 0; k < 3; k++) if (normals[a * 3 + k] !== normals[b * 3 + k]) return false;
  return true;
}

/**
 * Pairs triangles into quads.
 *
 * @param {Float32Array | number[]} positions x,y,z per corner
 * @param {Uint32Array | number[] | null} indices triangle corners (null: the corners in order)
 * @param {{maxFaceAngle?: number, maxShapeAngle?: number, uv?: Float32Array, normals?: Float32Array}} [o]
 *   `maxFaceAngle`: most degrees between the two triangles' faces (default 40); `maxShapeAngle`: most degrees a quad
 *   corner may differ from a right angle (default 40); `uv` / `normals`: per corner, a seam or hard edge is never crossed
 * @returns {{quads: number[][], tris: number[][], stats: {tris: number, quads: number, left: number}}}
 *   quads keep the winding of their first triangle; `tris` are the triangles that found no partner
 */
export function trisToQuads(positions, indices, o = {}) {
  const maxFace = (o.maxFaceAngle ?? 40) * DEG, maxShape = (o.maxShapeAngle ?? 40) * DEG;
  const idx = cornerList(positions, indices);
  const nt = Math.floor(idx.length / 3);
  if (nt > MAX_TRIS) throw new RangeError("Too many triangles.");
  // Corners at the same place share one id, so an edge is found even when a seam split its corners.
  const ids = new Map(), pid = (i) => {
    const k = `${positions[i * 3]},${positions[i * 3 + 1]},${positions[i * 3 + 2]}`;
    let v = ids.get(k);
    if (v === undefined) { v = ids.size; ids.set(k, v); }
    return v;
  };
  const tri = [], normal = [];
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    tri.push([a, b, c]);
    const n = cross(sub(positions, b, a), sub(positions, c, a)), l = len(n);
    normal.push(l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : null);
  }
  // Every edge (by place ids) and the triangles that hold it, in the direction the triangle walks it.
  const edges = new Map();
  for (let t = 0; t < nt; t++) {
    if (!normal[t]) continue;
    for (let e = 0; e < 3; e++) {
      const u = tri[t][e], v = tri[t][(e + 1) % 3], pu = pid(u), pv = pid(v);
      const key = pu < pv ? `${pu}_${pv}` : `${pv}_${pu}`;
      let list = edges.get(key);
      if (!list) edges.set(key, list = []);
      list.push({ t, e });
    }
  }
  const cands = [];
  for (const list of edges.values()) {
    if (list.length !== 2) continue; // a border, or three or more faces on one edge: no pair
    const [x, y] = list;
    const t1 = tri[x.t], t2 = tri[y.t];
    const b = t1[(x.e + 1) % 3], c = t1[(x.e + 2) % 3], a = t1[x.e]; // t1 walks a -> b, its far corner is c
    // t2 must walk the edge the other way round (same winding), at the same places.
    const b2 = t2[y.e], a2 = t2[(y.e + 1) % 3], d = t2[(y.e + 2) % 3];
    if (pid(a2) !== pid(a) || pid(b2) !== pid(b)) continue;
    if (!sameCorner(a, a2, o) || !sameCorner(b, b2, o)) continue; // a seam or a hard edge
    if (dot(normal[x.t], normal[y.t]) < Math.cos(maxFace)) continue;
    const quad = [a, d, b, c]; // a, d (t2's far corner), b, c: same winding as t1
    const face = Math.acos(Math.min(1, dot(normal[x.t], normal[y.t])));
    const n = normal[x.t];
    let worst = 0, ok = true;
    for (let k = 0; k < 4; k++) {
      const p = quad[(k + 3) % 4], q = quad[k], r = quad[(k + 1) % 4];
      const u = sub(positions, p, q), w = sub(positions, r, q);
      const lu = len(u), lw = len(w);
      if (lu < 1e-12 || lw < 1e-12) { ok = false; break; }
      // Convex: the turn at every corner goes the same way as the face.
      if (dot(cross(sub(positions, q, p), sub(positions, r, q)), n) <= 0) { ok = false; break; }
      const ang = Math.acos(Math.max(-1, Math.min(1, dot(u, w) / (lu * lw))));
      worst = Math.max(worst, Math.abs(ang - Math.PI / 2));
    }
    if (!ok || worst > maxShape) continue;
    cands.push({ score: face / (maxFace || 1) + worst / (maxShape || 1), t1: Math.min(x.t, y.t), t2: Math.max(x.t, y.t), quad, first: x.t });
  }
  cands.sort((p, q) => p.score - q.score || p.t1 - q.t1 || p.t2 - q.t2);
  const used = new Uint8Array(nt), quadAt = new Map();
  for (const c of cands) {
    if (used[c.t1] || used[c.t2]) continue;
    used[c.t1] = used[c.t2] = 1;
    quadAt.set(c.t1, c.quad);
  }
  const quads = [], tris = [];
  for (let t = 0; t < nt; t++) {
    if (quadAt.has(t)) quads.push(quadAt.get(t));
    else if (!used[t]) tris.push(tri[t]);
  }
  return { quads, tris, stats: { tris: nt, quads: quads.length, left: tris.length } };
}

/**
 * Gives a triangle index list back: the loose triangles, then each quad cut into two triangles on its shorter diagonal.
 *
 * @param {number[][]} quads [a, b, c, d] each
 * @param {number[][]} [tris] [a, b, c] each
 * @param {Float32Array | number[]} [positions] needed to find the shorter diagonal (without it a-c is used)
 * @returns {Uint32Array} three corners per triangle
 */
export function quadsToTris(quads, tris = [], positions) {
  const out = [];
  for (const t of tris) out.push(t[0], t[1], t[2]);
  for (const [a, b, c, d] of quads) {
    const ac = positions ? len(sub(positions, a, c)) : 0, bd = positions ? len(sub(positions, b, d)) : 1;
    if (ac <= bd) out.push(a, b, c, a, c, d);
    else out.push(a, b, d, b, c, d);
  }
  return Uint32Array.from(out);
}
