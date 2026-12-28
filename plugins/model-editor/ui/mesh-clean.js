// The 3D editor's mesh clean-up (Blender's Merge by Distance / Flip / Recalculate Outside, Max's Weld / Flip / Unify
// Normals, Maya's Cleanup) as pure logic (no three.js, no DOM), for meshes that are going into a game: corners that sit
// at the same place are merged, triangles that have no area are dropped, corners no triangle uses are removed, and the
// triangle winding (which side is "front") is made the same everywhere and pointing outwards. A mesh is
// { positions: Float32Array (x,y,z per corner), index?: Uint32Array (triangle corners), uv?: Float32Array (u,v per corner),
// normals?: Float32Array (x,y,z per corner) }.
// Nothing here changes its input; every function returns new arrays. The tests (packages/core/src/mesh-clean.test.ts) run this file.
import { corners, weld } from "./subdivide.js";

/** Most triangles one clean-up call takes; more would freeze a phone for no gain. */
export const MAX_TRIS = 1000000;

/** What `cleanMesh` throws as `error.code` when it refuses: "input" (not a usable mesh) or "big". */
export class CleanError extends Error {
  constructor(code, message) { super(message); this.name = "CleanError"; this.code = code; }
}

/** Checks a mesh and returns its corner list; throws a CleanError when it cannot be used. */
function check(mesh) {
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
  return idx;
}

/** The size of the box around the corners (its longest side), for distances given as a part of the size. */
export function meshSize(positions) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const a = i % 3; if (positions[i] < lo[a]) lo[a] = positions[i]; if (positions[i] > hi[a]) hi[a] = positions[i]; }
  return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 0);
}

/** The area of triangle (a, b, c) of `p`, doubled (the length of the cross product). */
function area2(p, a, b, c) {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

/**
 * Counts what a clean-up would fix, without changing anything (the "info" line of the panel).
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array}} mesh
 * @param {number} [distance] corners closer than this count as the same place (0 = exactly the same)
 * @returns {{corners: number, tris: number, doubles: number, degenerate: number, unused: number, flipped: number}}
 *   `doubles`: corners that a merge would remove; `degenerate`: triangles with no area; `unused`: corners no triangle
 *   uses; `flipped`: triangles whose front side is turned the other way from their neighbours' (see `unifyWinding`)
 */
export function analyze(mesh, distance = 0) {
  const idx = check(mesh), n = mesh.positions.length / 3;
  const m = mergeMap(mesh, distance);
  let degenerate = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    if (m.map[a] === m.map[b] || m.map[b] === m.map[c] || m.map[a] === m.map[c] || area2(mesh.positions, a, b, c) < 1e-12 * (meshSize(mesh.positions) ** 2 || 1)) degenerate++;
  }
  const used = new Uint8Array(n);
  for (let i = 0; i < idx.length; i++) used[idx[i]] = 1;
  let unused = 0;
  for (let i = 0; i < n; i++) if (!used[i]) unused++;
  return { corners: n, tris: idx.length / 3, doubles: n - m.kept, degenerate, unused, flipped: unifyWinding(mesh.positions, idx, false).flipped };
}

/**
 * Which corner each corner is merged into. Corners within `distance` of each other (and, when the mesh has uv, with the
 * same picture coordinates and normal, so a texture seam or a hard edge stays) become one. A grid with cells of the distance finds the
 * neighbours, so the work grows with the number of corners, not with its square.
 *
 * @returns {{map: Uint32Array, kept: number}} `map[i]` = the corner that i becomes (the first one at that place)
 */
function mergeMap(mesh, distance) {
  const pos = mesh.positions, uv = mesh.uv ?? null, nm = mesh.normals ?? null, n = pos.length / 3;
  const map = new Uint32Array(n);
  /** Whether corners i and j may become one: same picture coordinates and (nearly) the same normal, so seams and hard edges stay. */
  const alike = (i, j) => (!uv || (Math.abs(uv[j * 2] - uv[i * 2]) <= 1e-4 && Math.abs(uv[j * 2 + 1] - uv[i * 2 + 1]) <= 1e-4))
    && (!nm || nm[i * 3] * nm[j * 3] + nm[i * 3 + 1] * nm[j * 3 + 1] + nm[i * 3 + 2] * nm[j * 3 + 2] > 0.999);
  if (!(distance > 0)) {
    // Exact: the same place to one part in a million of the size (the weld used by the other tools).
    const w = weld(pos, n);
    const seen = new Map();
    let kept = 0;
    for (let i = 0; i < n; i++) {
      const list = seen.get(w[i]);
      const f = list?.find((j) => alike(i, j));
      if (f === undefined) { if (list) list.push(i); else seen.set(w[i], [i]); map[i] = i; kept++; } else map[i] = f;
    }
    return { map, kept };
  }
  const cell = distance, grid = new Map();
  let kept = 0;
  const d2 = distance * distance;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let hit = -1;
    search: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const ex = pos[j * 3] - x, ey = pos[j * 3 + 1] - y, ez = pos[j * 3 + 2] - z;
        if (ex * ex + ey * ey + ez * ez > d2) continue;
        if (!alike(i, j)) continue;
        hit = j; break search;
      }
    }
    if (hit >= 0) map[i] = hit;
    else {
      map[i] = i; kept++;
      const key = `${cx},${cy},${cz}`;
      const l = grid.get(key);
      if (l) l.push(i); else grid.set(key, [i]);
    }
  }
  return { map, kept };
}

