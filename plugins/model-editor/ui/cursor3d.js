// 3D cursor (Blender style): place it from a ray hit, snap it, move a selection to it or it to a selection.
// Pure functions on plain arrays: a point is [x, y, z]; positions is a flat [x,y,z,...] array (Float32Array ok);
// index is a flat triangle list (3 numbers per triangle). Nothing here changes its input.

/** Snap kinds, in priority order when several are in range. */
export const SNAP_KINDS = ["vertex", "edge", "face", "grid"];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const vert = (p, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

/**
 * Closest triangle hit of a ray (Moeller-Trumbore, both sides of a triangle count).
 * @param {ArrayLike<number>} positions flat vertex positions
 * @param {ArrayLike<number>} index flat triangle indices
 * @param {number[]} origin ray start
 * @param {number[]} dir ray direction (need not be unit length)
 * @returns {{point:number[], t:number, face:number, normal:number[]}|null} t is in units of dir
 */
export function rayHit(positions, index, origin, dir) {
  let best = null;
  for (let f = 0; f * 3 + 2 < index.length; f++) {
    const a = vert(positions, index[f * 3]), b = vert(positions, index[f * 3 + 1]), c = vert(positions, index[f * 3 + 2]);
    const e1 = sub(b, a), e2 = sub(c, a);
    const h = cross(dir, e2);
    const det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(origin, a);
    const u = dot(s, h) / det;
    if (u < 0 || u > 1) continue;
    const q = cross(s, e1);
    const v = dot(dir, q) / det;
    if (v < 0 || u + v > 1) continue;
    const t = dot(e2, q) / det;
    if (t < 1e-9 || (best && t >= best.t)) continue;
    const n = cross(e1, e2);
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    best = { point: [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t], t, face: f, normal: [n[0] / len, n[1] / len, n[2] / len] };
  }
  return best;
}

/** Place the cursor where the ray first hits the mesh. Returns the point, or null on a miss. */
export function placeFromRay(positions, index, origin, dir) {
  const hit = rayHit(positions, index, origin, dir);
  return hit ? hit.point : null;
}

/** All snap candidates of one kind: [{kind, point}]. Edges are unique (shared edges once). */
export function snapCandidates(positions, index, kind) {
  const out = [];
  if (kind === "vertex") {
    const used = new Set(Array.from(index));
    for (const i of used) out.push({ kind, point: vert(positions, i) });
  } else if (kind === "edge") {
    const seen = new Set();
    for (let f = 0; f * 3 + 2 < index.length; f++) {
      for (let k = 0; k < 3; k++) {
        const i = index[f * 3 + k], j = index[f * 3 + (k + 1) % 3];
        const key = Math.min(i, j) + "_" + Math.max(i, j);
        if (seen.has(key)) continue;
        seen.add(key);
        const a = vert(positions, i), b = vert(positions, j);
        out.push({ kind, point: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2] });
      }
    }
  } else if (kind === "face") {
    for (let f = 0; f * 3 + 2 < index.length; f++) {
      const a = vert(positions, index[f * 3]), b = vert(positions, index[f * 3 + 1]), c = vert(positions, index[f * 3 + 2]);
      out.push({ kind, point: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3] });
    }
  }
  return out;
}

/**
 * Snap a point to the nearest vertex, edge midpoint, face centre (triangle centroid) or grid step.
 * @param {number[]} point the point to snap
 * @param {ArrayLike<number>} positions flat vertex positions
 * @param {ArrayLike<number>} index flat triangle indices
 * @param {{kinds?:string[], maxDist?:number, grid?:number}} [opts] kinds default to all of SNAP_KINDS; maxDist default 0.1;
 *   grid is the step (0 or missing: no grid snap). Only candidates within maxDist count; the closest wins, ties go to the earlier kind.
 * @returns {{kind:string, point:number[]}|null} null when nothing is in range
 */
export function snapPoint(point, positions, index, opts = {}) {
  const kinds = opts.kinds || SNAP_KINDS;
  const maxDist = opts.maxDist ?? 0.1;
  let best = null, bestD = Infinity;
  const consider = (kind, p) => {
    const d = dist(point, p);
    if (d <= maxDist && d < bestD - 1e-12) { best = { kind, point: p }; bestD = d; }
  };
  for (const kind of SNAP_KINDS) {
    if (!kinds.includes(kind)) continue;
    if (kind === "grid") {
      const g = opts.grid;
      if (g > 0) consider(kind, point.map((v) => Math.round(v / g) * g));
    } else {
      for (const c of snapCandidates(positions, index, kind)) consider(kind, c.point);
    }
  }
  return best;
}

/** Ray hit, then snap the hit point (falls back to the raw hit). Null on a miss. */
export function placeSnapped(positions, index, origin, dir, opts) {
  const p = placeFromRay(positions, index, origin, dir);
  if (!p) return null;
  const s = snapPoint(p, positions, index, opts);
  return s ? s.point : p;
}

/**
 * Cursor to selection: the centre of the selected vertices' bounding box ("bounds", default) or their mean ("median").
 * @param {ArrayLike<number>} positions flat vertex positions
 * @param {number[]} selected vertex indices
 * @returns {number[]|null} null for an empty selection
 */
export function cursorToSelection(positions, selected, mode = "bounds") {
  if (!selected.length) return null;
  if (mode === "median") {
    const s = [0, 0, 0];
    for (const i of selected) { const v = vert(positions, i); s[0] += v[0]; s[1] += v[1]; s[2] += v[2]; }
    return s.map((x) => x / selected.length);
  }
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of selected) {
    const v = vert(positions, i);
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v[k]); hi[k] = Math.max(hi[k], v[k]); }
  }
  return [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
}

/**
 * Selection to cursor: a new positions array where the selection is moved so its centre sits on the cursor.
 * Set keepOffset false to put every selected vertex on the cursor itself.
 * @returns {Float32Array} a copy; the input is not changed
 */
export function selectionToCursor(positions, selected, cursor, { mode = "bounds", keepOffset = true } = {}) {
  const out = Float32Array.from(positions);
  const c = cursorToSelection(positions, selected, mode);
  if (!c) return out;
  for (const i of new Set(selected)) {
    for (let k = 0; k < 3; k++) out[i * 3 + k] = keepOffset ? positions[i * 3 + k] + cursor[k] - c[k] : cursor[k];
  }
  return out;
}
