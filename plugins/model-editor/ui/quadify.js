// The 3D editor's "tris to quads" (Blender's Tris to Quads) as pure logic (no three.js, no DOM): two triangles
// that share an edge become one quad when the angle between their normals is under a limit, the quad is convex, and
// the picture coordinates (uv) agree on the shared edge when the mesh has uv. The best pairs (smallest angle)
// go first, so a triangle joins one quad at most. The tests (packages/core/src/quadify.test.ts) run this file.
import { corners, weld } from "./subdivide.js";

/** The largest angle (degrees) between two triangles' normals that still joins into a quad. */
export const DEFAULT_ANGLE = 40;

/** What `quadify` throws as `error.code` when it refuses: "input" (not a usable mesh). */
export class QuadifyError extends Error {
  constructor(code, message) { super(message); this.name = "QuadifyError"; this.code = code; }
}

/** Checks a mesh and returns its corner list; throws a QuadifyError when it cannot be used. */
function check(mesh) {
  const pos = mesh?.positions;
  if (!pos || pos.length % 3 || !pos.length) throw new QuadifyError("input", "The mesh has no corners.");
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new QuadifyError("input", "The mesh has a broken corner.");
  const n = pos.length / 3;
  if (mesh.uv && mesh.uv.length !== n * 2) throw new QuadifyError("input", "The uv does not fit the corners.");
  const idx = corners(n, mesh.index);
  if (idx.length % 3) throw new QuadifyError("input", "The triangles are not whole.");
  for (let i = 0; i < idx.length; i++) if (idx[i] >= n) throw new QuadifyError("input", "A triangle points at a missing corner.");
  return idx;
}