/**
 * Cleans a mesh: merges corners at the same place, drops triangles with no area (also those that a merge flattened) and
 * removes corners nothing uses. The shape does not change, only how it is stored.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array, normals?: Float32Array}} mesh
 * @param {{distance?: number, merge?: boolean, degenerate?: boolean, unused?: boolean}} [o] `distance`: in the mesh's
 *   own units (0 = only the same place); the three switches default to true
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, merged: number, degenerate: number, unused: number}}
 * @throws {CleanError} for a broken mesh or too many triangles
 */
export function cleanMesh(mesh, o = {}) {
  const idx = check(mesh), n = mesh.positions.length / 3, uv = mesh.uv ?? null, pos = mesh.positions;
  const m = o.merge === false ? { map: Uint32Array.from({ length: n }, (_, i) => i), kept: n } : mergeMap(mesh, o.distance ?? 0);
  const eps = 1e-12 * (meshSize(pos) ** 2 || 1);
  const tris = [];
  let degenerate = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = m.map[idx[t]], b = m.map[idx[t + 1]], c = m.map[idx[t + 2]];
    if (o.degenerate !== false && (a === b || b === c || a === c || area2(pos, a, b, c) < eps)) { degenerate++; continue; }
    tris.push(a, b, c);
  }
  // Compact: only the corners that stay (the used ones, or all the kept ones when unused ones are to stay).
  const keep = new Int32Array(n).fill(-1);
  let count = 0;
  const take = (i) => { if (keep[i] < 0) keep[i] = count++; };
  if (o.unused === false) for (let i = 0; i < n; i++) { if (m.map[i] === i) take(i); }
  for (const i of tris) take(i);
  const positions = new Float32Array(count * 3), uvOut = uv ? new Float32Array(count * 2) : null, nmOut = mesh.normals ? new Float32Array(count * 3) : null;
  for (let i = 0; i < n; i++) {
    const k = keep[i];
    if (k < 0) continue;
    positions.set(pos.subarray(i * 3, i * 3 + 3), k * 3);
    if (uvOut) uvOut.set(uv.subarray(i * 2, i * 2 + 2), k * 2);
    if (nmOut) nmOut.set(mesh.normals.subarray(i * 3, i * 3 + 3), k * 3);
  }
  const index = Uint32Array.from(tris, (i) => keep[i]);
  const out = { positions, index, merged: n - m.kept, degenerate, unused: Math.max(0, m.kept - count) };
  return { ...out, ...(uvOut ? { uv: uvOut } : {}), ...(nmOut ? { normals: nmOut } : {}) };
}

/**
 * Turns every triangle around (swaps two corners), so the front side becomes the back side. Positions and uv do not move.
 * @param {Uint32Array | number[]} index triangle corners
 * @returns {Uint32Array} a new list
 */
export function flipWinding(index) {
  const out = Uint32Array.from(index);
  for (let t = 0; t + 2 < out.length; t += 3) { const b = out[t + 1]; out[t + 1] = out[t + 2]; out[t + 2] = b; }
  return out;
}

/**
 * Makes the winding the same over every connected piece, so no triangle faces the other way from its neighbours, and (for
 * a closed piece, with `outward`) points it away from the inside (Blender's Recalculate Outside, Max's Unify Normals).
 * Pieces are found through shared edges (corners at the same place count as one, so texture seams do not cut a piece);
 * an edge that more than two triangles share is not followed. An open piece (with a border) has no inside, so its
 * direction is kept as its first triangle has it.
 *
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {Uint32Array} idx triangle corners
 * @param {boolean} [outward] turn closed pieces so they face out (default true)
 * @returns {{index: Uint32Array, flipped: number, pieces: number}} `flipped`: triangles that were turned
 */
