// The 3D cursor (Blender's): a point in space that a tap puts on the surface, snapped to a corner, an edge middle or a face
// middle, to the world origin or to the selection's centre; "selection to cursor" is the move that brings the selection there.
// Pure functions on plain arrays (no three.js); positions are x,y,z per corner, all in one space (the editor gives world space).
import { bounds, nearestFace, nearestVertex } from "./origin.js";

/** The ways to put the cursor. "surface" keeps the tapped point as it is. */
export const SNAPS = ["surface", "vertex", "edge", "face", "world", "selection"];

/** A snap kind from anything: the kind when it is one of SNAPS, else null. */
export const cleanSnap = (s) => (SNAPS.includes(s) ? s : null);

const finite = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const corner = (index, t, k) => (index?.length ? index[t * 3 + k] : t * 3 + k);
const at = (pos, i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** The triangle's three corners as points, or null when one is missing. */
function triangle(positions, index, t) {
  if (!Number.isInteger(t) || t < 0) return null;
  const pts = [0, 1, 2].map((k) => corner(index, t, k)).map((i) => (i >= 0 && i * 3 + 2 < positions.length ? at(positions, i) : null));
  return pts.every(Boolean) ? pts : null;
}

/**
 * The point the cursor goes to.
 *
 * @param {ArrayLike<number>} positions the part's corners
 * @param {ArrayLike<number> | null} index triangle corners (none: every three)
 * @param {string} snap one of SNAPS
 * @param {number[] | null} point the tapped point (not needed for "world" and "selection")
 * @param {{tri?: number, world?: number[], selection?: ArrayLike<number>}} [o] tri: the tapped triangle; world: the world origin
 *   in the same space (default 0,0,0); selection: the selected corners (default: `positions`)
 * @returns {number[] | null} x, y, z, or null when it cannot be worked out
 */
export function placeCursor(positions, index, snap, point, o = {}) {
  if (snap === "world") return finite(o.world) ? o.world.slice() : [0, 0, 0];
  if (snap === "selection") { const b = bounds(o.selection ?? positions); return b ? b.min.map((v, a) => (v + b.max[a]) / 2) : null; }
  if (!finite(point)) return null;
  if (snap === "surface") return point.slice();
  if (snap === "vertex") { const v = nearestVertex(positions, point, { tri: o.tri, index }); return v < 0 ? null : at(positions, v); }
  if (snap !== "face" && snap !== "edge") return null;
  const t = Number.isInteger(o.tri) ? o.tri : nearestFace(positions, index, point);
  const tri = triangle(positions, index, t);
  if (!tri) return null;
  if (snap === "face") return [0, 1, 2].map((a) => (tri[0][a] + tri[1][a] + tri[2][a]) / 3);
  const mids = [[0, 1], [1, 2], [2, 0]].map(([i, j]) => [0, 1, 2].map((a) => (tri[i][a] + tri[j][a]) / 2));
  return mids.reduce((best, m) => (d2(m, point) < d2(best, point) ? m : best));
}

/**
 * "Selection to cursor": the move that takes the selection's centre onto the cursor.
 *
 * @param {ArrayLike<number>} selection the selected corners
 * @param {number[]} cursor x, y, z
 * @returns {number[] | null} the offset to add to every corner, or null
 */
export function selectionToCursor(selection, cursor) {
  const c = placeCursor(selection, null, "selection", null);
  return c && finite(cursor) ? cursor.map((v, a) => v - c[a]) : null;
}
