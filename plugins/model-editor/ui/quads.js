// The 3D editor's Tris to Quads (like Blender's) as pure logic (no three.js, no DOM): neighbouring triangles that lie
// almost flat together are paired into quads. A pair is joined when the shared edge is the longest edge of both
// triangles, the two normals differ by less than the limit, the quad is convex, and (keepSeams) the texture does not jump
// across the shared edge. Pairs are taken greedily, best score first, ties by triangle number, so the result is the same
// every time. A mesh is { positions: Float32Array|number[], index?: Uint32Array|number[], uv?: Float32Array|number[] }.
// Nothing calls this yet. The tests (packages/core/src/model-quads.test.ts) run this file.

const EPS = 1e-9;

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function len(a) { return Math.sqrt(dot(a, a)); }

/**
 * Pairs triangles into quads.
 *
 * @param mesh - `{ positions, index?, uv? }`; without an index every three corners are a triangle.
 * @param o - `{ maxAngleDeg: 40, keepSeams: true }`: the largest angle between the two normals, and whether a texture jump
 *   across the shared edge keeps the two triangles apart.
 * @returns `{ quads: [[a,b,c,d]...], tris: [[a,b,c]...] }` with vertex numbers of the mesh. A quad's corners go round
 *   the quad, and its first and third corner are the shared edge's ends, so `quadsToTriangles` gives back the same two triangles.
 */
export function trisToQuads(mesh, o = {}) {
  const maxAngleDeg = Number.isFinite(o.maxAngleDeg) ? o.maxAngleDeg : 40;
  const keepSeams = o.keepSeams !== false;
  const pos = mesh.positions;
  const uv = mesh.uv && mesh.uv.length >= (pos.length / 3) * 2 ? mesh.uv : null;
  const n = mesh.index ? mesh.index.length : Math.floor(pos.length / 3);
  const tris = [];
  for (let i = 0; i + 2 < n; i += 3) tris.push(mesh.index ? [mesh.index[i], mesh.index[i + 1], mesh.index[i + 2]] : [i, i + 1, i + 2]);
  const P = (v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  // Corners at the same place count as one (a texture seam splits them in the index).
  const ids = new Map();
  const weldId = (v) => {
    const key = `${pos[v * 3]},${pos[v * 3 + 1]},${pos[v * 3 + 2]}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  const w = tris.map((t) => t.map(weldId));
  const normals = tris.map((t) => cross(sub(P(t[1]), P(t[0])), sub(P(t[2]), P(t[0]))));
  const edges = new Map(); // "a|b" (welded, directed) -> [triangle, corner of the edge's start]
  const dup = new Set();
  w.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      const key = `${t[k]}|${t[(k + 1) % 3]}`;
      if (edges.has(key)) dup.add(key); else edges.set(key, [i, k]);
    }
  });
  const cosLimit = Math.cos((maxAngleDeg * Math.PI) / 180);
  const uvAt = (v) => [uv[v * 2], uv[v * 2 + 1]];
  const candidates = [];
  edges.forEach(([i, k], key) => {
    const [a, b] = key.split("|");
    const other = edges.get(`${b}|${a}`);
    if (!other || other[0] <= i || dup.has(key) || dup.has(`${b}|${a}`)) return;
    const j = other[0];
    const t1 = tris[i], t2 = tris[j];
    const p = t1[k], q = t1[(k + 1) % 3], r1 = t1[(k + 2) % 3];
    const kj = other[1]; // in t2 the edge runs q -> p
    const q2 = t2[kj], p2 = t2[(kj + 1) % 3], r2 = t2[(kj + 2) % 3];
    const l1 = len(normals[i]), l2 = len(normals[j]);
    if (l1 < EPS || l2 < EPS) return;
    const shared = len(sub(P(p), P(q)));
    for (const t of [t1, t2]) {
      for (let e = 0; e < 3; e++) if (len(sub(P(t[e]), P(t[(e + 1) % 3]))) > shared * (1 + 1e-6) + EPS) return;
    }
    const c = dot(normals[i], normals[j]) / (l1 * l2);
    if (c < cosLimit) return;
    if (keepSeams && uv) {
      const same = (x, y) => Math.abs(uvAt(x)[0] - uvAt(y)[0]) < 1e-6 && Math.abs(uvAt(x)[1] - uvAt(y)[1]) < 1e-6;
      if (!same(p, p2) || !same(q, q2)) return;
    }
    // Convex: every corner of r1, p, r2, q turns the same way around the average normal.
    const quad = [p, r2, q, r1];
    const nn = [normals[i][0] / l1 + normals[j][0] / l2, normals[i][1] / l1 + normals[j][1] / l2, normals[i][2] / l1 + normals[j][2] / l2];
    let cornerCos = 0;
    for (let e = 0; e < 4; e++) {
      const a0 = P(quad[e]), a1 = P(quad[(e + 1) % 4]), a2 = P(quad[(e + 2) % 4]);
      const d1 = sub(a1, a0), d2 = sub(a2, a1);
      if (dot(cross(d1, d2), nn) <= EPS) return;
      cornerCos += Math.abs(dot(d1, d2)) / (len(d1) * len(d2));
    }
    // Lower is better: flatter, and closer to a rectangle.
    candidates.push({ i, j, quad, score: Math.acos(Math.min(1, c)) + cornerCos });
  });
  candidates.sort((x, y) => x.score - y.score || x.i - y.i || x.j - y.j);
  const used = new Set();
  const quads = [];
  const made = [];
  for (const cd of candidates) {
    if (used.has(cd.i) || used.has(cd.j)) continue;
    used.add(cd.i); used.add(cd.j);
    made.push(cd);
  }
  made.sort((x, y) => x.i - y.i);
  for (const cd of made) quads.push(cd.quad);
  return { quads, tris: tris.filter((_, i) => !used.has(i)) };
}

/**
 * Gives an index buffer back: each quad `[a,b,c,d]` becomes the triangles `(a,b,c)` and `(a,c,d)`, then the loose triangles follow.
 *
 * @param result - `{ quads, tris }` from `trisToQuads`.
 * @returns A `Uint32Array` index.
 */
export function quadsToTriangles(result) {
  const out = [];
  for (const [a, b, c, d] of result.quads || []) out.push(a, b, c, a, c, d);
  for (const t of result.tris || []) out.push(t[0], t[1], t[2]);
  return Uint32Array.from(out);
}