export function unifyWinding(positions, idx, outward = true) {
  const n = positions.length / 3, tc = idx.length / 3, w = weld(positions, n);
  const ek = (a, b) => (a < b ? a * n + b : b * n + a);
  /** edge -> triangles (flat: tri, directed 0/1 where 1 means a -> b has the smaller place first) */
  const edges = new Map();
  const dirs = new Array(tc);
  for (let t = 0; t < tc; t++) {
    dirs[t] = [];
    for (let k = 0; k < 3; k++) {
      const a = w[idx[t * 3 + k]], b = w[idx[t * 3 + (k + 1) % 3]];
      const key = ek(a, b), fwd = a < b ? 1 : 0;
      dirs[t].push([key, fwd]);
      const l = edges.get(key);
      if (l) l.push(t, fwd); else edges.set(key, [t, fwd]);
    }
  }
  const flip = new Int8Array(tc).fill(-1);
  let pieces = 0;
  for (let s = 0; s < tc; s++) {
    if (flip[s] >= 0) continue;
    pieces++;
    flip[s] = 0;
    const queue = [s], members = [];
    let closed = true;
    for (let q = 0; q < queue.length; q++) {
      const t = queue[q];
      members.push(t);
      for (const [key, fwd] of dirs[t]) {
        const l = edges.get(key);
        if (l.length !== 4) { closed = false; continue; } // a border, or an edge of three or more: not followed
        const u = l[0] === t ? l[2] : l[0], ufwd = l[0] === t ? l[3] : l[1];
        // Consistent neighbours run their shared edge in opposite directions (after both are flipped or not as decided).
        const mine = flip[t] ? 1 - fwd : fwd, theirs = ufwd;
        const need = mine === theirs ? 1 : 0;
        if (flip[u] < 0) { flip[u] = need; queue.push(u); }
      }
    }
    if (outward && closed) {
      let vol = 0;
      for (const t of members) {
        let a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
        if (flip[t]) { const x = b; b = c; c = x; }
        vol += positions[a * 3] * (positions[b * 3 + 1] * positions[c * 3 + 2] - positions[b * 3 + 2] * positions[c * 3 + 1])
          - positions[a * 3 + 1] * (positions[b * 3] * positions[c * 3 + 2] - positions[b * 3 + 2] * positions[c * 3])
          + positions[a * 3 + 2] * (positions[b * 3] * positions[c * 3 + 1] - positions[b * 3 + 1] * positions[c * 3]);
      }
      if (vol < 0) for (const t of members) flip[t] ^= 1;
    }
  }
  const out = Uint32Array.from(idx);
  let flipped = 0;
  for (let t = 0; t < tc; t++) if (flip[t] === 1) {
    flipped++;
    const b = out[t * 3 + 1]; out[t * 3 + 1] = out[t * 3 + 2]; out[t * 3 + 2] = b;
  }
  return { index: out, flipped, pieces };
}

/**
 * Recalculates the front sides of a mesh (see `unifyWinding`); the corners and uv are not touched.
 * @param {{positions: Float32Array, index?: Uint32Array | null}} mesh
 * @param {boolean} [outward] turn closed pieces to face out (default true)
 * @returns {{index: Uint32Array, flipped: number, pieces: number}}
 * @throws {CleanError} for a broken mesh or too many triangles
 */
export function recalcNormals(mesh, outward = true) {
  const idx = check(mesh);
  return unifyWinding(mesh.positions, idx, outward);
}

/**
 * Turns the normals that point to the wrong side after the winding changed (Blender keeps normals and faces in step):
 * a corner whose normal disagrees with the front sides of the triangles around it gets its normal reversed.
 * @param {Float32Array} normals x,y,z per corner (not changed)
 * @param {ArrayLike<number>} positions x,y,z per corner
 * @param {Uint32Array} index triangle corners, in their new winding
 * @returns {Float32Array} a new array
 */
export function orientNormals(normals, positions, index) {
  const sum = new Float32Array(positions.length);
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const f = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) sum[i * 3 + k] += f[k];
  }
  const out = Float32Array.from(normals);
  for (let i = 0; i < out.length / 3; i++) if (out[i * 3] * sum[i * 3] + out[i * 3 + 1] * sum[i * 3 + 1] + out[i * 3 + 2] * sum[i * 3 + 2] < 0) for (let k = 0; k < 3; k++) out[i * 3 + k] = -out[i * 3 + k];
  return out;
}

/** Twice the signed area of the 2D triangle (a, b, c): positive when it turns counter-clockwise. */
function cross2(a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }
/** Whether two 2D points are the same place. */
function same2(a, b) { return a[0] === b[0] && a[1] === b[1]; }
/** Whether 2D point `q` lies inside polygon `Q` (even-odd rule). */
function inPoly(q, Q) {
  let inside = false;
  for (let i = 0, j = Q.length - 1; i < Q.length; j = i++) {
    if ((Q[i][1] > q[1]) !== (Q[j][1] > q[1]) && q[0] < ((Q[j][0] - Q[i][0]) * (q[1] - Q[i][1])) / (Q[j][1] - Q[i][1]) + Q[i][0]) inside = !inside;
  }
  return inside;
}
/** The signed area of a 2D polygon (positive = counter-clockwise). */
function polyArea(Q) {
  let s = 0;
  for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}

