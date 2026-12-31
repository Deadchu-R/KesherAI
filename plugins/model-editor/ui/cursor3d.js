// The 3D editor's 3D cursor (Blender's 3D cursor) as pure logic (no three.js, no DOM): one point that is the pivot
// for turns and scaling and the place new objects go. The tests (packages/core/src/model-cursor3d.test.ts) run this file.
// Every function returns a new value and never changes its inputs.

/** A point is exactly three finite numbers (x, y, z). Bad values are refused, never guessed. */
const isPoint = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

/**
 * A new cursor at `point`, or at the origin (0, 0, 0) when no point is given.
 * @param {number[]} [point] x, y, z
 * @returns {{position: number[]} | null} the cursor, or null when a point was given but is not three finite numbers
 */
export function createCursor(point) {
  if (point === undefined) return { position: [0, 0, 0] };
  return isPoint(point) ? { position: [...point] } : null;
}

/**
 * The cursor moved to `point`.
 * @param {{position: number[]}} cursor the cursor to move (not changed)
 * @param {number[]} point x, y, z
 * @returns {{position: number[]} | null} a new cursor, or null when `point` is not three finite numbers
 */
export function moveCursor(cursor, point) {
  return isPoint(point) ? { position: [...point] } : null;
}

/** A fresh cursor at the origin, whatever the old one was. */
export const resetCursor = () => ({ position: [0, 0, 0] });

/**
 * The point rounded to the nearest multiple of `step` on every axis.
 * @param {number[]} point x, y, z
 * @param {number} step the grid size (a positive finite number)
 * @returns {number[] | null} the snapped point, or null for a bad point or step
 */
export function snapToGrid(point, step) {
  if (!isPoint(point) || !Number.isFinite(step) || step <= 0) return null;
  return point.map((v) => {
    const r = Math.round(v / step) * step;
    return r === 0 ? 0 : r; // no -0
  });
}

/**
 * The middle of the given points (the snap to the centre of a selection).
 * @param {number[][]} points x, y, z per point
 * @returns {number[] | null} the average point, or null for an empty list or any bad point
 */
export function centreOf(points) {
  if (!Array.isArray(points) || !points.length || !points.every(isPoint)) return null;
  const sum = [0, 0, 0];
  for (const p of points) for (let a = 0; a < 3; a++) sum[a] += p[a];
  return sum.map((s) => s / points.length);
}

/**
 * The vertex nearest to `point` (the snap to a vertex), as a point.
 * @param {number[]} point x, y, z
 * @param {ArrayLike<number>} positions x, y, z per vertex
 * @returns {number[] | null} the nearest vertex, or null for a bad point or no usable vertex
 */
export function nearestVertexPoint(point, positions) {
  if (!isPoint(point)) return null;
  const n = Math.floor(positions.length / 3);
  let best = null, bd = Infinity;
  for (let i = 0; i < n; i++) {
    const v = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    if (!v.every(Number.isFinite)) continue;
    const d = v.reduce((s, x, a) => s + (x - point[a]) ** 2, 0);
    if (d < bd) { bd = d; best = v; }
  }
  return best;
}

/**
 * The points turned by `angle` radians around `axis` ("x", "y" or "z"), about the cursor's position.
 * @param {{position: number[]}} cursor the pivot (not changed)
 * @param {ArrayLike<number>} positions x, y, z per point (not changed)
 * @param {"x" | "y" | "z"} axis
 * @param {number} angle radians
 * @returns {Float32Array | null} a new array, or null for a bad cursor, axis, angle or any non-finite point
 */
export function rotateAround(cursor, positions, axis, angle) {
  const c = cursor?.position;
  if (!isPoint(c) || !["x", "y", "z"].includes(axis) || !Number.isFinite(angle)) return null;
  const out = new Float32Array(positions.length);
  const k = axis === "x" ? [1, 0, 0] : axis === "y" ? [0, 1, 0] : [0, 0, 1];
  const cos = Math.cos(angle), sin = Math.sin(angle);
  for (let i = 0; i < positions.length; i += 3) {
    const v = [positions[i] - c[0], positions[i + 1] - c[1], positions[i + 2] - c[2]];
    if (!v.every(Number.isFinite)) return null;
    const dot = v.reduce((s, x, a) => s + x * k[a], 0);
    const cross = [
      k[1] * v[2] - k[2] * v[1],
      k[2] * v[0] - k[0] * v[2],
      k[0] * v[1] - k[1] * v[0],
    ];
    for (let a = 0; a < 3; a++) out[i + a] = c[a] + v[a] * cos + cross[a] * sin + k[a] * dot * (1 - cos);
  }
  return out;
}

/**
 * The points scaled by `factor` about the cursor's position (the cursor itself stays put).
 * @param {{position: number[]}} cursor the pivot (not changed)
 * @param {ArrayLike<number>} positions x, y, z per point (not changed)
 * @param {number} factor a positive finite number
 * @returns {Float32Array | null} a new array, or null for a bad cursor, factor or any non-finite point
 */
export function scaleAround(cursor, positions, factor) {
  const c = cursor?.position;
  if (!isPoint(c) || !Number.isFinite(factor) || factor <= 0) return null;
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i + a];
      if (!Number.isFinite(v)) return null;
      out[i + a] = c[a] + (v - c[a]) * factor;
    }
  }
  return out;
}

/**
 * The cursor as plain JSON (a copy, so the saved value cannot change the cursor).
 * @param {{position: number[]}} cursor
 * @returns {{position: number[]} | null} null when the cursor is not a valid point
 */
export function cursorToJSON(cursor) {
  return isPoint(cursor?.position) ? { position: [...cursor.position] } : null;
}

/**
 * A cursor from plain JSON. Only `{position: [x, y, z]}` with three finite numbers is accepted; anything else
 * (a string, a missing or extra-length array, NaN, Infinity, a number where a point belongs) is refused.
 * @param {unknown} data
 * @returns {{position: number[]} | null}
 */
export function cursorFromJSON(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return isPoint(data.position) ? { position: [...data.position] } : null;
}
