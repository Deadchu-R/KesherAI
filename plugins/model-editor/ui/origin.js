// The 3D editor's object origin tools (Blender's "Set Origin", Max's "Affect Pivot Only", Maya's "Center Pivot") as pure
// logic (no three.js, no DOM): where a part's origin (pivot) should go, and the corners moved so the shape stays in the
// same place in the world once the part's position is moved by the same amount. The origin is where the part turns
// and scales from and what "position" means (a chair's origin at the bottom of its legs puts it on the floor at y = 0).
// The tests (packages/core/src/model-origin.test.ts) run this same file.

/** The places an origin can go: the middle of the box, the middle of its bottom or top face, the average of the corners, or the parent's own origin. */
export const MODES = ["center", "bottom", "top", "mass", "world"];

/**
 * The box around corners.
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @returns {{min: number[], max: number[]} | null} null for no corners
 */
export function bounds(positions) {
  const n = Math.floor(positions.length / 3);
  if (!n) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const v = positions[i * 3 + a];
    if (!Number.isFinite(v)) return null; // a damaged mesh is left alone
    if (v < min[a]) min[a] = v;
    if (v > max[a]) max[a] = v;
  }
  return { min, max };
}

/**
 * Where the new origin goes, in the part's own coordinates.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {string} mode one of MODES: "center" (middle of the box), "bottom" / "top" (middle of the lowest / highest
 *   face, y up), "mass" (average of the corners that triangles use), "world" (the point of `world`)
 * @param {{world?: number[], index?: ArrayLike<number> | null}} [o] `world`: the parent's origin as the part sees it
 *   (needed for "world"); `index`: the triangles, so that unused corners do not pull the average
 * @returns {number[] | null} x, y, z, or null when the mode is unknown, a needed point is missing or the mesh is empty
 */
export function originPoint(positions, mode, o = {}) {
  const b = bounds(positions);
  if (!b) return null;
  const mid = (a) => (b.min[a] + b.max[a]) / 2;
  switch (mode) {
    case "center": return [mid(0), mid(1), mid(2)];
    case "bottom": return [mid(0), b.min[1], mid(2)];
    case "top": return [mid(0), b.max[1], mid(2)];
    case "mass": {
      const sum = [0, 0, 0];
      let n = 0;
      const add = (i) => { for (let a = 0; a < 3; a++) sum[a] += positions[i * 3 + a]; n++; };
      if (o.index?.length) { const seen = new Set(); for (const i of o.index) if (!seen.has(i) && i * 3 + 2 < positions.length) { seen.add(i); add(i); } }
      else for (let i = 0; i < positions.length / 3; i++) add(i);
      return n ? sum.map((s) => s / n) : null;
    }
    case "world": return o.world?.length === 3 && o.world.every(Number.isFinite) ? [...o.world] : null;
    default: return null;
  }
}

/**
 * The corners as seen from a new origin: each moves by minus `point`. The part's position must then move by `point`
 * (turned and scaled by the part's own matrix) for the shape not to move; the editor does that.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {number[]} point the new origin, in the part's own coordinates
 * @returns {Float32Array} a new array (the input is not changed)
 */
export function recentre(positions, point) {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i++) out[i] = positions[i] - point[i % 3];
  return out;
}

/** Whether the point is already (within a millionth of the part's size) at the origin, so there is nothing to do. */
export function isAtOrigin(positions, point) {
  const b = bounds(positions);
  if (!b) return true;
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2], 1e-9);
  return point.every((v) => Math.abs(v) <= size * 1e-6);
}

/**
 * The origin a sentence asks for ("origin to the bottom", "pivot at the center", "שים את הציר בתחתית"), or null when it
 * is not about the origin. Hebrew and English.
 * @param {string} words
 * @returns {string | null} one of MODES
 */
export function originFromWords(words) {
  const w = String(words).toLowerCase();
  if (!/origin|pivot|anchor|ציר|נקודת ייחוס|נקודת העיגון|עוגן/.test(w)) return null;
  if (/bottom|base|floor|feet|foot|ground|תחתית|תחתי|בסיס|רצפה|קרקע/.test(w)) return "bottom";
  if (/\btop\b|upper|ceiling|עליון|למעלה|ראש|תקרה/.test(w)) return "top";
  if (/world|scene|zero|אפס|עולם|סצנה/.test(w)) return "world";
  if (/mass|median|average|ממוצע|מסה/.test(w)) return "mass";
  if (/cent(er|re)|middle|מרכז|אמצע/.test(w)) return "center";
  return null;
}

/** A mode from anything (a model's JSON): the mode when it is one of MODES, else null. */
export const cleanMode = (m) => (MODES.includes(m) ? m : null);
