// The 3D editor's 3D cursor (Blender's cursor) as pure logic (no three.js, no DOM): a point in the scene that is placed by a
// click (or a long-press on a phone) on a surface hit, snapped to a corner or to the middle of the selection, reset to the
// world origin, kept in the project file, and used as the place an object's origin can go (origin.js, mode "cursor").
// The tests (plugins/model-editor/ui/cursor3d.test.js) run this same file.

/** Where the cursor is when none was placed: the world origin. */
export const CURSOR_HOME = Object.freeze([0, 0, 0]);

/** The key the cursor has in the project file. */
export const CURSOR_KEY = "cursor3d";

/** How long a finger must stay down (ms) and how far it may wander (px) for a long-press to place the cursor. */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP = 10;

/** A cursor from anything (the project file's JSON): three finite numbers as a new array, else null. */
export function cleanCursor(v) {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? [v[0], v[1], v[2]] : null;
}

/** The cursor after a click on a surface: the hit point; the old cursor when the hit is not a point. */
export function placeAt(cursor, point) {
  return cleanCursor(point) ?? cleanCursor(cursor) ?? [...CURSOR_HOME];
}

/** The cursor back at the world origin (always a new array). */
export function resetCursor() {
  return [...CURSOR_HOME];
}

/**
 * The corner nearest to a point, as the cursor's new place (Blender: Cursor to Selected, with snapping).
 * @param {ArrayLike<number>} positions x,y,z per corner, in scene coordinates
 * @param {number[]} point where the click landed, same space
 * @returns {number[] | null} the corner's place, or null when there is no corner or the point is bad
 */
export function snapToVertex(positions, point) {
  const p = cleanCursor(point);
  if (!p) return null;
  let best = -1, bd = Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const d = (positions[i] - p[0]) ** 2 + (positions[i + 1] - p[1]) ** 2 + (positions[i + 2] - p[2]) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best < 0 ? null : [positions[best], positions[best + 1], positions[best + 2]];
}

/**
 * The middle of the box around the selected corners (the cursor snapped to the selection's center).
 * @param {ArrayLike<number>} positions x,y,z per corner, in scene coordinates
 * @returns {number[] | null} null when there are no corners or one is not a number
 */
export function selectionCenter(positions) {
  const n = Math.floor(positions.length / 3);
  if (!n) return null;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const v = positions[i * 3 + a];
    if (!Number.isFinite(v)) return null;
    if (v < lo[a]) lo[a] = v;
    if (v > hi[a]) hi[a] = v;
  }
  return [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2);
}

/** The cursor as it is saved in the project file (null when it is at home: nothing to keep). */
export function cursorToJson(cursor) {
  const c = cleanCursor(cursor);
  return c && c.some((v) => v !== 0) ? c : null;
}

/** The cursor from a project file's object (the home place when there is none or it is damaged). */
export function cursorFromJson(doc) {
  return cleanCursor(doc?.[CURSOR_KEY]) ?? [...CURSOR_HOME];
}

/**
 * A long-press detector for touch: feed it the pointer events; `due(now)` says whether the press has lasted long enough
 * without wandering. One press fires once. A second finger or a drag cancels it (so orbit and pinch keep working).
 * @param {{ms?: number, slop?: number}} [o]
 */
export function longPress(o = {}) {
  const ms = o.ms ?? LONG_PRESS_MS, slop = o.slop ?? LONG_PRESS_SLOP;
  let at = null, fired = false;
  return {
    down(x, y, now) { at = { x, y, t: now }; fired = false; },
    move(x, y) { if (at && Math.hypot(x - at.x, y - at.y) > slop) at = null; },
    cancel() { at = null; },
    up() { at = null; },
    /** True once (when the press has lasted `ms`); its place is then in `place()`. */
    due(now) { if (at && !fired && now - at.t >= ms) { fired = true; return true; } return false; },
    place() { return at ? [at.x, at.y] : null; },
  };
}
