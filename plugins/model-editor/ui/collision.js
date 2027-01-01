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

/** Hulls from `hullsShape`: the default and the hard cap of how many. */
const HULLS = { default: 8, max: 32 };

/** The signed volume of a triangle soup (9 numbers per triangle). */
function soupVolume(s) {
  let v = 0;
  for (let t = 0; t + 8 < s.length; t += 9) {
    v += (s[t] * (s[t + 4] * s[t + 8] - s[t + 5] * s[t + 7]) - s[t + 1] * (s[t + 3] * s[t + 8] - s[t + 5] * s[t + 6]) + s[t + 2] * (s[t + 3] * s[t + 7] - s[t + 4] * s[t + 6])) / 6;
  }
  return v;
}

/**
 * The part of a triangle soup on one side of a plane, closed again: triangles are cut at the plane, and the cut is capped
 * by a fan of triangles (so the volume of the part stays right, and the part can be cut again). `side` 1 keeps
 * dot(n, p) > d, -1 keeps the rest; a triangle lying in the plane goes to the -1 side.
 */
function clipSoup(soup, n, d, side) {
  const out = [], rim = [], f = [0, 0, 0], P = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const inside = (x) => (side > 0 ? x > 0 : x <= 0);
  for (let t = 0; t + 8 < soup.length; t += 9) {
    for (let k = 0; k < 3; k++) { P[k][0] = soup[t + k * 3]; P[k][1] = soup[t + k * 3 + 1]; P[k][2] = soup[t + k * 3 + 2]; f[k] = n[0] * P[k][0] + n[1] * P[k][1] + n[2] * P[k][2] - d; }
    const poly = [];
    let exit = null, entry = null;
    for (let k = 0; k < 3; k++) {
      const u = P[k], v = P[(k + 1) % 3], fu = f[k], fv = f[(k + 1) % 3], iu = inside(fu), iv = inside(fv);
      if (iu) poly.push(u);
      if (iu !== iv) {
        const r = fu / (fu - fv), x = [u[0] + (v[0] - u[0]) * r, u[1] + (v[1] - u[1]) * r, u[2] + (v[2] - u[2]) * r];
        poly.push(x);
        if (iu) exit = x; else entry = x;
      }
    }
    if (poly.length < 3) continue;
    for (let k = 1; k + 1 < poly.length; k++) out.push(...poly[0], ...poly[k], ...poly[k + 1]);
    if (exit && entry) rim.push(exit, entry);
  }
  // The cap: each rim edge a -> b closes with the triangle (b, a, c), c being one rim point.
  for (let e = 2; e < rim.length; e += 2) out.push(...rim[e + 1], ...rim[e], ...rim[0]);
  return out;
}

/** The corners of a soup, thinned when there are many (the hull of the result is nearly the hull of all of them). */
function soupCorners(soup) {
  const pts = Float32Array.from(soup);
  return pts.length / 3 > EXACT_BELOW ? extremes(pts, 128) : pts;
}

/** A soup part with its volume and its concavity (volume of its convex hull minus its own volume). */
function measurePart(soup) {
  const vol = soupVolume(soup), h = soup.length >= 12 ? convexHull(soupCorners(soup)) : null;
  return { soup, vol, conc: h ? Math.max(0, Math.abs(meshVolume(h.positions, h.index)) - Math.max(vol, 0)) : 0 };
}

/**
 * An approximate convex decomposition: a concave mesh is split into up to `o.maxHulls` convex hulls. The piece that is
 * most concave (its hull's volume minus its own) is cut by the plane, among the three axis-aligned and the three principal
 * planes at a few positions, that leaves the least concavity in the two halves; this repeats until every piece's
 * concavity is under `o.threshold` (a share of the whole mesh's volume, default 0.02), no cut helps, or the cap is hit.
 * Each piece gets `hullShape` (so `o.maxCorners` limits its corners). The mesh should be closed for the volumes to mean
 * anything; a mesh that is already convex gives one hull. Pure and deterministic. Time: a 50 000-triangle mesh takes a
 * few seconds (big pieces are measured on their farthest 128 directions, and only the axis planes at five positions
 * are tried for them); small meshes take milliseconds.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {ArrayLike<number> | null} [indices] three per triangle (null: every three corners are a triangle)
 * @param {{maxHulls?: number, threshold?: number, maxCorners?: number}} [o] `maxHulls`: default 8, at most 32
 * @returns {{type: "hulls", hulls: {type: "hull", positions: Float32Array, index: Uint32Array}[]}}
 * @throws {CollisionError} for a broken mesh, or "flat" when the mesh has no volume
 */
