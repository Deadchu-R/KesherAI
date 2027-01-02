// The 3D editor's collision shape generator (Unreal's UBX / UCX convention, Unity's Box / Sphere / Capsule / Mesh
// colliders, Godot's -colonly and -convcolonly import hints) as pure logic (no three.js, no DOM): from a mesh's corners
// it works out the simple shape a game physics engine wants instead of the full render mesh: a box, a sphere, a capsule
// or a convex hull with a capped number of corners, or picks the simplest of them that still fits snugly ("auto").
// Every shape is in the mesh's own coordinates (the collision part gets the mesh's own transform). Convex hulls come from an
// incremental hull in plain arithmetic; a hull with too many corners is rebuilt from the few corners that stick out most (added one at a time), which
// stays convex and inside the real hull. The tests (packages/core/src/collision.test.ts) run this file.

/** The kinds of shape, and the engines whose naming `collisionName` knows. */
export const SHAPES = ["auto", "box", "sphere", "capsule", "hull", "obb", "hulls"];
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
  if (s.type === "hulls") return s.hulls.reduce((sum, h) => sum + shapeVolume(h), 0);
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

/**
 * Convex decomposition settings: the most hulls (default 8); `concave`, the share of a part's hull that may be empty before
 * the part is cut; `cuts`, how many planes per axis are tried; `thin`, the most corners a part's hull is measured on.
 */
export const HULLS = { max: [1, 64], defaultMax: 8, concave: 0.05, cuts: 12, thin: 3000 };

/** Signed volume of triangles (x,y,z x 3 per triangle), as the sum of the tetrahedra from the origin. */
function trisVolume(t) {
  let v = 0;
  for (let i = 0; i < t.length; i += 9) {
    v += (t[i] * (t[i + 4] * t[i + 8] - t[i + 5] * t[i + 7]) - t[i + 1] * (t[i + 3] * t[i + 8] - t[i + 5] * t[i + 6]) + t[i + 2] * (t[i + 3] * t[i + 7] - t[i + 4] * t[i + 6])) / 6;
  }
  return v;
}

/**
 * The part of a closed triangle mesh on one side of an axis plane, closed again by a flat cap on the plane.
 *
 * @param {number[]} t triangles, 9 numbers each, outward winding
 * @param {number} a the axis (0, 1, 2) the plane is perpendicular to
 * @param {number} c where the plane cuts the axis
 * @param {boolean} low keep the side where the axis value is at most `c` (else at least `c`)
 * @returns {{tris: number[], volume: number}} the kept triangles (cut triangles are cut, so they end on the plane) and the
 *   volume of the closed part
 */
function clipSide(t, a, c, low) {
  const out = [], sgn = low ? 1 : -1, u = (a + 1) % 3, w = (a + 2) % 3;
  let area = 0; // the cap's size, by its rim: in every cut triangle the edge on the plane runs from where the polygon leaves the kept side to where it returns
  for (let i = 0; i < t.length; i += 9) {
    const poly = [];
    let leave = null, back = null;
    for (let k = 0; k < 3; k++) {
      const p = t.slice(i + k * 3, i + k * 3 + 3), q = t.slice(i + ((k + 1) % 3) * 3, i + ((k + 1) % 3) * 3 + 3);
      const dp = (c - p[a]) * sgn, dq = (c - q[a]) * sgn; // at least 0 is kept
      if (dp >= 0) poly.push(p);
      if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) {
        const s = dp / (dp - dq), x = [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s];
        x[a] = c;
        poly.push(x);
        if (dp > 0) leave = x; else back = x;
      }
    }
    for (let k = 1; k + 1 < poly.length; k++) out.push(...poly[0], ...poly[k], ...poly[k + 1]);
    if (leave && back) area += (leave[u] * back[w] - back[u] * leave[w]) / 2;
  }
  // The cap faces the cut-off side; its tetrahedra from the origin add c * size / 3 (minus when it faces down the axis).
  const cap = (Math.abs(area) * c * sgn) / 3;
  return { tris: out, volume: trisVolume(out) + cap };
}

/** The corners of triangles, thinned to at most `HULLS.thin` (the farthest in many directions) so hulls stay quick. */
function partCorners(tris) {
  const p = Float32Array.from(tris);
  return p.length / 3 > HULLS.thin ? extremes(p, 768) : p;
}

/**
 * How much of a part's convex hull is empty: 0 for a convex part, up toward 1 for a hollow, spread-out one. Null when the
 * part has no volume.
 *
 * @param {{tris: number[], volume: number}} part
 * @returns {{waste: number, empty: number} | null} the empty volume, and its share of the hull
 */
function emptiness(part) {
  const h = part.tris.length >= 36 ? convexHull(partCorners(part.tris)) : null;
  if (!h) return null;
  const hv = Math.abs(meshVolume(h.positions, h.index)), waste = Math.max(0, hv - Math.abs(part.volume));
  return { waste, empty: hv > 0 ? waste / hv : 0 };
}

