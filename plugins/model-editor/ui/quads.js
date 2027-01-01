// The 3D editor's triangles-to-quads pairing (Blender's "Tris to Quads", Maya's "Quadrangulate") as pure logic (no three.js,
// no DOM): for every edge shared by two triangles it scores the pair by how flat it is (angle between the two normals), how
// square the quad is (how far its corners are from 90 degrees) and whether it is convex; then it pairs greedily, best score
// first, inside the limits (max normal angle, max shape error). Corners are matched by position, so a UV seam or a hard edge
// (a different uv or normal at the shared corners) is never joined. Result: quads plus the triangles that found no partner,
// and `facesToTriangles` gives triangles back in the same face order for glTF export. The tests
// (packages/core/src/quads.test.ts) run this file.

/** Defaults: `maxAngle` in degrees between the two triangle normals, `maxShape` (0 = perfect rectangle, 1 = a corner of 0 or 180 degrees), `weld` = position tolerance. */
export const DEFAULTS = { maxAngle: 30, maxShape: 0.5, weld: 1e-6, attrTolerance: 1e-4 };

/** What the functions throw as `error.code`: "input" (not a usable mesh). */
export class QuadError extends Error {
  constructor(code, message) { super(message); this.name = "QuadError"; this.code = code; }
}

const sub = (p, a, b) => [p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]];
const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const len = (u) => Math.hypot(u[0], u[1], u[2]);

/** The corner attribute (`size` numbers per corner) is the same at corners `a` and `b`. */
function sameAttr(arr, size, a, b, tol) {
  if (!arr || a === b) return true;
  for (let k = 0; k < size; k++) if (Math.abs(arr[a * size + k] - arr[b * size + k]) > tol) return false;
  return true;
}

/** Score one pair: `{ score, angle, shape }` (angle in degrees) or null when the quad is concave, flat or broken. */
function scoreQuad(positions, quad, n1, n2) {
  const n = [n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]], nl = len(n);
  if (nl < 1e-12) return null;
  const nn = [n[0] / nl, n[1] / nl, n[2] / nl];
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    const prev = quad[(i + 3) % 4], cur = quad[i], next = quad[(i + 1) % 4];
    const e0 = sub(positions, cur, prev), e1 = sub(positions, next, cur);
    const l0 = len(e0), l1 = len(e1);
    if (l0 < 1e-12 || l1 < 1e-12) return null;
    const turn = Math.atan2(dot(cross(e0, e1), nn), dot(e0, e1)); // 90 degrees for a square corner
    if (turn <= 0.02) return null; // concave, straight or folded
    worst = Math.max(worst, Math.abs(turn - Math.PI / 2) / (Math.PI / 2));
  }
  const angle = (Math.acos(Math.max(-1, Math.min(1, dot(n1, n2)))) * 180) / Math.PI;
  return { angle, shape: worst };
}

/**
 * Pairs triangles into quads.
 * @param {ArrayLike<number>} positions x,y,z per corner.
 * @param {ArrayLike<number>} index three corner numbers per triangle.
 * @param {{ uvs?: ArrayLike<number>, normals?: ArrayLike<number>, maxAngle?: number, maxShape?: number, weld?: number }} [options]
 *   `uvs` (2 per corner) and `normals` (3 per corner): a shared corner that differs in either is a seam or hard edge.
 * @returns {{ quads: number[][], triangles: number[][], pairs: number }} quads as four corner numbers in order around the face
 *   (same winding as the triangles), leftover triangles as three corner numbers.
 */
export function trisToQuads(positions, index, options = {}) {
  if (!positions || positions.length % 3 || !index || index.length % 3) throw new QuadError("input", "The mesh is not usable.");
  const o = { ...DEFAULTS, ...options };
  const count = index.length / 3, vcount = positions.length / 3;
  for (let i = 0; i < index.length; i++) if (!(index[i] >= 0 && index[i] < vcount)) throw new QuadError("input", "A triangle points at a missing corner.");
  // Weld corners by position, so a seam (split corners) still shows which triangles touch.
  const ids = new Map(), weld = new Int32Array(vcount);
  for (let v = 0; v < vcount; v++) {
    const key = `${Math.round(positions[v * 3] / o.weld)},${Math.round(positions[v * 3 + 1] / o.weld)},${Math.round(positions[v * 3 + 2] / o.weld)}`;
    if (!ids.has(key)) ids.set(key, ids.size);
    weld[v] = ids.get(key);
  }
  const normalOf = [], edges = new Map();
  for (let t = 0; t < count; t++) {
    const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
    const n = cross(sub(positions, b, a), sub(positions, c, a)), l = len(n);
    normalOf.push(l > 1e-18 ? [n[0] / l, n[1] / l, n[2] / l] : null);
    for (let k = 0; k < 3; k++) {
      const from = index[t * 3 + k], to = index[t * 3 + (k + 1) % 3];
      const key = `${weld[from]}>${weld[to]}`;
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push({ t, k });
    }
  }
  const candidates = [];
  for (const [key, list] of edges) {
    if (list.length !== 1) continue; // an edge used twice in one direction is not a clean surface
    const f = list[0];
    const [wa, wb] = key.split(">");
    const other = edges.get(`${wb}>${wa}`);
    if (!other || other.length !== 1) continue; // border, or more than two triangles on the edge
    const g = other[0];
    if (f.t >= g.t) continue; // each pair once
    const n1 = normalOf[f.t], n2 = normalOf[g.t];
    if (!n1 || !n2) continue;
    const p = index[f.t * 3 + f.k], q = index[f.t * 3 + (f.k + 1) % 3], r = index[f.t * 3 + (f.k + 2) % 3];
    const p2 = index[g.t * 3 + (g.k + 1) % 3], q2 = index[g.t * 3 + g.k], s = index[g.t * 3 + (g.k + 2) % 3];
    const tol = o.attrTolerance;
    if (!sameAttr(options.uvs, 2, p, p2, tol) || !sameAttr(options.uvs, 2, q, q2, tol)) continue; // UV seam
    if (!sameAttr(options.normals, 3, p, p2, tol) || !sameAttr(options.normals, 3, q, q2, tol)) continue; // hard edge
    const quad = [p, s, q, r];
    const sc = scoreQuad(positions, quad, n1, n2);
    if (!sc || sc.angle > o.maxAngle || sc.shape > o.maxShape) continue;
    candidates.push({ a: f.t, b: g.t, quad, score: sc.shape + sc.angle / 90 });
  }
  candidates.sort((x, y) => x.score - y.score || x.a - y.a || x.b - y.b);
  const used = new Uint8Array(count), quads = [];
  for (const c of candidates) {
    if (used[c.a] || used[c.b]) continue;
    used[c.a] = used[c.b] = 1;
    quads.push(c.quad);
  }
  const triangles = [];
  for (let t = 0; t < count; t++) if (!used[t]) triangles.push([index[t * 3], index[t * 3 + 1], index[t * 3 + 2]]);
  return { quads, triangles, pairs: quads.length };
}

/**
 * Triangles in face order for glTF export: every quad first (split along its shorter diagonal, two triangles each, in the
 * order of `quads`), then the leftover triangles in their order.
 * @returns {Uint32Array}
 */
export function facesToTriangles(positions, quads, triangles = []) {
  const out = [];
  for (const [a, b, c, d] of quads) {
    const ac = len(sub(positions, a, c)), bd = len(sub(positions, b, d));
    if (ac <= bd) out.push(a, b, c, a, c, d); else out.push(a, b, d, b, c, d);
  }
  for (const t of triangles) out.push(t[0], t[1], t[2]);
  return Uint32Array.from(out);
}
