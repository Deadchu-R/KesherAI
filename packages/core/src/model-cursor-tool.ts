/**
 * A 3D cursor, like Blender's: a point in the world with its own rotation,
 * plus the pure helpers to place it and to move a selection onto it.
 *
 * Library only: plain `{ x, y, z }` arrays, no three.js, no editor state.
 * Every function returns a new value and never mutates its input, so a caller
 * can keep the old cursor around and compare. Coordinates are in world units;
 * the cursor's rotation is in degrees (x, y, z), kept separate from its
 * position: snapping the position never touches the rotation.
 */

/** A point in 3D space, in world units. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** The 3D cursor: where it sits and how it is turned (rotation in degrees). */
export interface CursorState {
  position: Vec3;
  rotation: Vec3;
}

/** A fresh copy of a point, so callers never share one object. */
export function copyVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

/**
 * Make a cursor at `position` (the world origin by default) with `rotation`
 * in degrees (no turn by default). The inputs are copied.
 */
export function createCursor(position: Vec3 = { x: 0, y: 0, z: 0 }, rotation: Vec3 = { x: 0, y: 0, z: 0 }): CursorState {
  return { position: copyVec3(position), rotation: copyVec3(rotation) };
}

/**
 * Put the cursor at `point`, keeping its rotation.
 * @param cursor - The cursor to move.
 * @param point - Where it should go.
 */
export function placeCursor(cursor: CursorState, point: Vec3): CursorState {
  return { position: copyVec3(point), rotation: copyVec3(cursor.rotation) };
}

/**
 * Snap the cursor to the world origin (0, 0, 0), keeping its rotation.
 * @param cursor - The cursor to snap.
 */
export function snapToOrigin(cursor: CursorState): CursorState {
  return { position: { x: 0, y: 0, z: 0 }, rotation: copyVec3(cursor.rotation) };
}

/**
 * The mean (average) of a set of points, or `undefined` when there are none.
 * @param vertices - The points to average.
 */
export function meanOf(vertices: readonly Vec3[]): Vec3 | undefined {
  if (vertices.length === 0) return undefined;
  let x = 0, y = 0, z = 0;
  for (const v of vertices) {
    x += v.x; y += v.y; z += v.z;
  }
  const n = vertices.length;
  return { x: x / n, y: y / n, z: z / n };
}

/**
 * The centre of the bounding box of a set of points: the midpoint between
 * the smallest and largest coordinate on each axis. `undefined` when empty.
 * @param vertices - The points to bound.
 */
export function boundsCentreOf(vertices: readonly Vec3[]): Vec3 | undefined {
  if (vertices.length === 0) return undefined;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of vertices) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
}

/**
 * The vertex nearest to `point` (Euclidean distance), or `undefined` when
 * there are no vertices. On a tie the first one wins.
 * @param vertices - The candidates.
 * @param point - The point to measure from.
 */
export function nearestVertexTo(vertices: readonly Vec3[], point: Vec3): Vec3 | undefined {
  let best: Vec3 | undefined;
  let bestDist = Infinity;
  for (const v of vertices) {
    const d = (v.x - point.x) ** 2 + (v.y - point.y) ** 2 + (v.z - point.z) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

/**
 * Round a point to the nearest multiple of `step` on each axis. A step of 0,
 * negative or not finite leaves the point unchanged.
 * @param point - The point to snap.
 * @param step - The grid spacing.
 */
export function snapPointToGrid(point: Vec3, step: number): Vec3 {
  if (!Number.isFinite(step) || step <= 0) return copyVec3(point);
  return {
    x: Math.round(point.x / step) * step,
    y: Math.round(point.y / step) * step,
    z: Math.round(point.z / step) * step,
  };
}

/**
 * Snap the cursor to the mean of a selection, keeping its rotation. With an
 * empty selection the cursor stays where it is.
 * @param cursor - The cursor to snap.
 * @param vertices - The selected vertices.
 */
export function snapToSelectionMean(cursor: CursorState, vertices: readonly Vec3[]): CursorState {
  const mean = meanOf(vertices);
  return mean ? placeCursor(cursor, mean) : { position: copyVec3(cursor.position), rotation: copyVec3(cursor.rotation) };
}

/**
 * Snap the cursor to the centre of the bounding box of a selection, keeping
 * its rotation. With an empty selection the cursor stays where it is.
 * @param cursor - The cursor to snap.
 * @param vertices - The selected vertices.
 */
export function snapToSelectionBoundsCentre(cursor: CursorState, vertices: readonly Vec3[]): CursorState {
  const centre = boundsCentreOf(vertices);
  return centre ? placeCursor(cursor, centre) : { position: copyVec3(cursor.position), rotation: copyVec3(cursor.rotation) };
}

/**
 * Snap the cursor to the vertex nearest to `from` (its own position by
 * default), keeping its rotation. With no vertices the cursor stays put.
 * @param cursor - The cursor to snap.
 * @param vertices - The candidate vertices.
 * @param from - The point to measure nearness from; defaults to the cursor.
 */
export function snapToNearestVertex(cursor: CursorState, vertices: readonly Vec3[], from: Vec3 = cursor.position): CursorState {
  const nearest = nearestVertexTo(vertices, from);
  return nearest ? placeCursor(cursor, nearest) : { position: copyVec3(cursor.position), rotation: copyVec3(cursor.rotation) };
}

/**
 * Snap the cursor to the nearest grid step on each axis, keeping its
 * rotation. A step of 0, negative or not finite leaves it unchanged.
 * @param cursor - The cursor to snap.
 * @param step - The grid spacing.
 */
export function snapToGrid(cursor: CursorState, step: number): CursorState {
  return { position: snapPointToGrid(cursor.position, step), rotation: copyVec3(cursor.rotation) };
}

/**
 * Turn the cursor to `rotation` (degrees), keeping its position.
 * @param cursor - The cursor to turn.
 * @param rotation - The new rotation, in degrees.
 */
export function setCursorRotation(cursor: CursorState, rotation: Vec3): CursorState {
  return { position: copyVec3(cursor.position), rotation: copyVec3(rotation) };
}

/**
 * Move a selection so its bounding-box centre lands on the cursor: every
 * vertex is shifted by the same amount, so the shape is unchanged. An empty
 * selection stays empty; a single vertex lands exactly on the cursor.
 * @param vertices - The selected vertices.
 * @param cursor - The cursor to move the selection onto.
 */
export function moveSelectionToCursor(vertices: readonly Vec3[], cursor: CursorState): Vec3[] {
  const centre = boundsCentreOf(vertices);
  if (!centre) return [];
  const dx = cursor.position.x - centre.x;
  const dy = cursor.position.y - centre.y;
  const dz = cursor.position.z - centre.z;
  return vertices.map((v) => ({ x: v.x + dx, y: v.y + dy, z: v.z + dz }));
}