/**
 * The plane a polygon of 3D points lies in: its Newell normal `N` (the way its front side faces) and the two axes
 * (`iu`, `iv`, `flip`) that project it to 2D counter-clockwise. null when the polygon has no area.
 */
function planeFrame(P) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
  const nl = Math.hypot(nx, ny, nz);
  if (!(nl > 1e-20)) return null;
  const N = [nx / nl, ny / nl, nz / nl], ax = Math.abs(N[0]) > Math.abs(N[1]) && Math.abs(N[0]) > Math.abs(N[2]) ? 0 : Math.abs(N[1]) > Math.abs(N[2]) ? 1 : 2;
  const [iu, iv] = ax === 0 ? [1, 2] : ax === 1 ? [2, 0] : [0, 1];
  return { N, iu, iv, flip: N[ax] < 0 ? -1 : 1 };
}

/**
 * Finds the islands among border loops: a loop whose corners lie on the plane of another loop, inside it, and run the other
 * way round (the border of a floating patch inside a hole, not a second hole). Returns, per ring, the index of the ring
 * around it (the smallest one) or -1. An island never holds islands itself.
 */
function nestIslands(rings, tol) {
  const parent = rings.map((r, i) => {
    let best = -1, bestArea = Infinity;
    rings.forEach((o, j) => {
      if (i === j || !o.fr || !r.fr) return;
      const { N, iu, iv, flip } = o.fr, to2 = (p) => [p[iu] * flip, p[iv]], p0 = o.P[0];
      if (!r.P.every((p) => Math.abs((p[0] - p0[0]) * N[0] + (p[1] - p0[1]) * N[1] + (p[2] - p0[2]) * N[2]) <= tol)) return;
      const Qi = r.P.map(to2), Qo = o.P.map(to2);
      if (polyArea(Qi) >= 0 || !Qi.every((q) => inPoly(q, Qo))) return;
      const a = polyArea(Qo);
      if (a < bestArea) { bestArea = a; best = j; }
    });
    return best;
  });
  return parent.map((p) => (p >= 0 && parent[p] < 0 ? p : -1));
}

/**
 * Joins an outer loop and the island loops inside it into one polygon by bridges (a pair of corners, one on the ring and one
 * on the island, joined by an edge that crosses nothing and runs through the open area; the bridge is walked both ways).
 * @returns {{poly: number[], P: number[][]} | null} the corner ids and places, or null when no bridge is free
 */
function bridgeIslands(outer, holes) {
  const fr = outer.fr, to2 = (p) => [p[fr.iu] * fr.flip, p[fr.iv]];
  const entry = (r) => r.poly.map((v, i) => ({ v, p: r.P[i], q: to2(r.P[i]) }));
  let ring = entry(outer);
  const outerQ = ring.map((e) => e.q), pending = holes.map(entry), holeQs = pending.map((h) => h.map((e) => e.q));
  const crosses = (p, q, list) => {
    for (let i = 0; i < list.length; i++) {
      const c = list[i].q, d = list[(i + 1) % list.length].q;
      if (same2(c, p) || same2(c, q) || same2(d, p) || same2(d, q)) continue;
      if (cross2(p, q, c) * cross2(p, q, d) < 0 && cross2(c, d, p) * cross2(c, d, q) < 0) return true;
    }
    return false;
  };
  while (pending.length) {
    const pairs = [];
    pending.forEach((h, hi) => h.forEach((e, a) => ring.forEach((r, b) => pairs.push({ hi, a, b, d: (e.q[0] - r.q[0]) ** 2 + (e.q[1] - r.q[1]) ** 2 }))));
    pairs.sort((x, y) => x.d - y.d);
    const hit = pairs.find(({ hi, a, b }) => {
      const p = pending[hi][a].q, q = ring[b].q, mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      return inPoly(mid, outerQ) && !holeQs.some((H) => inPoly(mid, H)) && !crosses(p, q, ring) && !pending.some((h) => crosses(p, q, h));
    });
    if (!hit) return null;
    const hole = pending.splice(hit.hi, 1)[0], turned = [...hole.slice(hit.a), ...hole.slice(0, hit.a), hole[hit.a]];
    ring = [...ring.slice(0, hit.b + 1), ...turned, ...ring.slice(hit.b)];
  }
  return { poly: ring.map((e) => e.v), P: ring.map((e) => e.p) };
}

