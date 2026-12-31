// The 3D editor's non-manifold repair (Blender's "Non-Manifold" check, Max's "Make Manifold") as pure logic (no three.js,
// no DOM): a corner that joins two fans that share no edge (a bow-tie) is split into separate copies, one per fan, and an
// edge shared by more than two triangles keeps only two of them, the rest get their own copy of one end, so every edge
// ends up shared by at most two triangles and every corner by one fan. A mesh is
// { positions: Float32Array (x,y,z per corner), index?: Uint32Array (triangle corners), uv?: Float32Array (u,v per corner),
// normals?: Float32Array (x,y,z per corner) }.
// Nothing here changes its input; every function returns new arrays. The tests (packages/core/src/mesh-manifold.test.ts) run this file.
import { corners } from "./subdivide.js";

/** Most triangles one repair takes; more would freeze a phone for no gain. */
export const MAX_TRIS = 1000000;

/** What `repairManifold` throws as `error.code` when it refuses: "input" (not a usable mesh) or "big". */
export class ManifoldError extends Error {
  constructor(code, message) { super(message); this.name = "ManifoldError"; this.code = code; }
}

/** Checks a mesh and returns its corner list; throws a ManifoldError when it cannot be used. */
function check(mesh) {
  const pos = mesh?.positions;
  if (!pos || pos.length % 3 || !pos.length) throw new ManifoldError("input", "The mesh has no corners.");
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new ManifoldError("input", "The mesh has a broken corner.");
  const n = pos.length / 3;
  if (mesh.uv && mesh.uv.length !== n * 2) throw new ManifoldError("input", "The uv does not fit the corners.");
  if (mesh.normals && mesh.normals.length !== n * 3) throw new ManifoldError("input", "The normals do not fit the corners.");
  const idx = corners(n, mesh.index);
  if (idx.length % 3) throw new ManifoldError("input", "The triangles are not whole.");
  if (idx.length / 3 > MAX_TRIS) throw new ManifoldError("big", "Too many triangles.");
  for (let i = 0; i < idx.length; i++) if (idx[i] >= n) throw new ManifoldError("input", "A triangle points at a missing corner.");
  return idx;
}

/** The triangles that use each corner. */
function incidentTris(idx, n) {
  const incident = Array.from({ length: n }, () => []);
  for (let t = 0; t < idx.length; t += 3) {
    const seen = new Set();
    for (let k = 0; k < 3; k++) {
      const v = idx[t + k];
      if (!seen.has(v)) { seen.add(v); incident[v].push(t / 3); }
    }
  }
  return incident;
}

/**
 * The fans around one corner: groups of its triangles joined through a shared edge of the corner. A corner with more
 * than one group is a bow-tie (two fans meeting only at the point).
 *
 * @param {Uint32Array} idx triangle corners
 * @param {number} v the corner
 * @param {number[]} tris the triangles that use `v`
 * @returns {number[][]} the groups, in first-seen order
 */
function fanComponents(idx, v, tris) {
  const local = new Map(tris.map((t, i) => [t, i]));
  const parent = tris.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const byOther = new Map(); // the other end of an edge of `v` -> triangles using that edge
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      const u = idx[t * 3 + k];
      if (u === v) continue;
      const l = byOther.get(u);
      if (l) l.push(t); else byOther.set(u, [t]);
    }
  }
  for (const l of byOther.values()) for (let i = 1; i < l.length; i++) {
    const a = find(local.get(l[0])), b = find(local.get(l[i]));
    if (a !== b) parent[a] = b;
  }
  const groups = new Map();
  for (const t of tris) {
    const r = find(local.get(t));
    const g = groups.get(r);
    if (g) g.push(t); else groups.set(r, [t]);
  }
  return [...groups.values()];
}

/**
 * Counts what a repair would fix, without changing anything (the "info" line of the panel).
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array}} mesh
 * @returns {{corners: number, tris: number, edges: number, nonManifoldEdges: number, nonManifoldVertices: number, boundaryEdges: number}}
 *   `edges`: distinct edges (corner pairs); `nonManifoldEdges`: edges shared by more than two triangles;
 *   `nonManifoldVertices`: corners joining more than one fan (a bow-tie); `boundaryEdges`: edges used once
 */
