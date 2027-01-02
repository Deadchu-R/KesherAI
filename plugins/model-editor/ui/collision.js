// The 3D editor's collision shape generator (Unreal's UBX / UCX convention, Unity's Box / Sphere / Capsule / Mesh
// colliders, Godot's -colonly and -convcolonly import hints) as pure logic (no three.js, no DOM): from a mesh's corners
// it works out the simple shape a game physics engine wants instead of the full render mesh: a box, a sphere, a capsule
// or a convex hull with a capped number of corners, or picks the simplest of them that still fits snugly ("auto").
// Every shape is in the mesh's own coordinates (the collision part gets the mesh's own transform). Convex hulls come from an
// incremental hull in plain arithmetic; a hull with too many corners is rebuilt from the few corners that stick out most (added one at a time), which
// stays convex and inside the real hull. The tests (packages/core/src/collision.test.ts) run this file.

/** The kinds of shape, and the engines whose naming `collisionName` knows. */
export const SHAPES = ["auto", "box", "sphere", "capsule", "hull", "obb"];
export const ENGINES = ["generic", "unreal", "unity", "godot"];

/** Limits: corners taken in one call, and the corners of a hull (physics engines such as PhysX take at most 255; Unreal advises under 32). */
export const LIMITS = { corners: 1000000, hull: [8, 255], defaultHull: 32 };

/** What the functions throw as `error.code`: "input" (not a usable mesh), "flat" (no volume to make a hull of) or "big". */
export class CollisionError extends Error {
  constructor(code, message) { super(message); this.name = "CollisionError"; this.code = code; }
}

/** Checks the corner list; returns the number of corners. */
function check(positions) {
  if (!positions || positions.length % 3 || !positions.length) throw new CollisionError("input", "The mesh has no corners.");
  if (positions.length / 3 > LIMITS.corners) throw new CollisionError("big", "Too many corners.");
  for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i])) throw new CollisionError("input", "The mesh has a broken corner.");
  return positions.length / 3;
}

/** The box around the corners: `{ min, max }`. */
export function bounds(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const a = i % 3; if (positions[i] < min[a]) min[a] = positions[i]; if (positions[i] > max[a]) max[a] = positions[i]; }
  return { min, max };
}

/** The axis-aligned box around the corners (Unreal UBX, Unity BoxCollider): `{ type: "box", center, half }`. */
export function boxShape(positions) {
  check(positions);
  const b = bounds(positions);
  return { type: "box", center: b.min.map((v, i) => (v + b.max[i]) / 2), half: b.min.map((v, i) => (b.max[i] - v) / 2) };
}

/** A sphere around the corners (Unreal USP, Unity SphereCollider): the smaller of a box-centred sphere and Ritter's. */
export function sphereShape(positions) {
  const n = check(positions), b = bounds(positions);
  const mid = b.min.map((v, i) => (v + b.max[i]) / 2);
  let r1 = 0;
  for (let i = 0; i < n; i++) r1 = Math.max(r1, Math.hypot(positions[i * 3] - mid[0], positions[i * 3 + 1] - mid[1], positions[i * 3 + 2] - mid[2]));
  // Ritter: start from the two farthest-apart of a few extreme corners and grow.
  let lo = 0, hi = 0, far = 0;
  const p = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const d = (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
  const start = p(0);
  for (let i = 1; i < n; i++) if (d(p(i), start) > far) { far = d(p(i), start); lo = i; }
  far = 0;
  for (let i = 0; i < n; i++) if (d(p(i), p(lo)) > far) { far = d(p(i), p(lo)); hi = i; }
  let c = p(lo).map((v, i) => (v + p(hi)[i]) / 2), r2 = far / 2;
  for (let i = 0; i < n; i++) {
    const q = p(i), dist = d(q, c);
    if (dist > r2) { const nr = (r2 + dist) / 2, k = (nr - r2) / dist; c = c.map((v, a) => v + (q[a] - v) * k); r2 = nr; }
  }
  for (let i = 0; i < n; i++) r2 = Math.max(r2, d(p(i), c)); // Ritter can leave a corner just outside: close it
  return r2 < r1 ? { type: "sphere", center: c, radius: r2 } : { type: "sphere", center: mid, radius: r1 };
}

/**
 * A capsule around the corners (Unreal UCP, Unity CapsuleCollider): its axis runs along the longest side of the box,
 * through the box's middle; the radius reaches the farthest corner from the axis; the straight part is what is left of
 * the length (a mesh as wide as it is long gets a sphere's shape: `half` 0).
 * @returns {{type: "capsule", center: number[], axis: number, radius: number, half: number}} `half`: half the straight part
 */
export function capsuleShape(positions) {
  const n = check(positions), b = bounds(positions);
  const size = b.max.map((v, i) => v - b.min[i]), axis = size[1] >= size[0] && size[1] >= size[2] ? 1 : size[0] >= size[2] ? 0 : 2;
  const center = b.min.map((v, i) => (v + b.max[i]) / 2), o = [0, 1, 2].filter((a) => a !== axis);
  let radius = 0;
  for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(positions[i * 3 + o[0]] - center[o[0]], positions[i * 3 + o[1]] - center[o[1]]));
  // The caps must cover the ends: a corner at the end of the axis is covered by a hemisphere of that radius.
  let half = Math.max(0, size[axis] / 2 - radius);
  // Make sure every corner is inside (a corner off the axis near an end can fall outside the round cap).
  for (let i = 0; i < n; i++) {
    const t = positions[i * 3 + axis] - center[axis], rr = Math.hypot(positions[i * 3 + o[0]] - center[o[0]], positions[i * 3 + o[1]] - center[o[1]]);
    const need = Math.abs(t) - Math.sqrt(Math.max(0, radius * radius - rr * rr));
    if (need > half) half = need;
  }
  return { type: "capsule", center, axis, radius, half };
}