/**
 * Closes the holes of a mesh (Blender's Fill Holes, Max's Cap Holes): every loop of open border edges that is `maxEdges` long
 * or shorter gets a cap of triangles (ear clipping on the loop's own plane, so a concave hole is capped without folding;
 * a fan when clipping cannot go on). The cap faces the way the mesh's front side needs it to close the surface (its edges
 * run the opposite way to the border's). The cap's corners are new (so it can be shaded flat): they copy the border corners'
 * place and uv, and take the cap's own normal. Borders that touch themselves, or loops that are too long, are left open and
 * counted. Pure: the old arrays are untouched.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array, normals?: Float32Array}} mesh
 * A border loop with another loop inside it on the same plane (an island: a floating patch in the hole) is bridged to it, so
 * the cap covers only the ring between them, not the island.
 * @param {{maxEdges?: number, smooth?: number}} [o]  `maxEdges` 3-1000, default 64. `smooth` 0-1 (default 0 = off): every cap
 *   triangle gets an inner corner that is relaxed toward its neighbours (in the cap's plane), so the cap is not one flat sliver fan.
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, filled: number, added: number, left: number, islands: number}}
 *   `filled` holes closed, `added` triangles added, `left` loops not closed, `islands` island loops bridged
 * @throws {CleanError} for an unusable or too big mesh
 */