/** The (unnormalized) normal of triangle (a, b, c) of `p`, as [x, y, z]. */
function normal(p, a, b, c) {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** Whether the quad through corners `q` (in order) is convex: every turn bends the same way as the quad's normal. */
function isConvex(p, q) {
  const n = normal(p, q[0], q[1], q[2]);
  const len = Math.hypot(n[0], n[1], n[2]);
  if (!(len > 0)) return false;
  for (let i = 0; i < 4; i++) {
    const cur = q[i], nxt = q[(i + 1) % 4], prv = q[(i + 3) % 4];
    const ex = p[nxt * 3] - p[cur * 3], ey = p[nxt * 3 + 1] - p[cur * 3 + 1], ez = p[nxt * 3 + 2] - p[cur * 3 + 2];
    const fx = p[prv * 3] - p[cur * 3], fy = p[prv * 3 + 1] - p[cur * 3 + 1], fz = p[prv * 3 + 2] - p[cur * 3 + 2];
    const tx = ey * fz - ez * fy, ty = ez * fx - ex * fz, tz = ex * fy - ey * fx;
    if (tx * n[0] + ty * n[1] + tz * n[2] <= 1e-12 * len) return false;
  }
  return true;
}

/**
 * Pairs neighbouring triangles into quads, Blender "Tris to Quads" style.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array}} mesh
 * @param {{angle?: number}} [options] `angle`: the largest angle (degrees) between the two triangles' normals
 *   that still joins (default 40).
 * @returns {{quads: Uint32Array, triangles: Uint32Array, toTriangles: () => Uint32Array}} `quads`: four corner
 *   numbers per quad, in order around it; `triangles`: the leftover triangles, three corner numbers each;
 *   `toTriangles()`: every quad split back into two triangles plus the leftovers, as one index list for export.
 */
export function quadify(mesh, options = {}) {
  const angle = options.angle ?? DEFAULT_ANGLE;
  if (!Number.isFinite(angle) || angle < 0 || angle > 180) throw new QuadifyError("input", "The angle must be between 0 and 180 degrees.");
  const pos = mesh.positions, uv = mesh.uv ?? null;
  const idx = check(mesh), n = pos.length / 3, tris = idx.length / 3;
  const w = weld(pos, n);
  const cosLimit = Math.cos((angle * Math.PI) / 180) - 1e-9;
  // Per triangle: its corners, its welded corners, its normal, and whether it has any area.
  const tri = [];
  for (let t = 0; t < tris; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const nm = normal(pos, a, b, c);
    tri.push({ a, b, c, wa: w[a], wb: w[b], wc: w[c], n: nm, flat: !(Math.hypot(nm[0], nm[1], nm[2]) > 0) || w[a] === w[b] || w[b] === w[c] || w[a] === w[c] });
  }
  // Edges by their two welded corners: which triangles use them, and which corner is opposite each use.
  const edges = new Map();
  const add = (t, x, y, opp) => {
    const k = x < y ? x * n + y : y * n + x;
    const list = edges.get(k);
    if (list) list.push({ t, opp }); else edges.set(k, [{ t, opp }]);
  };
  for (let t = 0; t < tris; t++) {
    const { a, b, c, wa, wb, wc } = tri[t];
    add(t, wa, wb, c); add(t, wb, wc, a); add(t, wc, wa, b);
  }
  const candidates = [];
  for (const list of edges.values()) {
    if (list.length !== 2) continue;
    const [e1, e2] = list;
    const t1 = tri[e1.t], t2 = tri[e2.t];
    if (t1.flat || t2.flat) continue;
    if (w[e1.opp] === w[e2.opp]) continue; // the same opposite corner: no quad, just a doubled triangle
    const l1 = Math.hypot(t1.n[0], t1.n[1], t1.n[2]), l2 = Math.hypot(t2.n[0], t2.n[1], t2.n[2]);
    const dot = (t1.n[0] * t2.n[0] + t1.n[1] * t2.n[1] + t1.n[2] * t2.n[2]) / (l1 * l2);
    if (dot < cosLimit) continue;
    // The quad in order around it: one shared corner, the first triangle's opposite corner, the other shared
    // corner, the second triangle's opposite corner.
    const xs = [t1.a, t1.b, t1.c].filter((v) => w[v] !== w[e1.opp]);
    const [p, q] = xs;
    const quad = [p, e1.opp, q, e2.opp];
    if (!isConvex(pos, quad)) continue;
    if (uv) {
      // The uv must agree on the shared edge: the corner at each endpoint, in both triangles.
      const ok = [p, q].every((v) => {
        const other = [t2.a, t2.b, t2.c].find((u) => w[u] === w[v]);
        return other !== undefined && Math.abs(uv[v * 2] - uv[other * 2]) <= 1e-4 && Math.abs(uv[v * 2 + 1] - uv[other * 2 + 1]) <= 1e-4;
      });
      if (!ok) continue;
    }
    candidates.push({ t1: e1.t, t2: e2.t, dot, len: Math.hypot(pos[p * 3] - pos[q * 3], pos[p * 3 + 1] - pos[q * 3 + 1], pos[p * 3 + 2] - pos[q * 3 + 2]), quad });
  }
  // Best pair first: the most coplanar triangles join first; on a tie, the longer shared edge (a diagonal of a
  // square, not a side between two squares) goes first, so a square pairs inside itself instead of stranding one.
  candidates.sort((a, b) => b.dot - a.dot || b.len - a.len);
  const used = new Uint8Array(tris);
  const quads = [];
  for (const c of candidates) {
    if (used[c.t1] || used[c.t2]) continue;
    used[c.t1] = used[c.t2] = 1;
    let quad = c.quad;
    // Keep the quad's winding with the first triangle's.
    const nq = normal(pos, quad[0], quad[1], quad[2]);
    if (nq[0] * tri[c.t1].n[0] + nq[1] * tri[c.t1].n[1] + nq[2] * tri[c.t1].n[2] < 0) quad = [quad[0], quad[3], quad[2], quad[1]];
    quads.push(...quad);
  }
  const left = [];
  for (let t = 0; t < tris; t++) if (!used[t]) left.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
  const quadArr = Uint32Array.from(quads), triArr = Uint32Array.from(left);
  return {
    quads: quadArr,
    triangles: triArr,
    /** Splits every quad back into two triangles (along the first diagonal) and adds the leftovers. */
    toTriangles() {
      const out = [];
      for (let i = 0; i < quadArr.length; i += 4) out.push(quadArr[i], quadArr[i + 1], quadArr[i + 2], quadArr[i], quadArr[i + 2], quadArr[i + 3]);
      out.push(...triArr);
      return Uint32Array.from(out);
    },
  };
}
