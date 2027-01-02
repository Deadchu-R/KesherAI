// The 3D editor's Tris to Quads (Blender's operator of the same name) as pure logic (no three.js, no DOM): neighbouring
// triangles of an indexed mesh are paired into quads. Two triangles join when their shared edge is the longest edge of
// both, their normals differ less than a face angle limit, the four corners form a convex and nearly planar quad, and
// (when the mesh has uv) the shared edge is not a UV seam. Pairs are taken greedily, flattest first, so each triangle
// joins at most one quad. Neighbours are found by position, so a mesh whose corners are split for uv still pairs.
// `quadsToTris` turns the result back into triangles. The tests (packages/core/src/model-quads.test.ts) run this file.

/** Defaults of `trisToQuads`: the face angle limit in degrees and how far off flat a quad may be (share of its longest edge). */
export const DEFAULTS = { angle: 40, planar: 0.08 };

const EPS = 1e-9;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);

/** Corner `i` of the mesh as [x, y, z]. */
const at = (pos, i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];

/** The ids of positions: corners at the same place (to one part in a million of the mesh's size) get the same id. */
function placeIds(pos, n) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n * 3; i++) { if (pos[i] < lo) lo = pos[i]; if (pos[i] > hi) hi = pos[i]; }
  const q = 1e6 / (hi - lo || 1), seen = new Map(), id = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * q)},${Math.round(pos[i * 3 + 1] * q)},${Math.round(pos[i * 3 + 2] * q)}`;
    if (!seen.has(k)) seen.set(k, i);
    id[i] = seen.get(k);
  }
  return id;
}

/** Face normal (not unit length) of triangle corners a, b, c; zero length means a degenerate triangle. */
const normalOf = (a, b, c) => cross(sub(b, a), sub(c, a));

/**
 * Tests whether triangle (ia, ib, ic) and its neighbour (ib, ia, id) can make the quad ic, ia, id, ib.
 * Returns the angle between their normals in degrees (lower is flatter) or -1 when they cannot join.
 */
function flatness(pos, ia, ib, ic, id, opts) {
  const a = at(pos, ia), b = at(pos, ib), c = at(pos, ic), d = at(pos, id);
  const nA = normalOf(a, b, c), nB = normalOf(b, a, d);
  const lA = len(nA), lB = len(nB);
  if (lA < EPS || lB < EPS) return -1;
  const cos = dot(nA, nB) / (lA * lB);
  const angle = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  if (angle >= opts.angle) return -1;
  const e = len(sub(a, b));
  const longest = Math.max(e, len(sub(b, c)), len(sub(c, a)), len(sub(a, d)), len(sub(d, b)));
  // The shared edge must be the longest of both triangles (a small slack lets equal edges pass).
  if (e < longest - 1e-6 * longest) return -1;
  // Planar: the fourth corner lies near the plane of the first triangle.
  if (Math.abs(dot(sub(d, a), nA)) / lA > opts.planar * longest) return -1;
  // Convex: every turn of the quad c, a, d, b goes the way of the face.
  const q = [c, a, d, b];
  for (let i = 0; i < 4; i++) {
    const t = cross(sub(q[(i + 1) % 4], q[i]), sub(q[(i + 2) % 4], q[(i + 1) % 4]));
    if (dot(t, nA) <= EPS * lA) return -1;
  }
  return angle;
}

/** True when the uv of the two ends of the shared edge differ between the two triangles (the edge is a seam). */
function isSeam(uv, ia, ib, ja, jb) {
  const same = (i, j) => Math.abs(uv[i * 2] - uv[j * 2]) < 1e-6 && Math.abs(uv[i * 2 + 1] - uv[j * 2 + 1]) < 1e-6;
  return !(same(ia, ja) && same(ib, jb));
}

/**
 * Pairs triangles into quads.
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number>, uv?: ArrayLike<number>}} mesh indexed triangles
 * @param {{angle?: number, planar?: number}} [options] face angle limit in degrees (default 40) and planar tolerance
 * @returns {{quads: Uint32Array, tris: Uint32Array}} `quads` holds 4 corner indices each (same winding as the
 *   triangles), `tris` the triangles left over (3 indices each).
 */
export function trisToQuads(mesh, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const pos = mesh.positions, uv = mesh.uv;
  const n = pos.length / 3;
  const index = mesh.index ? Uint32Array.from(mesh.index) : Uint32Array.from({ length: n }, (_, i) => i);
  const count = Math.floor(index.length / 3);
  const place = placeIds(pos, n);
  // Directed edges by place: "from,to" -> the triangles that walk it.
  const edges = new Map();
  const key = (p, q) => `${p},${q}`;
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const kk = key(place[index[t * 3 + k]], place[index[t * 3 + (k + 1) % 3]]);
      if (!edges.has(kk)) edges.set(kk, []);
      edges.get(kk).push(t);
    }
  }
  const cands = [];
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const ia = index[t * 3 + k], ib = index[t * 3 + (k + 1) % 3], ic = index[t * 3 + (k + 2) % 3];
      const mine = edges.get(key(place[ia], place[ib])), twin = edges.get(key(place[ib], place[ia]));
      // Only a clean edge: one triangle each way (open borders and edges of three or more triangles stay).
      if (!twin || twin.length !== 1 || mine.length !== 1) continue;
      const u = twin[0];
      let ja = -1, jb = -1, id = -1;
      for (let m = 0; m < 3; m++) {
        const v = index[u * 3 + m];
        if (place[v] === place[ia]) ja = v; else if (place[v] === place[ib]) jb = v; else id = v;
      }
      if (u <= t || ja < 0 || jb < 0 || id < 0) continue;
      if (uv && isSeam(uv, ia, ib, ja, jb)) continue;
      const f = flatness(pos, ia, ib, ic, id, opts);
      if (f >= 0) cands.push({ f, t, u, quad: [ic, ia, id, ib] });
    }
  }
  cands.sort((x, y) => x.f - y.f || x.t - y.t || x.u - y.u);
  const used = new Uint8Array(count), quads = [];
  for (const c of cands) {
    if (used[c.t] || used[c.u]) continue;
    used[c.t] = used[c.u] = 1;
    quads.push(...c.quad);
  }
  const tris = [];
  for (let t = 0; t < count; t++) if (!used[t]) tris.push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]);
  return { quads: Uint32Array.from(quads), tris: Uint32Array.from(tris) };
}

/**
 * Turns the result of `trisToQuads` back into one triangle index list: each quad (q0, q1, q2, q3) splits along
 * q1-q3 into (q0, q1, q3) and (q1, q2, q3), which keeps the winding; the leftover triangles follow.
 * @returns {Uint32Array} the index (3 per triangle) for the same positions
 */
export function quadsToTris(result) {
  const { quads, tris } = result;
  const out = [];
  for (let i = 0; i + 3 < quads.length; i += 4) {
    const q0 = quads[i], q1 = quads[i + 1], q2 = quads[i + 2], q3 = quads[i + 3];
    out.push(q0, q1, q3, q1, q2, q3);
  }
  for (let i = 0; i < tris.length; i++) out.push(tris[i]);
  return Uint32Array.from(out);
}
