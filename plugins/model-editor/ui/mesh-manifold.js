// Non-manifold repair for a triangle mesh: finds edges shared by more than two faces and bow-tie corners (a corner whose
// faces form several separate fans) and fixes both by splitting the corner (copying it for each extra face or fan).
// Nothing here changes its input; the function returns new arrays. The tests (packages/core/src/mesh-manifold.test.ts) run this file.
// Plain browser module, no dependencies.

/**
 * Key of an undirected edge.
 * @param {number} a corner index
 * @param {number} b corner index
 * @returns {string}
 */
function edgeKey(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

/**
 * Makes a mesh manifold by splitting corners. First every edge with more than two faces keeps its first two faces and gives
 * each further face its own copy of the edge's two corners (the edge becomes a border there). Then every corner whose faces
 * form more than one fan (connected through shared edges) keeps the first fan and gives each other fan its own copy of the corner.
 * Copies take over uv and normal of the corner they come from. Texture seams, hard edges and good geometry are not touched.
 * @param {{positions: Float32Array, index?: Uint32Array, uv?: Float32Array, normals?: Float32Array}} mesh
 * @returns {{positions: Float32Array, index: Uint32Array, uv?: Float32Array, normals?: Float32Array, edges: number, corners: number, split: number}}
 *   `edges` non-manifold edges fixed, `corners` bow-tie corners fixed, `split` corner copies added (0: nothing was wrong)
 */
export function repairNonManifold(mesh) {
  const count = mesh.positions.length / 3;
  const src = mesh.index ?? Uint32Array.from({ length: count }, (_, i) => i);
  const tris = [];
  for (let t = 0; t + 2 < src.length; t += 3) tris.push([src[t], src[t + 1], src[t + 2]]);
  const from = []; // for each copy, the corner it was copied from
  const copy = (v) => { from.push(v); return count + from.length - 1; };

  // 1. edges with more than two faces
  const faces = new Map();
  tris.forEach((tri, f) => {
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k + 1) % 3];
      if (a === b) continue;
      const key = edgeKey(a, b);
      const list = faces.get(key);
      if (list) list.push(f); else faces.set(key, [f]);
    }
  });
  let edges = 0;
  for (const [key, list] of faces) {
    if (list.length < 3) continue;
    edges++;
    const [a, b] = key.split(",").map(Number);
    for (const f of list.slice(2)) {
      const tri = tris[f];
      if (!tri.includes(a) || !tri.includes(b)) continue;
      const na = copy(a), nb = copy(b);
      tri[tri.indexOf(a)] = na;
      tri[tri.indexOf(b)] = nb;
    }
  }

  // 2. bow-tie corners: faces around one corner that do not touch through an edge
  const around = new Map();
  tris.forEach((tri, f) => { for (const v of tri) { const l = around.get(v); if (l) l.push(f); else around.set(v, [f]); } });
  let corners = 0;
  for (const [v, list] of around) {
    if (list.length < 2) continue;
    const parent = list.map((_, i) => i);
    const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    const byNeighbour = new Map(); // other end of an edge at v -> first face seen
    list.forEach((f, i) => {
      for (const w of tris[f]) {
        if (w === v) continue;
        const j = byNeighbour.get(w);
        if (j === undefined) byNeighbour.set(w, i); else parent[find(i)] = find(j);
      }
    });
    const fans = new Map();
    list.forEach((f, i) => { const r = find(i); const l = fans.get(r); if (l) l.push(f); else fans.set(r, [f]); });
    if (fans.size < 2) continue;
    corners++;
    let first = true;
    for (const fan of fans.values()) {
      if (first) { first = false; continue; }
      const nv = copy(v);
      for (const f of fan) { const tri = tris[f]; tri[tri.indexOf(v)] = nv; }
    }
  }

  const total = count + from.length;
  const grow = (arr, size) => {
    if (!arr) return arr;
    const out = new Float32Array(total * size);
    out.set(arr);
    from.forEach((v, i) => { for (let k = 0; k < size; k++) out[(count + i) * size + k] = arr[v * size + k]; });
    return out;
  };
  // a copy of a copy has to look at the original corner's data, so resolve the chain first
  for (let i = 0; i < from.length; i++) while (from[i] >= count) from[i] = from[from[i] - count];
  const index = new Uint32Array(tris.length * 3);
  tris.forEach((tri, f) => index.set(tri, f * 3));
  const r = { positions: grow(mesh.positions, 3), index, edges, corners, split: from.length };
  if (mesh.uv) r.uv = grow(mesh.uv, 2);
  if (mesh.normals) r.normals = grow(mesh.normals, 3);
  return r;
}