export function hullsShape(positions, indices, o = {}) {
  const n = check(positions);
  const idx = indices ?? Array.from({ length: n - (n % 3) }, (_, i) => i);
  if (idx.length < 3) throw new CollisionError("input", "The mesh has no triangles.");
  let soup = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    for (const k of [0, 1, 2]) {
      const i = idx[t + k];
      if (!Number.isInteger(i) || i < 0 || i >= n) throw new CollisionError("input", "The mesh has a triangle with a corner that does not exist.");
    }
    for (const i of [idx[t], idx[t + 1], idx[t + 2]]) soup.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }
  if (soupVolume(soup) < 0) for (let t = 0; t + 8 < soup.length; t += 9) for (let k = 0; k < 3; k++) { const a = soup[t + 3 + k]; soup[t + 3 + k] = soup[t + 6 + k]; soup[t + 6 + k] = a; }
  const cap = Math.min(HULLS.max, Math.max(1, Math.round(o.maxHulls ?? HULLS.default) || HULLS.default));
  const total = soupVolume(soup), limit = (Number.isFinite(o.threshold) ? o.threshold : 0.02) * Math.abs(total);
  const big = soup.length / 9 > 5000;
  const parts = [measurePart(soup)];
  while (parts.length < cap) {
    let at = 0;
    for (let i = 1; i < parts.length; i++) if (parts[i].conc > parts[at].conc) at = i;
    const part = parts[at];
    if (part.conc <= limit || part.conc <= 0) break;
    const corners = soupCorners(part.soup), m = corners.length / 3;
    const normals = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    if (!big && m >= 4) normals.push(...principalAxes(corners, m));
    let best = null;
    for (const nr of normals) {
      const proj = [];
      for (let i = 0; i < m; i++) proj.push(corners[i * 3] * nr[0] + corners[i * 3 + 1] * nr[1] + corners[i * 3 + 2] * nr[2]);
      const uniq = [...new Set(proj.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b).slice(1, -1); // the two ends cut nothing
      const k = big ? 5 : 15, ds = uniq.length <= k ? uniq : Array.from({ length: k }, (_, j) => uniq[Math.floor(((j + 0.5) * uniq.length) / k)]);
      for (const d of ds) {
        const a = measurePart(clipSoup(part.soup, nr, d, 1)), b = measurePart(clipSoup(part.soup, nr, d, -1));
        if (a.soup.length < 36 || b.soup.length < 36 || a.vol <= 0 || b.vol <= 0) continue;
        const score = a.conc + b.conc;
        if (!best || score < best.score - 1e-12) best = { score, a, b };
      }
    }
    if (!best || best.score >= part.conc - 1e-9 * Math.abs(total)) break;
    parts.splice(at, 1, best.a, best.b);
  }
  const hulls = [];
  for (const p of parts) {
    try { const h = hullShape(Float32Array.from(p.soup), o.maxCorners); hulls.push(h); } catch (e) { if (!(e instanceof CollisionError) || e.code !== "flat") throw e; }
  }
  if (!hulls.length) throw new CollisionError("flat", "The mesh is flat (no volume), so it has no convex hulls.");
  return { type: "hulls", hulls };
}

/**
 * Makes the collision shape of a mesh.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {string} [shape] one of SHAPES; "auto" picks the box, sphere or capsule with the least volume when it is within
 *   a third of the hull's volume (the engine's cheapest tests), else the hull; a flat mesh gets a box
 * @param {{maxCorners?: number, index?: ArrayLike<number>, maxHulls?: number}} [o] `maxCorners`: the hull's most corners;
 *   for "hulls", `index` (the triangles) and `maxHulls`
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
  if (shape === "hulls") return hullsShape(positions, o.index ?? null, o);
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
  if (shape.type === "hulls") {
    const ps = [], ix = [];
    for (const h of shape.hulls) { const base = ps.length / 3; ps.push(...h.positions); for (const i of h.index) ix.push(base + i); }
    return { positions: Float32Array.from(ps), index: Uint32Array.from(ix) };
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
  const shape = /oriented|\bobb\b|מסובב/.test(w) ? "obb" : /capsule|קפסולה/.test(w) ? "capsule" : /sphere|ball|כדור/.test(w) ? "sphere" : /several|multiple|decompos|compound|כמה קמור|פירוק/.test(w) ? "hulls" : /convex|hull|קמור|ucx/.test(w) ? "hull" : /\bbox\b|cube|קופס|קובי|ubx/.test(w) ? "box" : "auto";
  const engine = /unreal|\bue[45]?\b|ucx|ubx|אנריל/.test(w) ? "unreal" : /unity|יוניטי/.test(w) ? "unity" : /godot|גודו/.test(w) ? "godot" : "generic";
  return { shape, engine };
}
