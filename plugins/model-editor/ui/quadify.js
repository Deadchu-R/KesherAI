// Tris to Quads (Blender's tool of that name): join pairs of triangles that share an edge into quads, when the two
// triangles are nearly flat together and the quad is close to a rectangle. Pure: no three.js, no DOM.
// The result has the shape import-model.js keeps on `geometry.userData.polygons` (`sizes`, `corners`).

/** The default limit for the angle between the two face normals, in degrees (Blender's default). */
export const DEFAULT_MAX_ANGLE = 40;

const WELD = 1e5;
const SAME = 1e-4;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);

/**
 * Join pairs of triangles into quads.
 * @param {{ positions: ArrayLike<number>, index: ArrayLike<number>, uv?: ArrayLike<number>, normals?: ArrayLike<number> }} mesh
 *   Indexed triangles. Corners at the same place may be separate vertices (a uv seam or a hard edge splits them).
 * @param {{ maxAngle?: number }} [opts] `maxAngle`: the largest angle between the two face normals, in degrees (default 40).
 * @returns {{ polygons: { sizes: Uint16Array, corners: Uint32Array }, joined: number }} every face (quads, then the
 *   triangles left over, in the order of their first triangle) and how many pairs were joined.
 */
export function quadify(mesh, opts = {}) {
  const { positions, index, uv, normals } = mesh;
  const maxAngle = Number.isFinite(opts.maxAngle) ? opts.maxAngle : DEFAULT_MAX_ANGLE;
  const cosLimit = Math.cos((maxAngle * Math.PI) / 180);
  const triCount = Math.floor(index.length / 3);
  const P = (v) => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];

  // Vertices at the same place share a key, so a seam does not hide the neighbour.
  const keyOf = new Map();
  const weld = (v) => {
    const k = `${Math.round(positions[v * 3] * WELD)},${Math.round(positions[v * 3 + 1] * WELD)},${Math.round(positions[v * 3 + 2] * WELD)}`;
    let id = keyOf.get(k);
    if (id === undefined) { id = keyOf.size; keyOf.set(k, id); }
    return id;
  };
  const w = new Uint32Array(positions.length / 3);
  for (let v = 0; v < w.length; v++) w[v] = weld(v);

  const normalOf = (t) => {
    const a = P(index[t * 3]), b = P(index[t * 3 + 1]), c = P(index[t * 3 + 2]);
    const n = cross(sub(b, a), sub(c, a));
    const l = len(n);
    return l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : null;
  };
  const tn = [];
  for (let t = 0; t < triCount; t++) tn.push(normalOf(t));

  // Every edge with the triangles on it.
  const edges = new Map();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const a = w[index[t * 3 + k]], b = w[index[t * 3 + (k + 1) % 3]];
      if (a === b) continue;
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const list = edges.get(key);
      if (list) list.push({ t, k }); else edges.set(key, [{ t, k }]);
    }
  }

  const differs = (arr, size, a, b) => {
    if (!arr) return false;
    for (let i = 0; i < size; i++) if (Math.abs(arr[a * size + i] - arr[b * size + i]) > SAME) return true;
    return false;
  };

  const candidates = [];
  for (const list of edges.values()) {
    if (list.length !== 2) continue;
    const [e1, e2] = list;
    const t1 = e1.t, t2 = e2.t;
    if (t1 === t2 || !tn[t1] || !tn[t2]) continue;
    // t1 = (p, q, r) with the edge p->q; t2 runs the edge the other way: (q, p, s).
    const p = index[t1 * 3 + e1.k], q = index[t1 * 3 + (e1.k + 1) % 3], r = index[t1 * 3 + (e1.k + 2) % 3];
    const q2 = index[t2 * 3 + e2.k], p2 = index[t2 * 3 + (e2.k + 1) % 3], s = index[t2 * 3 + (e2.k + 2) % 3];
    if (w[p] !== w[p2] || w[q] !== w[q2]) continue; // the same direction: the two faces disagree on the winding
    if (differs(uv, 2, p, p2) || differs(uv, 2, q, q2) || differs(normals, 3, p, p2) || differs(normals, 3, q, q2)) continue; // seam or hard edge
    const cosA = dot(tn[t1], tn[t2]);
    if (cosA < cosLimit) continue;
    const quad = [p, s, q, r];
    const shape = shapeScore(quad.map(P), tn[t1], tn[t2]);
    if (shape === null) continue;
    candidates.push({ t1, t2, quad, score: Math.acos(Math.min(1, cosA)) + shape });
  }
  candidates.sort((a, b) => a.score - b.score || a.t1 - b.t1 || a.t2 - b.t2);

  const used = new Uint8Array(triCount);
  const quadAt = new Map();
  let joined = 0;
  for (const c of candidates) {
    if (used[c.t1] || used[c.t2]) continue;
    used[c.t1] = used[c.t2] = 1;
    quadAt.set(Math.min(c.t1, c.t2), c.quad);
    joined++;
  }

  const sizes = [], corners = [];
  for (let t = 0; t < triCount; t++) {
    const quad = quadAt.get(t);
    if (quad) { sizes.push(4); corners.push(...quad); } else if (!used[t]) { sizes.push(3); corners.push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]); }
  }
  return { polygons: { sizes: Uint16Array.from(sizes), corners: Uint32Array.from(corners) }, joined };
}

/**
 * How far a quad is from a rectangle (the largest corner angle away from 90°, in radians), or null when the quad is
 * concave, folded or has a zero-length side.
 */
function shapeScore(q, n1, n2) {
  const n = [n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]];
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    const prev = q[(i + 3) % 4], cur = q[i], next = q[(i + 1) % 4];
    const a = sub(prev, cur), b = sub(next, cur);
    const la = len(a), lb = len(b);
    if (la < 1e-12 || lb < 1e-12) return null;
    // Counter-clockwise around the normal, every corner turns the same way; a reflex corner flips the sign.
    const turn = dot(cross(sub(cur, prev), sub(next, cur)), n);
    if (turn <= 1e-12) return null;
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb))));
    worst = Math.max(worst, Math.abs(ang - Math.PI / 2));
  }
  return worst;
}

/**
 * Whether a sentence asks for triangles to quads ("tris to quads", "join triangles into quads", "הפוך משולשים למרובעים").
 * Hebrew and English.
 * @param {string} words
 * @returns {"quadify" | null}
 */
export function opFromWords(words) {
  const w = String(words).toLowerCase();
  if (/quad|מרובע|ארבע/.test(w) && /tri|join|merge|convert|משולש|אחד|חבר|הפוך|המר/.test(w)) return "quadify";
  return null;
}

/**
 * The angle limit a sentence names ("tris to quads at 30 degrees", "עד 30 מעלות"), or the default.
 * @param {string} words
 * @returns {number} degrees, 0 to 180
 */
export function angleFromWords(words) {
  const m = /(\d+(?:\.\d+)?)\s*(?:°|deg|מעל)/i.exec(String(words));
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v >= 0 && v <= 180 ? v : DEFAULT_MAX_ANGLE;
}