/**
 * The best plane to cut a part in two: perpendicular to an axis, just past one of a dozen corner coordinates (just past, so
 * no face lies in the plane), the one after which the two halves' hulls have the least empty volume together.
 *
 * @param {{tris: number[]}} part
 * @param {number} eps how far past a corner coordinate the plane goes
 * @returns {{waste: number, lo: object, hi: object} | null} the two halves (as parts) and their empty volume, or null when
 *   nothing can be cut
 */
function bestCut(part, eps) {
  let best = null;
  for (let a = 0; a < 3; a++) {
    const vals = [...new Set(Array.from({ length: part.tris.length / 3 }, (_, i) => part.tris[i * 3 + a]))].sort((x, y) => x - y).slice(0, -1);
    const step = Math.max(1, Math.ceil(vals.length / HULLS.cuts));
    for (let k = 0; k < vals.length; k += step) {
      const c = vals[k] + eps, lo = clipSide(part.tris, a, c, true), hi = clipSide(part.tris, a, c, false);
      const el = emptiness(lo), eh = emptiness(hi);
      if (!el || !eh) continue;
      const waste = el.waste + eh.waste;
      if (!best || waste < best.waste) best = { waste, lo, hi };
    }
  }
  return best;
}

/**
 * Splits a concave mesh into several convex hulls (approximate, in the way of V-HACD): the solid is cut again and again
 * along the axis plane that leaves the least empty room inside the halves' hulls, always the part with the most empty room,
 * until every part's hull is at least 95 % filled (or no cut helps) or there are `maxHulls`. A convex mesh stays one hull.
 * Every hull is convex, has outward triangles, lies inside the mesh's own hull (so inside its bounds), has at most
 * `maxCorners` corners, and the hulls together hold every corner of the mesh.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {{maxHulls?: number, maxCorners?: number, index?: ArrayLike<number>}} [o] `maxHulls` 1 to 64 (default 8);
 *   `maxCorners` as for `hullShape`; `index` the triangles over the corners (without it the corners are read three by three,
 *   as a mesh with no index is); the mesh should be closed, it decides how full a hull is
 * @returns {{type: "hulls", hulls: Array<{type: "hull", positions: Float32Array, index: Uint32Array}>}}
 * @throws {CollisionError} for a broken mesh, or "flat" when the mesh has no volume
 */
export function hullsShape(positions, o = {}) {
  const n = check(positions);
  const cap = Math.min(HULLS.max[1], Math.max(HULLS.max[0], Math.round(o.maxHulls) || HULLS.defaultMax));
  const idx = o.index ?? Array.from({ length: n - (n % 3) }, (_, i) => i), tris = [];
  for (let t = 0; t + 2 < idx.length; t += 3) for (let k = 0; k < 3; k++) { const v = idx[t + k] * 3; if (!(v >= 0 && v + 2 < positions.length)) throw new CollisionError("input", "A triangle points to a corner that is not there."); tris.push(positions[v], positions[v + 1], positions[v + 2]); }
  // Outward winding (a mesh wound the other way is turned).
  if (trisVolume(tris) < 0) for (let i = 0; i < tris.length; i += 9) for (let k = 0; k < 3; k++) { const x = tris[i + 3 + k]; tris[i + 3 + k] = tris[i + 6 + k]; tris[i + 6 + k] = x; }
  const root = { tris, volume: Math.abs(trisVolume(tris)) }, e0 = emptiness(root), b = bounds(positions);
  if (!e0) throw new CollisionError("flat", "The mesh is flat (no volume), so it has no convex hulls.");
  const eps = Math.max(...[0, 1, 2].map((a) => b.max[a] - b.min[a])) * 1e-5;
  const parts = [{ part: root, empty: e0.empty, waste: e0.waste, cut: undefined }];
  while (parts.length < cap) {
    // The emptiest part (most wasted room) that a cut clearly helps.
    let pick = null;
    for (const p of parts) {
      if (p.empty <= HULLS.concave) continue;
      if (p.cut === undefined) p.cut = bestCut(p.part, eps);
      if (p.cut && p.cut.waste < p.waste * 0.9 && (!pick || p.waste > pick.waste)) pick = p;
    }
    if (!pick) break;
    const mk = (part) => ({ part, ...emptiness(part), cut: undefined });
    parts.splice(parts.indexOf(pick), 1, mk(pick.cut.lo), mk(pick.cut.hi));
  }
  return { type: "hulls", hulls: parts.map((p) => hullShape(partCorners(p.part.tris), o.maxCorners)) };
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
  if (shape === "hulls") return hullsShape(positions, o);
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
  if (shape.type === "hulls") { // all the hulls in one mesh (to draw them together; the file writer uses them one by one)
    const positions = [], index = [];
    for (const h of shape.hulls) { const base = positions.length / 3; positions.push(...h.positions); for (const i of h.index) index.push(base + i); }
    return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
  }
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