export function fillHoles(mesh, o = {}) {
  const idx = check(mesh), n = mesh.positions.length / 3, pos = mesh.positions, w = weld(pos, n);
  const maxEdges = Math.min(1000, Math.max(3, Math.round(Number(o.maxEdges) || 64)));
  // Edges as undirected counts, and directed border edges (those used once overall).
  const count = new Map();
  const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = w[idx[t + j]], b = w[idx[t + (j + 1) % 3]];
    if (a !== b) count.set(key(a, b), (count.get(key(a, b)) ?? 0) + 1);
  }
  const next = new Map(), corner = new Map(); // welded a -> list of [welded b, corner of a]
  for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) {
    const ca = idx[t + j], cb = idx[t + (j + 1) % 3], a = w[ca], b = w[cb];
    if (a === b || count.get(key(a, b)) !== 1) continue;
    (next.get(a) ?? next.set(a, []).get(a)).push(b);
    if (!corner.has(a)) corner.set(a, ca);
  }
  const used = new Set(), loops = [];
  let left = 0;
  for (const start of [...next.keys()]) {
    for (const first of next.get(start)) {
      if (used.has(`${start}>${first}`)) continue;
      const loop = [start];
      let cur = first, ok = true;
      used.add(`${start}>${first}`);
      while (cur !== start) {
        loop.push(cur);
        const outs = next.get(cur);
        if (!outs || outs.length !== 1 || loop.length > count.size) { ok = false; break; } // a pinch (two ways on)
        used.add(`${cur}>${outs[0]}`);
        cur = outs[0];
        if (loop.includes(cur) && cur !== start) { ok = false; break; }
      }
      if (ok && loop.length >= 3 && loop.length <= maxEdges) loops.push(loop); else left++; // too long loops stay open
    }
  }
  const outPos = [], outUv = mesh.uv ? [] : null, outNm = mesh.normals ? [] : null, tris = Array.from(idx);
  let nextCorner = n, added = 0, islands = 0, filled = 0;
  const smooth = Math.min(1, Math.max(0, Number(o.smooth) || 0));
  // The cap runs against the border: reversed loop. A loop of the same plane, turned the other way, inside another one is an island.
  const rings = loops.map((loop) => { const poly = [...loop].reverse(), P = poly.map((v) => [pos[corner.get(v) * 3], pos[corner.get(v) * 3 + 1], pos[corner.get(v) * 3 + 2]]); return { poly, P, fr: planeFrame(P) }; });
  const parentOf = nestIslands(rings, meshSize(pos) * 1e-4);
  for (let li = 0; li < rings.length; li++) {
    if (parentOf[li] >= 0) continue;
    let poly = rings[li].poly, P = rings[li].P;
    const holes = rings.map((_, k) => k).filter((k) => parentOf[k] === li);
    if (holes.length) {
      const merged = bridgeIslands(rings[li], holes.map((k) => rings[k]));
      if (!merged) { left++; continue; } // no clear way across: leave it open rather than cover the island
      poly = merged.poly; P = merged.P; islands += holes.length;
    }
    const fr = planeFrame(P);
    if (!fr) { left++; continue; }
    const { N, iu, iv, flip } = fr;
    const Q = P.map((p) => [p[iu] * flip, p[iv]]); // 2D, counter-clockwise for the cap's front side
    const rest = P.map((_, i) => i), cap = [];
    let guard = 0;
    while (rest.length > 3 && guard++ < 4 * P.length) {
      let clipped = false;
      for (let r = 0; r < rest.length; r++) {
        const i0 = rest[(r + rest.length - 1) % rest.length], i1 = rest[r], i2 = rest[(r + 1) % rest.length];
        if (cross2(Q[i0], Q[i1], Q[i2]) <= 1e-12) continue; // a reflex or flat corner is no ear
        const inside = rest.some((k) => k !== i0 && k !== i1 && k !== i2 && !same2(Q[k], Q[i0]) && !same2(Q[k], Q[i1]) && !same2(Q[k], Q[i2]) && cross2(Q[i0], Q[i1], Q[k]) >= 0 && cross2(Q[i1], Q[i2], Q[k]) >= 0 && cross2(Q[i2], Q[i0], Q[k]) >= 0);
        if (inside) continue;
        cap.push([i0, i1, i2]); rest.splice(r, 1); clipped = true; break;
      }
      if (!clipped) break;
    }
    if (rest.length > 3) for (let k = 1; k + 1 < rest.length; k++) cap.push([rest[0], rest[k], rest[k + 1]]); // stuck: a fan
    else if (rest.length === 3) cap.push([rest[0], rest[1], rest[2]]);
    const base = nextCorner;
    nextCorner += poly.length;
    poly.forEach((v, i) => {
      outPos.push(P[i][0], P[i][1], P[i][2]);
      const c = corner.get(v);
      if (outUv) outUv.push(mesh.uv[c * 2], mesh.uv[c * 2 + 1]);
      if (outNm) outNm.push(N[0], N[1], N[2]);
    });
    filled++;
    if (!smooth) { for (const [a, b, c] of cap) { tris.push(base + a, base + b, base + c); added++; } continue; }
    // Smoothing: each cap triangle gets an inner corner, relaxed toward its triangle's corners and the inner corners next to it.
    const M = cap.map(([a, b, c]) => [0, 1, 2].map((k) => (P[a][k] + P[b][k] + P[c][k]) / 3));
    const edgeTris = new Map();
    cap.forEach((t, k) => { for (let j = 0; j < 3; j++) { const e = t[j] < t[(j + 1) % 3] ? `${t[j]}|${t[(j + 1) % 3]}` : `${t[(j + 1) % 3]}|${t[j]}`; (edgeTris.get(e) ?? edgeTris.set(e, []).get(e)).push(k); } });
    const near = cap.map((_, k) => [...edgeTris.values()].filter((l) => l.length === 2 && l.includes(k)).map((l) => (l[0] === k ? l[1] : l[0])));
    const to2 = (p) => [p[iu] * flip, p[iv]];
    for (let pass = 0; pass < 3; pass++) {
      const moved = M.map((m, k) => {
        const [a, b, c] = cap[k], list = [P[a], P[b], P[c], ...near[k].map((j) => M[j])];
        const t = [0, 1, 2].map((d) => list.reduce((s, p) => s + p[d], 0) / list.length), cand = m.map((x, d) => x + (t[d] - x) * smooth * 0.5), q = to2(cand);
        const good = cross2(Q[a], Q[b], q) > 1e-12 && cross2(Q[b], Q[c], q) > 1e-12 && cross2(Q[c], Q[a], q) > 1e-12; // stays inside its triangle
        return good ? cand : m;
      });
      M.splice(0, M.length, ...moved);
    }
    cap.forEach(([a, b, c], k) => {
      const m = nextCorner++;
      outPos.push(M[k][0], M[k][1], M[k][2]);
      if (outUv) { const ua = corner.get(poly[a]), ub = corner.get(poly[b]), uc = corner.get(poly[c]); for (let d = 0; d < 2; d++) outUv.push((mesh.uv[ua * 2 + d] + mesh.uv[ub * 2 + d] + mesh.uv[uc * 2 + d]) / 3); }
      if (outNm) outNm.push(N[0], N[1], N[2]);
      tris.push(base + a, base + b, m, base + b, base + c, m, base + c, base + a, m);
      added += 3;
    });
  }
  const positions = new Float32Array(pos.length + outPos.length);
  positions.set(pos); positions.set(outPos, pos.length);
  const out = { positions, index: Uint32Array.from(tris), filled, added, left, islands };
  if (outUv) { const uv = new Float32Array(mesh.uv.length + outUv.length); uv.set(mesh.uv); uv.set(outUv, mesh.uv.length); out.uv = uv; }
  if (outNm) { const nm = new Float32Array(mesh.normals.length + outNm.length); nm.set(mesh.normals); nm.set(outNm, mesh.normals.length); out.normals = nm; }
  return out;
}

