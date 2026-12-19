// The 3D editor's Solidify (Blender's Solidify modifier, Max's Shell) as pure logic (no three.js, no DOM): a surface gets
// a thickness. A copy of the surface is moved along the surface's own direction by `thickness` and turned inside out, and
// along every open border a wall joins the two skins. A closed mesh (a ball, a box) becomes hollow, with its inner skin
// inside; a sheet (a leaf, a cloth, a wall drawn as one plane) becomes a slab that can be 3D printed or lit from behind.
// Corners at the same place move together, so the skin never cracks along a texture seam, and the move is made longer
// at sharp corners ("even thickness") so the wall is the same thickness all the way. A mesh is { positions: Float32Array,
// index?: Uint32Array, uv?: Float32Array, normals?: Float32Array }; the result always has an index. The tests
// (packages/core/src/solidify.test.ts) run this file.
import { corners, weld } from "./subdivide.js";

/** Limits: triangles taken in one call (a phone must not freeze); the result is a little over twice that. */
export const LIMITS = { tris: 300000 };

/** What `solidify` throws as `error.code` when it refuses: "input" (not a usable mesh, or a thickness that is no number above 0) or "big". */
export class SolidifyError extends Error {
  constructor(code, message) { super(message); this.name = "SolidifyError"; this.code = code; }
}

/**
 * Gives a mesh a thickness.
 *
 * @param mesh - `{ positions, index?, uv?, normals? }`.
 * @param thickness - The wall's thickness in the mesh's own units (above 0).
 * @param o - `{ outward: false, even: true }`. By default the new skin lies inside the surface (`outward: false`), so the
 *   surface keeps its place and the object grows inwards; with `outward` the new skin lies outside and the original
 *   becomes the inner one. `even` makes the move longer at sharp corners so the wall is evenly thick.
 * @returns `{ positions, index, uv?, normals?, trisBefore, trisAfter, borders }`; `borders` is how many open edges got a wall.
 * @throws SolidifyError - "input" or "big".
 */