/** The principal axes of 3D points (a symmetric covariance, Jacobi rotations): three unit vectors, largest spread first. */
function principalAxes(pts, n) {
  const m = [0, 0, 0], c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) m[a] += pts[i * 3 + a] / n;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) c[a][b] += (pts[i * 3 + a] - m[a]) * (pts[i * 3 + b] - m[b]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      off += Math.abs(c[p][q]);
      if (Math.abs(c[p][q]) < 1e-300) continue;
      const th = (c[q][q] - c[p][p]) / (2 * c[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
      for (let k = 0; k < 3; k++) { const a = c[k][p], b = c[k][q]; c[k][p] = cs * a - sn * b; c[k][q] = sn * a + cs * b; }
      for (let k = 0; k < 3; k++) { const a = c[p][k], b = c[q][k]; c[p][k] = cs * a - sn * b; c[q][k] = sn * a + cs * b; }
      for (let k = 0; k < 3; k++) { const a = v[k][p], b = v[k][q]; v[k][p] = cs * a - sn * b; v[k][q] = sn * a + cs * b; }
    }
    if (off < 1e-14 * (Math.abs(c[0][0]) + Math.abs(c[1][1]) + Math.abs(c[2][2]) + 1e-300)) break;
  }
  return [0, 1, 2].map((j) => ({ e: c[j][j], a: [v[0][j], v[1][j], v[2][j]] })).sort((x, y) => y.e - x.e).map((x) => x.a);
}

/** The box that holds the points in a frame (three orthonormal axes): `{ min, max }` along each axis. */
function frameExtent(pts, n, ax) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const d = pts[i * 3] * ax[a][0] + pts[i * 3 + 1] * ax[a][1] + pts[i * 3 + 2] * ax[a][2];
    if (d < min[a]) min[a] = d; if (d > max[a]) max[a] = d;
  }
  return { min, max, vol: (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]) };
}

/**
 * An oriented box around the corners (Unreal UBX, Unity BoxCollider with a rotation): the frame with the least volume
 * among the principal axes and frames that follow a hull edge (that edge, then the principal axes of what is left across it).
 * It holds every corner and is never larger than the axis-aligned box.
 * @returns {{type: "obb", center: number[], half: number[], axes: number[][]}} `axes`: three unit vectors (the box's own x, y, z in the mesh's coordinates)
 */