/**
 * Removes loose pieces (Blender's Select Loose + Delete, Max's Remove Isolated): the groups of triangles that touch nothing
 * else (joined through corners at the same place) and have fewer than `minTris` triangles, or less than `minShare` of the
 * biggest piece's triangles, go; corners no triangle uses go with them. The biggest piece always stays.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array, normals?: Float32Array}} mesh
 * @param {{minTris?: number, minShare?: number}} [o]  `minTris` default 0 (off), `minShare` 0-1 default 0.1 (pieces under 10% of the biggest)
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, pieces: number, removed: number, trisRemoved: number}}
 *   `pieces` before, `removed` pieces dropped
 * @throws {CleanError} for an unusable or too big mesh
 */
export function removeLoose(mesh, o = {}) {
  const idx = check(mesh), n = mesh.positions.length / 3, w = weld(mesh.positions, n), tc = idx.length / 3;
  const parent = new Int32Array(n).map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); };
  for (let t = 0; t < tc; t++) { join(w[idx[t * 3]], w[idx[t * 3 + 1]]); join(w[idx[t * 3 + 1]], w[idx[t * 3 + 2]]); }
  const size = new Map();
  for (let t = 0; t < tc; t++) { const r = find(w[idx[t * 3]]); size.set(r, (size.get(r) ?? 0) + 1); }
  const biggest = Math.max(0, ...size.values()), minTris = Math.max(0, Math.round(Number(o.minTris) || 0));
  const minShare = Math.min(1, Math.max(0, Number.isFinite(Number(o.minShare)) ? Number(o.minShare) : 0.1));
  const limit = Math.max(minTris, Math.ceil(biggest * minShare));
  const drop = new Set();
  for (const [r, c] of size) if (c < limit && c < biggest) drop.add(r);
  if (!drop.size) return { positions: mesh.positions, index: Uint32Array.from(idx), ...(mesh.uv ? { uv: mesh.uv } : {}), ...(mesh.normals ? { normals: mesh.normals } : {}), pieces: size.size, removed: 0, trisRemoved: 0 };
  const keepTris = [];
  let trisRemoved = 0;
  for (let t = 0; t < tc; t++) { if (drop.has(find(w[idx[t * 3]]))) trisRemoved++; else keepTris.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); }
  const keep = new Int32Array(n).fill(-1);
  let count = 0;
  for (const i of keepTris) if (keep[i] < 0) keep[i] = count++;
  const positions = new Float32Array(count * 3), uv = mesh.uv ? new Float32Array(count * 2) : null, nm = mesh.normals ? new Float32Array(count * 3) : null;
  for (let i = 0; i < n; i++) {
    const k = keep[i];
    if (k < 0) continue;
    positions.set(mesh.positions.subarray(i * 3, i * 3 + 3), k * 3);
    if (uv) uv.set(mesh.uv.subarray(i * 2, i * 2 + 2), k * 2);
    if (nm) nm.set(mesh.normals.subarray(i * 3, i * 3 + 3), k * 3);
  }
  return { positions, index: Uint32Array.from(keepTris, (i) => keep[i]), ...(uv ? { uv } : {}), ...(nm ? { normals: nm } : {}), pieces: size.size, removed: drop.size, trisRemoved };
}

/**
 * Repairs non-manifold geometry so every edge has at most two faces: a triangle that is there twice (same three places) is
 * dropped; at every corner where two or more fans of triangles meet (a bow-tie, two cubes touching at a corner, or the
 * faces around an edge that more than two triangles share) each extra fan gets its own copy of the corner. Texture seams
 * and hard edges are untouched (corners are only added, never merged). Pure: the old arrays are untouched.
 *
 * @param {{positions: Float32Array, index?: Uint32Array | null, uv?: Float32Array, normals?: Float32Array}} mesh
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, doubles: number, edges: number, pinched: number, added: number}}
 *   `doubles` repeated triangles dropped, `edges` edges that had more than two faces, `pinched` corners where fans met,
 *   `added` corners added
 * @throws {CleanError} for an unusable or too big mesh
 */
