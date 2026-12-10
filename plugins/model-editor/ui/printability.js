// Printability Inspector for 3D printing: detects non-manifold edges, open holes, and reports bounding dimensions in mm.
// Pure logic (no three.js, no DOM). A mesh is { positions: Float32Array, index?: Uint32Array }.
// Non-manifold: an edge shared by >2 triangles, or <2 triangles when the mesh should be watertight.
// Holes: boundary edges (shared by exactly 1 triangle) form loops; each loop is a hole.
// Bounding box: min/max of positions, scaled by a unit factor (default 1 = model units are mm).
import { corners, weld } from "./subdivide.js";

/** What `inspect` throws as `error.code` when it refuses: "input" (not a usable mesh) or "big". */
export class PrintError extends Error {
  constructor(code, message) { super(message); this.name = "PrintError"; this.code = code; }
}

/** Most triangles one inspect call takes. */
const MAX_TRIS = 2000000;

/**
 * Inspects a mesh for 3D printability defects.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null}} mesh
 * @param {{unitScale?: number}} [o] `unitScale`: multiplier from model units to mm (default 1).
 * @returns {{
 *   manifold: boolean,
 *   watertight: boolean,
 *   nonManifoldEdges: number,
 *   boundaryEdges: number,
 *   holes: number,
 *   boundsMm: { x: number, y: number, z: number },
 *   tris: number,
 *   verts: number,
 * }}
 * @throws {PrintError} for a broken mesh or too many triangles.
 */
export function inspect(mesh, o = {}) {
  const pos = mesh?.positions;
  if (!pos || pos.length % 3 || !pos.length) throw new PrintError("input", "The mesh has no corners.");
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new PrintError("input", "The mesh has a broken corner.");
  const idx = corners(pos.length / 3, mesh.index);
  if (idx.length % 3) throw new PrintError("input", "The triangles are not whole.");
  const tc = idx.length / 3;
  if (tc > MAX_TRIS) throw new PrintError("big", "Too many triangles.");
  for (let i = 0; i < idx.length; i++) if (idx[i] >= pos.length / 3) throw new PrintError("input", "A triangle points at a missing corner.");

  const scale = typeof o.unitScale === "number" && o.unitScale > 0 ? o.unitScale : 1;

  // Bounding box in model units, then scale to mm.
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const boundsMm = {
    x: Math.max(0, (maxX - minX) * scale),
    y: Math.max(0, (maxY - minY) * scale),
    z: Math.max(0, (maxZ - minZ) * scale),
  };

  // Edge map: key = "minV,maxV" (welded vertex ids), value = count of triangles sharing it.
  const w = weld(pos, pos.length / 3);
  const edgeCount = new Map();
  const ek = (a, b) => { const wa = w[a], wb = w[b]; return wa < wb ? `${wa},${wb}` : `${wb},${wa}`; };
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    edgeCount.set(ek(a, b), (edgeCount.get(ek(a, b)) ?? 0) + 1);
    edgeCount.set(ek(b, c), (edgeCount.get(ek(b, c)) ?? 0) + 1);
    edgeCount.set(ek(c, a), (edgeCount.get(ek(c, a)) ?? 0) + 1);
  }

  let nonManifoldEdges = 0, boundaryEdges = 0;
  for (const cnt of edgeCount.values()) {
    if (cnt > 2) nonManifoldEdges++;
    else if (cnt === 1) boundaryEdges++;
  }

  // Holes: connected components of boundary edges. Each boundary edge has two welded vertices;
  // traverse the boundary graph to count loops.
  const adj = new Map(); // welded vertex -> Set<welded vertex>
  for (const [key, cnt] of edgeCount) {
    if (cnt !== 1) continue;
    const sep = key.indexOf(",");
    const a = Number(key.slice(0, sep)), b = Number(key.slice(sep + 1));
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
    adj.get(b).add(a);
  }
  const visited = new Set();
  let holes = 0;
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    holes++;
    const stack = [start];
    while (stack.length) {
      const v = stack.pop();
      if (visited.has(v)) continue;
      visited.add(v);
      for (const nb of adj.get(v) ?? []) if (!visited.has(nb)) stack.push(nb);
    }
  }

  return {
    manifold: nonManifoldEdges === 0,
    watertight: boundaryEdges === 0 && nonManifoldEdges === 0,
    nonManifoldEdges,
    boundaryEdges,
    holes,
    boundsMm,
    tris: tc,
    verts: new Set(Array.from({ length: pos.length / 3 }, (_, i) => w[i])).size,
  };
}

/**
 * One-click watertight repair: fills holes (up to `maxEdges` per loop) and recalculates normals outward.
 * Delegates to the existing clean-up module's fillHoles and recalcNormals.
 *
 * @param {object} cleanApi - The mesh-clean module (fillHoles, recalcNormals, orientNormals).
 * @param {{positions: Float32Array, index?: Uint32Array | null, normals?: Float32Array}} mesh
 * @param {{maxEdges?: number}} [o]
 * @returns {{positions: Float32Array, index: Uint32Array, normals?: Float32Array, filled: number, flipped: number, watertight: boolean}}
 */
export function repairWatertight(cleanApi, mesh, o = {}) {
  let current = { ...mesh, index: corners(mesh.positions.length / 3, mesh.index) };
  const fillResult = cleanApi.fillHoles(current, { maxEdges: o.maxEdges ?? 64 });
  current = { ...current, positions: fillResult.positions, index: fillResult.index };
  if (current.normals) current.normals = cleanApi.orientNormals(current.normals, current.positions, current.index);
  const recalc = cleanApi.recalcNormals(current, true);
  current = { ...current, index: recalc.index };
  if (current.normals) current.normals = cleanApi.orientNormals(current.normals, current.positions, current.index);
  // Re-inspect to confirm watertightness.
  const check = inspect(current);
  return {
    positions: current.positions,
    index: current.index,
    ...(current.normals ? { normals: current.normals } : {}),
    filled: fillResult.filled,
    flipped: recalc.flipped,
    watertight: check.watertight,
  };
}