export function obbShape(positions) {
  const n = check(positions);
  let pts = positions, m = n;
  const hull = n > 4 ? convexHull(positions) : null;
  if (hull) { pts = hull.positions; m = pts.length / 3; }
  const frames = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], principalAxes(pts, m)];
  if (hull) {
    const seen = new Set(), idx = hull.index, step = Math.max(1, Math.floor(idx.length / 3 / 400));
    for (let t = 0; t + 2 < idx.length; t += 3 * step) for (let k = 0; k < 3; k++) {
      const a = idx[t + k] * 3, b = idx[t + (k + 1) % 3] * 3;
      let d = [pts[b] - pts[a], pts[b + 1] - pts[a + 1], pts[b + 2] - pts[a + 2]];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len < 1e-12) continue;
      d = d.map((x) => x / len);
      if (d[0] < 0 || (d[0] === 0 && (d[1] < 0 || (d[1] === 0 && d[2] < 0)))) d = d.map((x) => -x);
      const key = d.map((x) => Math.round(x * 1e4)).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      // Across the edge: the other two axes from the principal axis of the points flattened along d.
      const flat = new Float64Array(m * 3);
      for (let i = 0; i < m; i++) {
        const dot = pts[i * 3] * d[0] + pts[i * 3 + 1] * d[1] + pts[i * 3 + 2] * d[2];
        for (let q = 0; q < 3; q++) flat[i * 3 + q] = pts[i * 3 + q] - dot * d[q];
      }
      const u = principalAxes(flat, m)[0];
      const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      frames.push([d, u, w]);
    }
  }
  let best = null;
  for (const f of frames) {
    if (f.some((v) => !v.every(Number.isFinite))) continue;
    const e = frameExtent(pts, m, f);
    if (!best || e.vol < best.e.vol) best = { f, e };
  }
  const axes = best.f, e = frameExtent(positions, n, axes); // the hull's corners are enough to choose, all corners to hold
  const mid = [0, 1, 2].map((a) => (e.min[a] + e.max[a]) / 2);
  const center = [0, 1, 2].map((q) => mid[0] * axes[0][q] + mid[1] * axes[1][q] + mid[2] * axes[2][q]);
  return { type: "obb", center, half: [0, 1, 2].map((a) => (e.max[a] - e.min[a]) / 2), axes };
}

/** The volume of a shape (hulls and boxes exactly, spheres and capsules by their formulas). */
export function shapeVolume(s) {
  if (s.type === "box" || s.type === "obb") return 8 * s.half[0] * s.half[1] * s.half[2];
  if (s.type === "sphere") return (4 / 3) * Math.PI * s.radius ** 3;
  if (s.type === "capsule") return Math.PI * s.radius ** 2 * 2 * s.half + (4 / 3) * Math.PI * s.radius ** 3;
  return Math.abs(meshVolume(s.positions, s.index));
}