export function repairNonManifold(mesh) {
  const idx = check(mesh), n = mesh.positions.length / 3, w = weld(mesh.positions, n);
  const seen = new Set(), tris = [];
  let doubles = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const c = [idx[t], idx[t + 1], idx[t + 2]], a = w[c[0]], b = w[c[1]], d = w[c[2]];
    if (a !== b && b !== d && a !== d) {
      const k = [a, b, d].sort((x, y) => x - y).join("|");
      if (seen.has(k)) { doubles++; continue; }
      seen.add(k);
    }
    tris.push(c);
  }
  const live = (c) => w[c[0]] !== w[c[1]] && w[c[1]] !== w[c[2]] && w[c[0]] !== w[c[2]];
  const edgeCount = new Map(), around = new Map(); // edge -> triangles; welded corner -> triangles
  tris.forEach((c, k) => {
    if (!live(c)) return;
    for (let j = 0; j < 3; j++) {
      const a = w[c[j]], b = w[c[(j + 1) % 3]], e = a < b ? `${a}|${b}` : `${b}|${a}`;
      (edgeCount.get(e) ?? edgeCount.set(e, []).get(e)).push(k);
      (around.get(a) ?? around.set(a, []).get(a)).push(k);
    }
  });
  const wt = tris.map((c) => c.map((x) => w[x])); // welded corners per triangle (`tris` changes below)
  let edges = 0, pinched = 0;
  for (const l of edgeCount.values()) if (l.length > 2) edges++;
  const copies = [], made = new Map(); // source corners of the new ones; `${welded}|${fan}` -> new corner
  for (const [v, list] of around) {
    const L = [...new Set(list)];
    if (L.length < 2) continue;
    // Triangles at v are one fan when they follow each other across edges that exactly two triangles share.
    const group = new Map(L.map((k) => [k, k]));
    const find = (k) => { while (group.get(k) !== k) k = group.get(k); return k; };
    const byOther = new Map();
    for (const k of L) for (const u of wt[k]) { if (u !== v) (byOther.get(u) ?? byOther.set(u, []).get(u)).push(k); }
    for (const [u, l] of byOther) {
      const e = u < v ? `${u}|${v}` : `${v}|${u}`;
      if (l.length === 2 && edgeCount.get(e).length === 2) group.set(find(l[0]), find(l[1]));
    }
    const roots = [...new Set(L.map(find))];
    if (roots.length < 2) continue;
    pinched++;
    for (const k of L) {
      const r = find(k);
      if (r === roots[0]) continue;
      const j = wt[k].indexOf(v), key = `${v}|${r}`;
      if (!made.has(key)) { made.set(key, n + copies.length); copies.push(tris[k][j]); }
      tris[k][j] = made.get(key);
    }
  }
  const total = n + copies.length, positions = new Float32Array(total * 3);
  positions.set(mesh.positions);
  copies.forEach((s, i) => positions.set(mesh.positions.subarray(s * 3, s * 3 + 3), (n + i) * 3));
  const out = { positions, index: Uint32Array.from(tris.flat()), doubles, edges, pinched, added: copies.length };
  if (mesh.uv) { out.uv = new Float32Array(total * 2); out.uv.set(mesh.uv); copies.forEach((s, i) => out.uv.set(mesh.uv.subarray(s * 2, s * 2 + 2), (n + i) * 2)); }
  if (mesh.normals) { out.normals = new Float32Array(total * 3); out.normals.set(mesh.normals); copies.forEach((s, i) => out.normals.set(mesh.normals.subarray(s * 3, s * 3 + 3), (n + i) * 3)); }
  return out;
}

/** The operations the panel and the chat tool offer, in the order of the panel. */
export const OPS = ["clean", "recalc", "flip", "fill", "loose", "manifold"];

/**
 * The operation a sentence asks for ("merge by distance", "flip normals", "fix the normals", "אחד קודקודים"), or null
 * when it is not about clean-up. Hebrew and English.
 * @param {string} words
 * @returns {string | null} one of OPS ("fill" for "fill holes", "loose" for "remove loose pieces", "manifold" for "fix non-manifold edges")
 */
export function opFromWords(words) {
  const w = String(words).toLowerCase();
  if (/manifold|bow-?tie|pinched|סעפת/.test(w)) return "manifold";
  if (/flip|invert|reverse|הפוך|היפוך|הפך/.test(w) && /normal|face|side|winding|נורמל|פאה|פאות|כיוון/.test(w)) return "flip";
  if (/recalc|recompute|fix|unify|consistent|outside|outward|תקן|חשב מחדש|אחד.*נורמל|נורמלים.*(החוצה|תקינ)/.test(w) && /normal|face|winding|נורמל|פאות|כיוון/.test(w)) return "recalc";
  if (/fill (the )?holes?|cap (the )?holes?|close (the )?holes?|סגור (את ה)?חור|מלא (את ה)?חור|חורים/.test(w)) return "fill";
  if (/loose|isolated|floating|stray|debris|מנותק|צף|פסולת/.test(w)) return "loose";
  if (/merge|weld|clean ?up|cleanup|remove doubles|degenerate|duplicate (vert|corner)|מזג|איחוד קודקודים|אחד קודקודים|ניקוי|נקה|כפולים/.test(w)) return "clean";
  return null;
}