export function solidify(mesh, thickness, o = {}) {
  const pos = mesh?.positions;
  if (!(pos instanceof Float32Array) || pos.length < 9 || pos.length % 3) throw new SolidifyError("input", "not a triangle mesh");
  const t = Number(thickness);
  if (!Number.isFinite(t) || t <= 0) throw new SolidifyError("input", "the thickness must be a number above 0");
  const n = pos.length / 3, idx = corners(n, mesh.index);
  if (idx.length % 3) throw new SolidifyError("input", "not a triangle mesh");
  for (let i = 0; i < idx.length; i++) if (idx[i] >= n) throw new SolidifyError("input", "the index points past the corners");
  const tc = idx.length / 3;
  if (tc > LIMITS.tris) throw new SolidifyError("big", "too many triangles");
  const outward = o.outward === true, even = o.even !== false;
  const w = weld(pos, n);

  // The direction of every place: the area-weighted mean of its faces' normals, and how closely those faces agree with it.
  const nrm = new Float64Array(n * 3), fn = new Float64Array(tc * 3);
  for (let f = 0; f < tc; f++) {
    const a = idx[f * 3], b = idx[f * 3 + 1], c = idx[f * 3 + 2];
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx; // twice the area, along the normal
    fn[f * 3] = x; fn[f * 3 + 1] = y; fn[f * 3 + 2] = z;
    for (const k of [a, b, c]) { const p = w[k] * 3; nrm[p] += x; nrm[p + 1] += y; nrm[p + 2] += z; }
  }
  for (let p = 0; p < n; p++) {
    const l = Math.hypot(nrm[p * 3], nrm[p * 3 + 1], nrm[p * 3 + 2]);
    if (l > 1e-20) { nrm[p * 3] /= l; nrm[p * 3 + 1] /= l; nrm[p * 3 + 2] /= l; }
  }
  const agree = new Float64Array(n).fill(0), seen = new Uint32Array(n);
  if (even) {
    for (let f = 0; f < tc; f++) {
      const l = Math.hypot(fn[f * 3], fn[f * 3 + 1], fn[f * 3 + 2]);
      if (l < 1e-20) continue;
      for (let j = 0; j < 3; j++) {
        const p = w[idx[f * 3 + j]] * 3;
        agree[w[idx[f * 3 + j]]] += (fn[f * 3] * nrm[p] + fn[f * 3 + 1] * nrm[p + 1] + fn[f * 3 + 2] * nrm[p + 2]) / l;
        seen[w[idx[f * 3 + j]]]++;
      }
    }
  }
  // Each corner's offset (the same for corners at one place); the new skin lies `t` below the surface, or above it.
  const sign = outward ? 1 : -1;
  const moved = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = w[i], k = even && seen[p] ? Math.max(0.35, agree[p] / seen[p]) : 1, d = (sign * t) / k;
    for (let c = 0; c < 3; c++) moved[i * 3 + c] = pos[i * 3 + c] + nrm[p * 3 + c] * d;
  }

  // Open borders: an edge (by its two places) that only one face uses.
  const edges = new Map();
  for (let f = 0; f < tc; f++) {
    for (let j = 0; j < 3; j++) {
      const ca = idx[f * 3 + j], cb = idx[f * 3 + (j + 1) % 3], a = w[ca], b = w[cb];
      if (a === b) continue;
      const key = a < b ? a * n + b : b * n + a, e = edges.get(key);
      if (e) e.count++; else edges.set(key, { count: 1, ca, cb, f });
    }
  }
  const rim = [];
  for (const e of edges.values()) if (e.count === 1) rim.push(e);

  const outN = n * 2 + rim.length * 4, outT = tc * 2 + rim.length * 2;
  const P = new Float32Array(outN * 3), I = new Uint32Array(outT * 3);
  const U = mesh.uv ? new Float32Array(outN * 2) : undefined, N = mesh.normals ? new Float32Array(outN * 3) : undefined;
  P.set(pos); P.set(moved, n * 3);
  if (U) { U.set(mesh.uv.subarray(0, n * 2)); U.set(mesh.uv.subarray(0, n * 2), n * 2); }
  if (N) { N.set(mesh.normals.subarray(0, n * 3)); for (let i = 0; i < n * 3; i++) N[n * 3 + i] = -mesh.normals[i]; }
  // The surface that faces outwards keeps its winding; the other skin is turned inside out.
  const keep = outward ? n : 0, flip = outward ? 0 : n;
  for (let f = 0; f < tc; f++) {
    I[f * 3] = idx[f * 3] + keep; I[f * 3 + 1] = idx[f * 3 + 1] + keep; I[f * 3 + 2] = idx[f * 3 + 2] + keep;
    const o = (tc + f) * 3;
    I[o] = idx[f * 3] + flip; I[o + 1] = idx[f * 3 + 2] + flip; I[o + 2] = idx[f * 3 + 1] + flip;
  }
  // The walls: own corners per wall (flat shading), a to b along the face's winding, then to the new skin.
  let v = n * 2, tri = tc * 2;
  for (const e of rim) {
    const a = e.ca, b = e.cb, fx = fn[e.f * 3], fy = fn[e.f * 3 + 1], fz = fn[e.f * 3 + 2];
    const quad = [[pos, a], [moved, a], [moved, b], [pos, b]]; // a, a', b', b
    quad.forEach(([from, c], k) => {
      P[(v + k) * 3] = from[c * 3]; P[(v + k) * 3 + 1] = from[c * 3 + 1]; P[(v + k) * 3 + 2] = from[c * 3 + 2];
      if (U) { U[(v + k) * 2] = mesh.uv[c * 2]; U[(v + k) * 2 + 1] = mesh.uv[c * 2 + 1]; }
    });
    // The wall's normal: along the border, outwards from the face: edge x face normal (turned for a wall on the other side).
    const ex = pos[b * 3] - pos[a * 3], ey = pos[b * 3 + 1] - pos[a * 3 + 1], ez = pos[b * 3 + 2] - pos[a * 3 + 2];
    let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    if (N) for (let k = 0; k < 4; k++) { N[(v + k) * 3] = nx; N[(v + k) * 3 + 1] = ny; N[(v + k) * 3 + 2] = nz; }
    // Winding a, a', b' then a, b', b faces outwards when the new skin is below; the other way when it is above.
    const q = [v, v + 1, v + 2, v, v + 2, v + 3];
    if (outward) { I.set([q[0], q[2], q[1], q[3], q[5], q[4]], tri * 3); } else I.set(q, tri * 3);
    v += 4; tri += 2;
  }
  const out = { positions: P, index: I, trisBefore: tc, trisAfter: outT, borders: rim.length };
  if (U) out.uv = U;
  if (N) out.normals = N;
  return out;
}

/**
 * What the live Solidify modifier draws next to the part: `solidify`'s result without the copy of the part's own surface
 * (that copy lies exactly on the part, which stays as it is and is still the one picked and edited): the new skin and the
 * walls. With `outward` the part's surface is the turned-over copy (the second set of triangles); else the first.
 *
 * @param r - `solidify`'s result.
 * @param outward - The same `outward` it was made with.
 * @returns A new index (Uint32Array) over `r.positions`.
 */
export function shellIndex(r, outward = false) {
  const tc = r.trisBefore, I = r.index;
  if (!outward) return I.slice(tc * 3);
  const out = new Uint32Array(I.length - tc * 3);
  out.set(I.subarray(0, tc * 3));
  out.set(I.subarray(tc * 6), tc * 3);
  return out;
}