/** The signed volume of a closed triangle mesh (positive when it faces outwards). */
export function meshVolume(p, idx) {
  let v = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

/**
 * The convex hull of points: the smallest convex solid that holds them all (incremental: start from a tetrahedron, and
 * for each point outside, replace the faces it sees by a cone from it to the rim). Corners the same place are one.
 *
 * @param {ArrayLike<number>} points x,y,z per point
 * @returns {{positions: Float32Array, index: Uint32Array} | null} outward-facing triangles over the hull's own corners, or
 *   null when the points are all on one plane (or line, or point), so there is no solid
 */
export function convexHull(points) {
  const n = points.length / 3;
  const b = bounds(points), size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2], 1e-12), eps = size * 1e-9;
  // Unique points (to a billionth of the size).
  const seen = new Set(), P = [];
  const q = 1 / (size * 1e-9);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(points[i * 3] * q)},${Math.round(points[i * 3 + 1] * q)},${Math.round(points[i * 3 + 2] * q)}`;
    if (!seen.has(k)) { seen.add(k); P.push(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]); }
  }
  const m = P.length / 3;
  if (m < 4) return null;
  const at = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  // The first tetrahedron: the two farthest-apart of the six axis extremes, then the farthest from their line, then from their plane.
  let i0 = 0, i1 = 0;
  for (let a = 0; a < 3; a++) for (let i = 0; i < m; i++) { if (P[i * 3 + a] < P[i0 * 3 + a]) i0 = i; if (P[i * 3 + a] > P[i1 * 3 + a]) i1 = i; }
  const dist = (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
  const ext = [];
  for (let a = 0; a < 3; a++) { let lo = 0, hi = 0; for (let i = 0; i < m; i++) { if (P[i * 3 + a] < P[lo * 3 + a]) lo = i; if (P[i * 3 + a] > P[hi * 3 + a]) hi = i; } ext.push(lo, hi); }
  let best = -1;
  for (const x of ext) for (const y of ext) { const d = dist(at(x), at(y)); if (d > best) { best = d; i0 = x; i1 = y; } }
  if (best < eps) return null;
  const sub = (a, c) => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
  const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  const line = sub(at(i1), at(i0));
  let i2 = -1, far = 0;
  for (let i = 0; i < m; i++) { const c = cross(line, sub(at(i), at(i0))), l = Math.hypot(c[0], c[1], c[2]) / best; if (l > far) { far = l; i2 = i; } }
  if (i2 < 0 || far < eps) return null;
  const pn = cross(line, sub(at(i2), at(i0))), pl = Math.hypot(pn[0], pn[1], pn[2]);
  let i3 = -1;
  far = 0;
  for (let i = 0; i < m; i++) { const d = Math.abs(dot(pn, sub(at(i), at(i0)))) / pl; if (d > far) { far = d; i3 = i; } }
  if (i3 < 0 || far < eps) return null;
  const mid = [0, 1, 2].map((a) => (P[i0 * 3 + a] + P[i1 * 3 + a] + P[i2 * 3 + a] + P[i3 * 3 + a]) / 4);
  /** A face (a, b, c) turned so that `mid` is behind it, with its plane. */
  const face = (a, bb, c) => {
    let nrm = cross(sub(at(bb), at(a)), sub(at(c), at(a)));
    let f = [a, bb, c];
    if (dot(nrm, sub(mid, at(a))) > 0) { f = [a, c, bb]; nrm = [-nrm[0], -nrm[1], -nrm[2]]; }
    const l = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1;
    const nn = [nrm[0] / l, nrm[1] / l, nrm[2] / l];
    return { v: f, n: nn, d: -dot(nn, at(f[0])), alive: true };
  };
  const faces = [face(i0, i1, i2), face(i0, i1, i3), face(i0, i2, i3), face(i1, i2, i3)];
  const used = new Set([i0, i1, i2, i3]);
  for (let i = 0; i < m; i++) {
    if (used.has(i)) continue;
    const p = at(i), visible = [];
    for (const f of faces) if (f.alive && dot(f.n, p) + f.d > eps) visible.push(f);
    if (!visible.length) continue;
    // The rim: edges of visible faces whose neighbour across the edge is not visible.
    const edges = new Map();
    for (const f of visible) for (let k = 0; k < 3; k++) edges.set(`${f.v[k]},${f.v[(k + 1) % 3]}`, [f.v[k], f.v[(k + 1) % 3]]);
    for (const f of visible) f.alive = false;
    // The new face's direction is decided by the inside point, so the winding stays outward.
    for (const [u, v] of edges.values()) if (!edges.has(`${v},${u}`)) faces.push(face(u, v, i));
    if (faces.length > 4 && faces.length > 8 * m + 16) return null; // a runaway (numerical trouble): no hull
  }
  const live = faces.filter((f) => f.alive);
  const map = new Map(), out = [];
  const idx = [];
  for (const f of live) for (const v of f.v) {
    if (!map.has(v)) { map.set(v, out.length / 3); out.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); }
    idx.push(map.get(v));
  }
  return { positions: Float32Array.from(out), index: Uint32Array.from(idx) };
}

/** Roughly evenly spread directions (a golden-spiral sphere) plus the axes and the box diagonals first. */
function directions(count) {
  const out = [];
  for (let a = 0; a < 3; a++) for (const s of [1, -1]) { const d = [0, 0, 0]; d[a] = s; out.push(d); }
  for (const x of [1, -1]) for (const y of [1, -1]) for (const z of [1, -1]) { const l = Math.sqrt(3); out.push([x / l, y / l, z / l]); }
  const golden = Math.PI * (3 - Math.sqrt(5));
  const extra = Math.max(0, count - out.length);
  for (let i = 0; i < extra; i++) { const y = 1 - (2 * (i + 0.5)) / extra, r = Math.sqrt(Math.max(0, 1 - y * y)), th = golden * i; out.push([Math.cos(th) * r, y, Math.sin(th) * r]); }
  return out.slice(0, Math.max(count, 14));
}

/** Meshes with more corners than this are thinned before the exact hull. */
const EXACT_BELOW = 3000;

/** The corners that stick out farthest in each of `count` directions (a copy of those corners as x,y,z). */
function extremes(positions, count) {
  const n = positions.length / 3, dirs = directions(count), best = new Int32Array(dirs.length), val = new Float64Array(dirs.length).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    for (let k = 0; k < dirs.length; k++) { const v = x * dirs[k][0] + y * dirs[k][1] + z * dirs[k][2]; if (v > val[k]) { val[k] = v; best[k] = i; } }
  }
  const keep = [...new Set(best)], out = new Float32Array(keep.length * 3);
  keep.forEach((i, j) => out.set(positions.subarray(i * 3, i * 3 + 3), j * 3));
  return out;
}

/**
 * A convex hull with at most `maxCorners` corners: the exact hull when it is small enough, else the hull of the corners
 * that stick out most (always convex, always inside the exact hull).
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {number} [maxCorners] default 32, between 8 and 255
 * @returns {{positions: Float32Array, index: Uint32Array}}
 * @throws {CollisionError} for a broken mesh, or "flat" when the mesh has no volume
 */
export function hullShape(positions, maxCorners = LIMITS.defaultHull) {
  const n = check(positions);
  const cap = Math.min(LIMITS.hull[1], Math.max(LIMITS.hull[0], Math.round(maxCorners) || LIMITS.defaultHull));
  // A big mesh is thinned first: the farthest corner in each of 768 directions (inside the exact hull, off by a thousandth
  // of the size or less), so the exact hull's work does not grow with the square of the corners.
  let h = convexHull(n > EXACT_BELOW ? extremes(positions, 768) : positions);
  if (!h) throw new CollisionError("flat", "The mesh is flat (no volume), so it has no convex hull.");
  if (h.positions.length / 3 <= cap) return { ...h, type: "hull" };
  // Too many corners: start from the six extreme corners and keep adding the corner that sticks out farthest from the
  // hull so far, until there are `cap` (the best few corners; the result is convex and inside the exact hull).
  const cand = h.positions, cn = cand.length / 3, chosen = new Set(), size = Math.max(...bounds(cand).max.map((v, i) => v - bounds(cand).min[i]), 1e-12);
  for (const d of directions(6)) {
    let bi = 0, bv = -Infinity;
    for (let i = 0; i < cn; i++) { const v = cand[i * 3] * d[0] + cand[i * 3 + 1] * d[1] + cand[i * 3 + 2] * d[2]; if (v > bv) { bv = v; bi = i; } }
    chosen.add(bi);
  }
  const pick = () => { const pts = []; for (const i of chosen) pts.push(cand[i * 3], cand[i * 3 + 1], cand[i * 3 + 2]); return Float32Array.from(pts); };
  let r = convexHull(pick());
  while (r && chosen.size < cap) {
    let bi = -1, bd = size * 1e-6;
    for (let i = 0; i < cn; i++) {
      if (chosen.has(i)) continue;
      let worst = -Infinity; // how far outside the hull the corner is: the largest signed distance to a face plane
      for (let t = 0; t < r.index.length; t += 3) {
        const A = r.index[t] * 3, B = r.index[t + 1] * 3, C = r.index[t + 2] * 3, P = r.positions;
        const ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
        const dd = (nx * (cand[i * 3] - P[A]) + ny * (cand[i * 3 + 1] - P[A + 1]) + nz * (cand[i * 3 + 2] - P[A + 2])) / l;
        if (dd > worst) worst = dd;
      }
      if (worst > bd) { bd = worst; bi = i; }
    }
    if (bi < 0) break;
    chosen.add(bi);
    r = convexHull(pick());
  }
  if (!r) throw new CollisionError("flat", "The reduced hull has no volume.");
  return { ...r, type: "hull" };
}

/** The corners of some triangles of a mesh (each corner once per use, x,y,z). */
function triCorners(positions, index, tris) {
  const out = [];
  for (const t of tris) for (let k = 0; k < 3; k++) { const v = index[t * 3 + k] * 3; out.push(positions[v], positions[v + 1], positions[v + 2]); }
  return out;
}

/** How much of a convex hull the mesh fills (0 to 1): a 9x9x9 grid of points inside the hull, each tested by a ray against the whole mesh (odd crossings = inside). */
function hullFill(positions, index, h) {
  const b = bounds(h.positions), P = h.positions, S = 9, dir = [1, 0.0137, 0.0071];
  let inHull = 0, inMesh = 0;
  const planes = [];
  for (let t = 0; t < h.index.length; t += 3) {
    const A = h.index[t] * 3, B = h.index[t + 1] * 3, C = h.index[t + 2] * 3;
    const ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
    planes.push([nx / l, ny / l, nz / l, P[A], P[A + 1], P[A + 2]]);
  }
  for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) for (let k = 0; k < S; k++) {
    const pt = [b.min[0] + (b.max[0] - b.min[0]) * (i + 0.5) / S, b.min[1] + (b.max[1] - b.min[1]) * (j + 0.5) / S, b.min[2] + (b.max[2] - b.min[2]) * (k + 0.5) / S];
    if (planes.some((q) => q[0] * (pt[0] - q[3]) + q[1] * (pt[1] - q[4]) + q[2] * (pt[2] - q[5]) > 0)) continue;
    inHull++;
    let hits = 0;
    for (let t = 0; t + 2 < index.length; t += 3) { // Moller-Trumbore, forward hits only
      const A = index[t] * 3, B = index[t + 1] * 3, C = index[t + 2] * 3;
      const e1 = [positions[B] - positions[A], positions[B + 1] - positions[A + 1], positions[B + 2] - positions[A + 2]], e2 = [positions[C] - positions[A], positions[C + 1] - positions[A + 1], positions[C + 2] - positions[A + 2]];
      const pv = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]], det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
      if (Math.abs(det) < 1e-18) continue;
      const tv = [pt[0] - positions[A], pt[1] - positions[A + 1], pt[2] - positions[A + 2]], u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) / det;
      if (u < 0 || u > 1) continue;
      const qv = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]], v = (dir[0] * qv[0] + dir[1] * qv[1] + dir[2] * qv[2]) / det;
      if (v < 0 || u + v > 1) continue;
      if ((e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) / det > 0) hits++;
    }
    if (hits % 2 === 1) inMesh++;
  }
  return inHull ? inMesh / inHull : 1;
}

/**
 * Several convex hulls for a concave mesh (a light V-HACD): the triangles are split by a plane across a principal axis
 * (the cut that leaves the least hull volume), one piece at a time (the one the mesh fills least of its hull), until every
 * piece's hull is filled by the mesh to `fill` or `maxHulls` is reached. Every triangle goes to one piece, so every corner
 * is in some hull. A convex mesh gives one hull.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {ArrayLike<number>} index three corner numbers per triangle
 * @param {{maxHulls?: number, maxCorners?: number, fill?: number}} [o] `maxHulls` 1 to 32 (default 8); `maxCorners` as hullShape; `fill` 0 to 1 (default 0.9)
 * @returns {{type: "hulls", hulls: {type: "hull", positions: Float32Array, index: Uint32Array}[]}}
 * @throws {CollisionError} for a broken mesh or index, or "flat" when the mesh has no volume
 */
export function hullsShape(positions, index, o = {}) {
  check(positions);
  const n = positions.length / 3;
  if (!index || index.length < 3 || index.length % 3 !== 0) throw new CollisionError("input", "index must hold three corner numbers per triangle.");
  for (let i = 0; i < index.length; i++) if (!(index[i] >= 0 && index[i] < n && Number.isInteger(index[i]))) throw new CollisionError("input", "index points at a corner that does not exist.");
  const maxHulls = Math.min(32, Math.max(1, Math.round(o.maxHulls) || 8)), fill = Number.isFinite(o.fill) ? o.fill : 0.9;
  const all = Array.from({ length: index.length / 3 }, (_, i) => i);
  const first = convexHull(triCorners(positions, index, all));
  if (!first) throw new CollisionError("flat", "The mesh is flat (no volume), so it has no convex hull.");
  const pieces = [{ tris: all, hull: first, vol: shapeVolume(first), fill: null, done: false }];
  const fillOf = (p) => (p.fill === null ? (p.fill = hullFill(positions, index, p.hull)) : p.fill);
  while (pieces.length < maxHulls) {
    let worst = null;
    for (const p of pieces) if (!p.done && p.tris.length > 1 && fillOf(p) < fill && (!worst || p.fill < worst.fill)) worst = p;
    if (!worst) break;
    const pts = triCorners(positions, index, worst.tris), axes = principalAxes(pts, pts.length / 3);
    const cen = worst.tris.map((t) => { let c = [0, 0, 0]; for (let k = 0; k < 3; k++) for (let q = 0; q < 3; q++) c[q] += positions[index[t * 3 + k] * 3 + q] / 3; return c; });
    let best = null;
    for (const ax of axes) {
      const d = cen.map((c) => c[0] * ax[0] + c[1] * ax[1] + c[2] * ax[2]), lo = Math.min(...d), hi = Math.max(...d);
      if (!(hi - lo > 1e-12)) continue;
      for (let s = 1; s < 10; s++) {
        const cut = lo + ((hi - lo) * s) / 10, a = [], b = [];
        worst.tris.forEach((t, i) => (d[i] < cut ? a : b).push(t));
        if (!a.length || !b.length) continue;
        const ha = convexHull(triCorners(positions, index, a)), hb = convexHull(triCorners(positions, index, b));
        if (!ha || !hb) continue;
        const vol = shapeVolume(ha) + shapeVolume(hb);
        if (!best || vol < best.vol) best = { vol, a, b, ha, hb };
      }
    }
    if (!best || best.vol >= worst.vol * 0.999) { worst.done = true; continue; }
    pieces.splice(pieces.indexOf(worst), 1,
      { tris: best.a, hull: best.ha, vol: shapeVolume(best.ha), fill: null, done: false },
      { tris: best.b, hull: best.hb, vol: shapeVolume(best.hb), fill: null, done: false });
  }
  return { type: "hulls", hulls: pieces.map((p) => hullShape(triCorners(positions, index, p.tris), o.maxCorners)) };
}

/**
 * Makes the collision shape of a mesh.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {string} [shape] one of SHAPES; "auto" picks the box, sphere or capsule with the least volume when it is within
 *   a third of the hull's volume (the engine's cheapest tests), else the hull; a flat mesh gets a box
 * @param {{maxCorners?: number}} [o] `maxCorners`: the hull's most corners
 * @returns {object} `{type: "box" | "sphere" | "capsule" | "hull", ...}`; a hull has `positions` and `index`
 * @throws {CollisionError} for a broken mesh, an unknown shape, or a flat mesh when "hull" is asked for
 */
export function collisionShape(positions, shape = "auto", o = {}) {
  if (!SHAPES.includes(shape)) throw new CollisionError("input", `shape must be one of ${SHAPES.join(", ")}.`);
  if (shape === "box") return boxShape(positions);
  if (shape === "sphere") return sphereShape(positions);
  if (shape === "capsule") return capsuleShape(positions);
  if (shape === "obb") return obbShape(positions);
  if (shape === "hull") return hullShape(positions, o.maxCorners);
  let hull = null;
  try { hull = hullShape(positions, o.maxCorners); } catch (e) { if (!(e instanceof CollisionError) || e.code !== "flat") throw e; }
  const box = boxShape(positions), cands = [box, sphereShape(positions), capsuleShape(positions)];
  if (hull) { const ob = obbShape(positions); if (shapeVolume(ob) < shapeVolume(box) * 0.9) cands.push(ob); } // only when it is clearly tighter than the plain box
  const simple = cands.sort((a, b) => shapeVolume(a) - shapeVolume(b))[0];
  if (!hull) return simple.type === "box" ? simple : boxShape(positions); // flat: a box (its thin side is kept)
  return shapeVolume(simple) <= shapeVolume(hull) * (1 + 1 / 3) ? simple : hull;
}

/**
 * A shape as triangles (to draw it, or to write it into a model file): a box has 12, a sphere about 160, a capsule about
 * 200, a hull its own.
 *
 * @param {object} shape what `collisionShape` returned
 * @returns {{positions: Float32Array, index: Uint32Array}}
 */
export function shapeMesh(shape) {
  if (shape.type === "hull") return { positions: shape.positions, index: shape.index };
  const pts = [];
  if (shape.type === "box") {
    // A flat mesh gives a box with no thickness: it is drawn one hundredth as thick as it is wide, so it is still a solid.
    const thin = Math.max(Math.max(...shape.half) * 0.01, 1e-4), h = shape.half.map((v) => Math.max(v, thin));
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push(shape.center[0] + x * h[0], shape.center[1] + y * h[1], shape.center[2] + z * h[2]);
  } else if (shape.type === "obb") {
    const thin = Math.max(Math.max(...shape.half) * 0.01, 1e-4), h = shape.half.map((v) => Math.max(v, thin));
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      const s = [x * h[0], y * h[1], z * h[2]];
      pts.push(...[0, 1, 2].map((q) => shape.center[q] + s[0] * shape.axes[0][q] + s[1] * shape.axes[1][q] + s[2] * shape.axes[2][q]));
    }
  } else {
    const rings = 8, seg = 12, r = Math.max(shape.radius, 1e-4), axis = shape.type === "capsule" ? shape.axis : 1, half = shape.type === "capsule" ? shape.half : 0;
    const o = [0, 1, 2].filter((a) => a !== axis);
    for (let i = 0; i <= rings; i++) {
      const th = (i / rings) * Math.PI, y = Math.cos(th) * r, ring = Math.sin(th) * r;
      for (let j = 0; j < (i === 0 || i === rings ? 1 : seg); j++) {
        const ph = (j / seg) * Math.PI * 2, p = [0, 0, 0];
        p[axis] = shape.center[axis] + y + (i <= rings / 2 ? half : -half); p[o[0]] = shape.center[o[0]] + Math.cos(ph) * ring; p[o[1]] = shape.center[o[1]] + Math.sin(ph) * ring;
        pts.push(p[0], p[1], p[2]);
      }
    }
  }
  const h = convexHull(pts);
  if (!h) throw new CollisionError("flat", "The shape has no volume.");
  return h;
}

/**
 * The name of a collision part, in the form each engine reads when it imports the model:
 * Unreal `UBX_`, `USP_`, `UCP_`, `UCX_` (box, sphere, capsule, convex) + the mesh's name + `_00`; Godot `-colonly`
 * (a box, sphere or capsule is written as a mesh, so it gets the convex hint `-convcolonly`); Unity has no rule, so the part
 * is `<name>_Collider_00` and the shape travels in its extras; `generic` is `<name>_collision_00`.
 *
 * @param {string} engine one of ENGINES
 * @param {string} kind "box" | "sphere" | "capsule" | "hull"
 * @param {string} base the mesh's name (a `_LOD0` ending is dropped, the collision belongs to the whole group)
 * @param {number} [i] the number of the shape for this mesh (0 is the first)
 * @returns {string}
 */
export function collisionName(engine, kind, base, i = 0) {
  const name = String(base).replace(/_LOD\d+$/i, "") || "Mesh", no = String(i).padStart(2, "0");
  if (engine === "unreal") return `${{ box: "UBX", obb: "UBX", sphere: "USP", capsule: "UCP", hull: "UCX" }[kind] ?? "UCX"}_${name}_${no}`;
  if (engine === "godot") return `${name}_col${no}-convcolonly`;
  if (engine === "unity") return `${name}_Collider_${no}`;
  return `${name}_collision_${no}`;
}

/**
 * What a sentence asks for ("add a box collider for Unreal", "convex collision", "capsule collision", "הוסף התנגשות"), or
 * null when it is not about collision. Hebrew and English. The shape defaults to "auto" and the engine to "generic".
 * @param {string} words
 * @returns {{shape: string, engine: string} | null}
 */
export function collisionFromWords(words) {
  const w = String(words).toLowerCase();
  if (!/collision|collider|\bucx\b|\bubx\b|physics shape|hitbox|התנגשות|קוליידר|מעטפת/.test(w)) return null;
  const shape = /oriented|\bobb\b|מסובב/.test(w) ? "obb" : /capsule|קפסולה/.test(w) ? "capsule" : /sphere|ball|כדור/.test(w) ? "sphere" : /convex|hull|קמור|ucx/.test(w) ? "hull" : /\bbox\b|cube|קופס|קובי|ubx/.test(w) ? "box" : "auto";
  const engine = /unreal|\bue[45]?\b|ucx|ubx|אנריל/.test(w) ? "unreal" : /unity|יוניטי/.test(w) ? "unity" : /godot|גודו/.test(w) ? "godot" : "generic";
  return { shape, engine };
}
