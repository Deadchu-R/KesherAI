// The 3D editor's non-manifold repair (Blender's Select Non Manifold + Split, Max's Check / Repair) as pure logic (no three.js,
// no DOM). Two things stop a mesh from being a surface: an edge that more than two faces share (a fin), and a vertex where
// two or more fans of faces touch only at the point (a bow-tie). Both are fixed the same way: the vertex is split so every
// fan gets its own corner, which keeps uv and normals because the new corner is a copy of the old one.
// A mesh is { positions, index?, uv?, normals? } as in mesh-clean.js. Nothing here changes its input.
import { CleanError, MAX_TRIS } from "./mesh-clean.js";
import { corners, weld } from "./subdivide.js";

/**
 * Looks at the surface made by the triangles of `ids` (one vertex id per triangle corner): the edges shared by more than
 * two faces, and for each vertex the number of fans (faces that are joined around it through edges shared by exactly two).
 * Triangles that name one vertex twice are ignored.
 * @param {ArrayLike<number>} ids vertex id per index entry, three per triangle
 * @param {number} count how many vertex ids there can be
 * @returns {{ badEdges: number, badVertices: number, fans: Int32Array, root: (node: number) => number, valid: Uint8Array }}
 */
export function topology(ids, count) {
  const tris = ids.length / 3;
  const valid = new Uint8Array(tris);
  const edges = new Map();
  for (let t = 0; t < tris; t++) {
    const a = ids[3 * t], b = ids[3 * t + 1], c = ids[3 * t + 2];
    if (a === b || b === c || a === c) continue;
    valid[t] = 1;
    for (let s = 0; s < 3; s++) {
      const u = ids[3 * t + s], w = ids[3 * t + (s + 1) % 3];
      const key = u < w ? u * count + w : w * count + u;
      const list = edges.get(key);
      if (list) list.push(t); else edges.set(key, [t]);
    }
  }
  const parent = new Int32Array(tris * 3);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const root = (n) => { while (parent[n] !== n) { parent[n] = parent[parent[n]]; n = parent[n]; } return n; };
  const slot = (t, v) => (ids[3 * t] === v ? 0 : ids[3 * t + 1] === v ? 1 : 2);
  let badEdges = 0;
  for (const [key, list] of edges) {
    if (list.length > 2) { badEdges++; continue; }
    if (list.length < 2) continue;
    const lo = Math.floor(key / count), hi = key - lo * count;
    for (const v of [lo, hi]) {
      const x = root(3 * list[0] + slot(list[0], v)), y = root(3 * list[1] + slot(list[1], v));
      if (x !== y) parent[x] = y;
    }
  }
  const fans = new Int32Array(count);
  for (let t = 0; t < tris; t++) {
    if (!valid[t]) continue;
    for (let s = 0; s < 3; s++) if (root(3 * t + s) === 3 * t + s) fans[ids[3 * t + s]]++;
  }
  let badVertices = 0;
  for (let v = 0; v < count; v++) if (fans[v] > 1) badVertices++;
  return { badEdges, badVertices, fans, root, valid };
}

/**
 * Makes a mesh manifold by splitting vertices: every fan of faces at a vertex gets its own corner (a copy with the same
 * place, uv and normal). A fin edge becomes open borders and a bow-tie becomes two corners. A clean mesh is returned as it is.
 * Places are found by position (corners at the same place count as one vertex).
 * @param {{ positions: Float32Array, index?: Uint32Array, uv?: Float32Array, normals?: Float32Array }} mesh
 * @returns {{ index: Uint32Array, positions: Float32Array, uv?: Float32Array, normals?: Float32Array, edges: number, vertices: number, added: number }}
 *   edges: edges shared by more than two faces found; vertices: places that were more than one fan; added: corners added
 */
export function fixManifold(mesh) {
  const pos = mesh?.positions;
  if (!pos || pos.length % 3 || !pos.length) throw new CleanError("input", "The mesh has no corners.");
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new CleanError("input", "The mesh has a broken corner.");
  const n = pos.length / 3;
  if (mesh.uv && mesh.uv.length !== n * 2) throw new CleanError("input", "The uv does not fit the corners.");
  if (mesh.normals && mesh.normals.length !== n * 3) throw new CleanError("input", "The normals do not fit the corners.");
  const idx = corners(n, mesh.index);
  if (idx.length % 3) throw new CleanError("input", "The triangles are not whole.");
  if (idx.length / 3 > MAX_TRIS) throw new CleanError("big", "Too many triangles.");
  for (let i = 0; i < idx.length; i++) if (idx[i] >= n) throw new CleanError("input", "A triangle points at a missing corner.");

  const place = weld(pos, n);
  const ids = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) ids[i] = place[idx[i]];
  const top = topology(ids, n);
  const none = { index: idx, positions: pos, uv: mesh.uv, normals: mesh.normals, edges: top.badEdges, vertices: top.badVertices, added: 0 };
  if (!top.badVertices) return none;

  const firstRoot = new Int32Array(n).fill(-1);
  const made = new Map(); // (corner, fan) -> the corner used for it
  const copies = []; // the old corner each added corner copies
  const out = Uint32Array.from(idx);
  for (let t = 0; t < idx.length / 3; t++) {
    if (!top.valid[t]) continue;
    for (let s = 0; s < 3; s++) {
      const e = 3 * t + s, c = idx[e];
      if (top.fans[ids[e]] < 2) continue;
      const r = top.root(e);
      if (firstRoot[c] === -1) { firstRoot[c] = r; continue; }
      if (firstRoot[c] === r) continue;
      const key = c * idx.length + r;
      let id = made.get(key);
      if (id === undefined) { id = n + copies.length; copies.push(c); made.set(key, id); }
      out[e] = id;
    }
  }
  if (!copies.length) return none;
  const total = n + copies.length;
  const positions = new Float32Array(total * 3);
  positions.set(pos);
  const uv = mesh.uv ? new Float32Array(total * 2) : undefined;
  const normals = mesh.normals ? new Float32Array(total * 3) : undefined;
  if (uv) uv.set(mesh.uv);
  if (normals) normals.set(mesh.normals);
  copies.forEach((c, i) => {
    for (let k = 0; k < 3; k++) positions[(n + i) * 3 + k] = pos[c * 3 + k];
    if (uv) for (let k = 0; k < 2; k++) uv[(n + i) * 2 + k] = mesh.uv[c * 2 + k];
    if (normals) for (let k = 0; k < 3; k++) normals[(n + i) * 3 + k] = mesh.normals[c * 3 + k];
  });
  return { index: out, positions, uv, normals, edges: top.badEdges, vertices: top.badVertices, added: copies.length };
}