export function analyzeManifold(mesh) {
  const idx = check(mesh), n = mesh.positions.length / 3;
  const edgeCount = new Map();
  for (let t = 0; t < idx.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = idx[t + k], b = idx[t + (k + 1) % 3];
    if (a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
  }
  let nonManifoldEdges = 0, boundaryEdges = 0;
  for (const c of edgeCount.values()) { if (c > 2) nonManifoldEdges++; else if (c === 1) boundaryEdges++; }
  let nonManifoldVertices = 0;
  const incident = incidentTris(idx, n);
  for (let v = 0; v < n; v++) {
    const tris = incident[v];
    if (tris.length > 1 && fanComponents(idx, v, tris).length > 1) nonManifoldVertices++;
  }
  return { corners: n, tris: idx.length / 3, edges: edgeCount.size, nonManifoldEdges, nonManifoldVertices, boundaryEdges };
}

/**
 * Repairs a mesh so every edge is shared by at most two triangles and every corner by one fan: bow-tie corners are
 * split into one copy per fan, and each triangle past the second on an over-shared edge gets its own copy of one end
 * of the edge. The shape does not change, only how it is stored; uv and normals go along with their corner.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array, normals?: Float32Array}} mesh
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, split: number, separated: number}}
 *   `split`: new corners made for bow-tie corners; `separated`: extra faces given their own copy of an edge end
 * @throws {ManifoldError} for a broken mesh or too many triangles
 */
export function repairManifold(mesh) {
  const idx = check(mesh), n = mesh.positions.length / 3, pos = mesh.positions;
  const remap = Uint32Array.from(idx);
  const extraPos = [], extraUv = mesh.uv ? [] : null, extraNm = mesh.normals ? [] : null;
  let nextCorner = n, split = 0, separated = 0;
  /** A new corner at the same place as corner `i`, with its uv and normal; returns its number. */
  const copyCorner = (i) => {
    extraPos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    if (extraUv) extraUv.push(mesh.uv[i * 2], mesh.uv[i * 2 + 1]);
    if (extraNm) extraNm.push(mesh.normals[i * 3], mesh.normals[i * 3 + 1], mesh.normals[i * 3 + 2]);
    return nextCorner++;
  };
  // Split bow-tie corners: one copy per fan, the first fan keeps the corner. Runs again after the edge separation,
  // which can leave the other end of a separated edge joining two fans.
  const splitBowTies = () => {
    const incident = incidentTris(remap, nextCorner);
    let made = 0;
    for (let v = 0; v < incident.length; v++) {
      const tris = incident[v];
      if (tris.length < 2) continue;
      const comps = fanComponents(remap, v, tris);
      if (comps.length < 2) continue;
      for (let c = 1; c < comps.length; c++) {
        const copy = copyCorner(v);
        for (const t of comps[c]) {
          for (let k = 0; k < 3; k++) if (remap[t * 3 + k] === v) remap[t * 3 + k] = copy;
        }
        made++;
      }
    }
    return made;
  };
  split += splitBowTies();
  // Separate over-shared edges: the first two triangles keep the edge, each extra one gets its own copy of one end.
  const byEdge = new Map();
  for (let t = 0; t < remap.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = remap[t + k], b = remap[t + (k + 1) % 3];
    if (a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const e = byEdge.get(key);
    if (e) e.tris.push(t / 3); else byEdge.set(key, { a, b, tris: [t / 3] });
  }
  for (const e of byEdge.values()) {
    if (e.tris.length <= 2) continue;
    for (let i = 2; i < e.tris.length; i++) {
      const t = e.tris[i];
      for (let k = 0; k < 3; k++) {
        const a = remap[t * 3 + k], b = remap[t * 3 + (k + 1) % 3];
        if ((a === e.a && b === e.b) || (a === e.b && b === e.a)) { remap[t * 3 + k] = copyCorner(a); separated++; break; }
      }
    }
  }
  split += splitBowTies(); // the separation above can leave the other end joining two fans
  const positions = new Float32Array(pos.length + extraPos.length);
  positions.set(pos); positions.set(extraPos, pos.length);
  const out = { positions, index: remap, split, separated };
  if (extraUv) { const uv = new Float32Array(mesh.uv.length + extraUv.length); uv.set(mesh.uv); uv.set(extraUv, mesh.uv.length); out.uv = uv; }
  if (extraNm) { const nm = new Float32Array(mesh.normals.length + extraNm.length); nm.set(mesh.normals); nm.set(extraNm, mesh.normals.length); out.normals = nm; }
  return out;
}
