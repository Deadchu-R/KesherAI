/* global TextDecoder */
// Reading OBJ and STL files as plain arrays (no three.js, no DOM), so the 3D editor keeps what those formats hold that
// three.js' own loaders drop. Tested in packages/core/src/mesh-import.test.ts.
//
// OBJ: Blender and Maya keep a file's quads and n-gons as faces; three.js' OBJLoader turns every face into triangles
// and forgets the rest. Here each object gets its triangles for drawing AND its faces as written (`polygons`: how many
// corners each face has, and the corners in order), so a quad stays a quad for the editor's tools and for export.
// Faces before the first `o`/`g` are kept (in an object named after the file), a corner without `vn` gets a normal
// worked out from the shape, a corner without `vt` gets (0, 0) when others have one, and each `usemtl` run becomes a
// group with its material, also inside one object.
//
// STL: a triangle soup (every triangle has its own three corners). Slicers and CAD tools (PrusaSlicer, MeshLab's
// "merge close vertices", Blender's "merge by distance") weld corners that sit together so the mesh is one connected
// surface; here that is done on import, at a distance given in the file's own units (`eps`), checked against the real
// distance, not a rounded grid. Binary and text STL are both read; a binary file's colours (VisCAM / SolidView, or
// Materialise's COLOR= header) are kept.

/** Limits that keep a phone from freezing: corners read from one file. */
export const LIMITS = { corners: 6_000_000 };

/** What the parsers throw as `error.code`: "input" (not that format) or "big". */
export class MeshImportError extends Error {
  constructor(code, message) { super(message); this.name = "MeshImportError"; this.code = code; }
}

/** Physical units a file's numbers can be in, and their size in metres (the editor's unit). */
export const UNIT_SCALE = { mm: 0.001, cm: 0.01, m: 1 };

/**
 * The unit a file most likely uses, from its largest side (in the file's own numbers): CAD and 3D-print files (STL)
 * are in millimetres unless the part is tiny; other files are in metres unless they are clearly too big for that.
 *
 * @param format - The file's extension.
 * @param biggest - The largest side of its bounding box.
 * @returns "mm", "cm" or "m".
 */
export function guessUnit(format, biggest) {
  if (format === "stl") return biggest > 2 ? "mm" : "m";
  return biggest > 500 ? "mm" : biggest > 50 ? "cm" : "m";
}

/** A face's index into a list: OBJ counts from 1, and a negative number counts back from the end. */
const at = (s, len) => {
  const n = parseInt(s, 10);
  return n < 0 ? len + n : n - 1;
};

/** Whether the triangle (a, b, c) faces the same way as the normal (nx, ny, nz). */
function sameSide(p, a, b, c, n) {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
  return (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] >= 0;
}

/** The face's own direction (Newell's method: right for any flat or nearly flat polygon, convex or not). */
function newell(p, f) {
  const n = [0, 0, 0];
  for (let i = 0; i < f.length; i++) {
    const a = f[i] * 3, b = f[(i + 1) % f.length] * 3;
    n[0] += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
    n[1] += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
    n[2] += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
  }
  return n;
}

/**
 * Triangles of one face, for drawing. A quad is cut along the diagonal that keeps both halves facing the face's way
 * (a dented quad cut along the wrong one folds over), the shorter one when both do; a larger face is fanned from the
 * corner where every triangle faces the face's way, else from its first corner.
 */
function triangulate(p, f, out) {
  if (f.length === 3) { out.push(f[0], f[1], f[2]); return; }
  const n = newell(p, f);
  if (f.length === 4) {
    const [a, b, c, d] = f;
    const ok02 = sameSide(p, a, b, c, n) && sameSide(p, a, c, d, n), ok13 = sameSide(p, b, c, d, n) && sameSide(p, b, d, a, n);
    const len = (i, j) => (p[i * 3] - p[j * 3]) ** 2 + (p[i * 3 + 1] - p[j * 3 + 1]) ** 2 + (p[i * 3 + 2] - p[j * 3 + 2]) ** 2;
    if (ok13 && (!ok02 || len(b, d) < len(a, c))) out.push(b, c, d, b, d, a);
    else out.push(a, b, c, a, c, d);
    return;
  }
  let s = 0;
  for (let k = 0; k < f.length; k++) {
    let all = true;
    for (let i = 1; i < f.length - 1 && all; i++) all = sameSide(p, f[k], f[(k + i) % f.length], f[(k + i + 1) % f.length], n);
    if (all) { s = k; break; }
  }
  for (let i = 1; i < f.length - 1; i++) out.push(f[s], f[(s + i) % f.length], f[(s + i + 1) % f.length]);
}

/**
 * Reads an OBJ file's text.
 *
 * @param text - The .obj text.
 * @param name - The name for faces written before any `o` or `g` (the file's name).
 * @returns `{ objects, mtllib }`. Each object is `{ name, positions, normals?, uvs?, index, polygons: { sizes, corners },
 *   groups: [{ start, count, material }], lines? }`: `index` holds the triangles (three corners each), `groups` cut it
 *   into `usemtl` runs (start and count in `index` entries), `polygons` holds every face as written (corner counts, then
 *   all corners in order, as numbers into `positions`), and `lines` the `l` segments (pairs of corners). `normals` is
 *   missing when some corner has no `vn` (the editor then works them out from the shape).
 * @throws MeshImportError "input" when there is no face, line or vertex, "big" past {@link LIMITS}.
 */
export function parseObj(text, name = "model") {
  const v = [], vt = [], vn = [];
  const objects = [];
  let mtllib, obj, material = "";
  let total = 0;
  const start = (objName) => {
    obj = { name: objName, keys: new Map(), pos: [], uv: [], nrm: [], hasUv: false, allNrm: true, faces: [], sizes: [], tris: [], groups: [], lines: [] };
    objects.push(obj);
    if (material) obj.groups.push({ start: 0, count: 0, material });
  };
  // A line's corner (`line`) has no normal or uv of its own, so it does not count against the faces' ones.
  const corner = (token, line = false) => {
    const o = obj;
    let k = o.keys.get(token);
    if (k !== undefined) return k;
    const [vi, ti, ni] = token.split("/");
    const pi = at(vi, v.length / 3);
    if (!(pi >= 0 && pi < v.length / 3)) throw new MeshImportError("input", `A face uses vertex ${vi}, which the file does not have.`);
    k = o.pos.length / 3;
    o.pos.push(v[pi * 3], v[pi * 3 + 1], v[pi * 3 + 2]);
    const t = ti ? at(ti, vt.length / 2) : -1;
    if (t >= 0 && t < vt.length / 2) { o.uv.push(vt[t * 2], vt[t * 2 + 1]); o.hasUv = true; } else o.uv.push(0, 0);
    const nn = ni ? at(ni, vn.length / 3) : -1;
    if (nn >= 0 && nn < vn.length / 3) o.nrm.push(vn[nn * 3], vn[nn * 3 + 1], vn[nn * 3 + 2]);
    else { o.nrm.push(0, 0, 0); if (!line) o.allNrm = false; }
    o.keys.set(token, k);
    return k;
  };
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    while (line.endsWith("\\") && li + 1 < lines.length) line = line.slice(0, -1) + " " + lines[++li];
    const t = line.trim();
    if (!t || t[0] === "#") continue;
    const parts = t.split(/\s+/);
    const kw = parts[0];
    if (kw === "v") v.push(+parts[1], +parts[2], +parts[3]);
    else if (kw === "vt") vt.push(+parts[1], +(parts[2] ?? 0));
    else if (kw === "vn") vn.push(+parts[1], +parts[2], +parts[3]);
    else if (kw === "f" && parts.length >= 4) {
      if (!obj) start(name);
      const f = parts.slice(1).map(corner);
      total += f.length;
      if (total > LIMITS.corners) throw new MeshImportError("big", `More than ${LIMITS.corners} face corners.`);
      obj.sizes.push(f.length);
      obj.faces.push(...f);
      triangulate(obj.pos, f, obj.tris);
    } else if (kw === "l" && parts.length >= 3) {
      if (!obj) start(name);
      const l = parts.slice(1).map((s) => corner(s.split("/")[0], true));
      for (let i = 0; i + 1 < l.length; i++) obj.lines.push(l[i], l[i + 1]);
    } else if (kw === "o" || kw === "g") {
      const n = parts.slice(1).join(" ") || name;
      // A `g` right after its `o` (Blender writes both) names the same object.
      if (!(obj && obj.sizes.length === 0 && obj.lines.length === 0)) start(n);
      else obj.name = kw === "o" || obj.name === name ? n : obj.name;
    } else if (kw === "usemtl") {
      material = parts.slice(1).join(" ");
      if (obj) obj.groups.push({ start: obj.tris.length, count: 0, material });
    } else if (kw === "mtllib") mtllib ??= parts.slice(1).join(" ");
  }
  const out = [];
  for (const o of objects) {
    if (!o.sizes.length && !o.lines.length) continue;
    const groups = o.groups.map((g, i) => ({ ...g, count: (o.groups[i + 1]?.start ?? o.tris.length) - g.start })).filter((g) => g.count > 0);
    // Faces written before the first usemtl draw with the default material (no group would leave them undrawn).
    if (groups.length && groups[0].start > 0) groups.unshift({ start: 0, count: groups[0].start, material: "" });
    out.push({
      name: o.name,
      positions: Float32Array.from(o.pos),
      ...(o.allNrm ? { normals: Float32Array.from(o.nrm) } : {}),
      ...(o.hasUv ? { uvs: Float32Array.from(o.uv) } : {}),
      index: Uint32Array.from(o.tris),
      polygons: { sizes: Uint16Array.from(o.sizes), corners: Uint32Array.from(o.faces) },
      groups,
      ...(o.lines.length ? { lines: Uint32Array.from(o.lines) } : {}),
    });
  }
  if (!out.length) throw new MeshImportError("input", "The OBJ file has no faces or lines.");
  return { objects: out, ...(mtllib ? { mtllib } : {}) };
}

/** How many faces of each size: `{ tris, quads, ngons }`. */
export function faceCounts(polygons) {
  const c = { tris: 0, quads: 0, ngons: 0 };
  for (const s of polygons.sizes) { if (s === 3) c.tris++; else if (s === 4) c.quads++; else c.ngons++; }
  return c;
}

/** Whether STL bytes are the binary form: its size matches the triangle count in its header (text STL also starts "solid"). */
function isBinaryStl(bytes) {
  if (bytes.byteLength < 84) return false;
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  return 84 + n * 50 === bytes.byteLength;
}

/**
 * Reads an STL file into a triangle soup.
 *
 * @param input - The file's bytes (ArrayBuffer or Uint8Array).
 * @returns `{ positions, colors? }`: three corners per triangle; `colors` (0..1, per corner) when a binary file has them.
 * @throws MeshImportError "input" when it is not STL, "big" past {@link LIMITS}.
 */
export function parseStl(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (isBinaryStl(bytes)) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = dv.getUint32(80, true);
    if (n * 3 > LIMITS.corners) throw new MeshImportError("big", `More than ${LIMITS.corners / 3} triangles.`);
    const header = new TextDecoder().decode(bytes.subarray(0, 80));
    const magics = header.indexOf("COLOR=") >= 0;
    const positions = new Float32Array(n * 9);
    const colors = new Float32Array(n * 9);
    let coloured = false;
    for (let i = 0; i < n; i++) {
      const o = 84 + i * 50;
      for (let c = 0; c < 9; c++) positions[i * 9 + c] = dv.getFloat32(o + 12 + c * 4, true);
      const a = dv.getUint16(o + 48, true);
      // VisCAM / SolidView: bit 15 clear means the colour is set (5 bits each, blue first). Materialise: bit 15 clear
      // means "use the header's colour", so only a set bit 15 with COLOR= in the header is a face colour (red first).
      const own = magics ? (a & 0x8000) !== 0 : (a & 0x8000) === 0 && a !== 0;
      if (!own) { colors.fill(1, i * 9, i * 9 + 9); continue; }
      coloured = true;
      const lo = (a & 31) / 31, mid = ((a >> 5) & 31) / 31, hi = ((a >> 10) & 31) / 31;
      const rgb = magics ? [lo, mid, hi] : [hi, mid, lo];
      for (let c = 0; c < 3; c++) colors.set(rgb, i * 9 + c * 3);
    }
    return { positions, ...(coloured ? { colors } : {}) };
  }
  const text = new TextDecoder().decode(bytes);
  if (!/^\s*solid/i.test(text) || !/\bvertex\b/i.test(text)) throw new MeshImportError("input", "This is not an STL file.");
  const pos = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  let m;
  while ((m = re.exec(text))) {
    pos.push(+m[1], +m[2], +m[3]);
    if (pos.length / 3 > LIMITS.corners) throw new MeshImportError("big", `More than ${LIMITS.corners / 3} triangles.`);
  }
  if (pos.length % 9 || pos.some((x) => !Number.isFinite(x))) throw new MeshImportError("input", "The STL file is broken (a facet without three vertices).");
  return { positions: Float32Array.from(pos) };
}

/**
 * Welds a triangle soup: corners closer than `eps` (in the file's own units, a real distance) become one vertex, and
 * triangles that collapse to a line or a point are dropped.
 *
 * @param positions - Three numbers per corner, three corners per triangle.
 * @param o.eps - The weld distance; when missing, one millionth of the mesh's largest side (exporters' rounding only).
 * @param o.colors - Per-corner colours to carry over (the first corner's colour wins at a welded vertex).
 * @returns `{ positions, index, colors?, welded, dropped }`: `welded` is how many corners merged into another,
 *   `dropped` how many triangles collapsed.
 */
export function weldTriangles(positions, o = {}) {
  const n = positions.length / 3;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < positions.length; i++) { if (positions[i] < lo) lo = positions[i]; if (positions[i] > hi) hi = positions[i]; }
  const eps = o.eps > 0 ? o.eps : Math.max((hi - lo) * 1e-6, 1e-12);
  const e2 = eps * eps;
  const cell = (x) => Math.floor(x / eps);
  const grid = new Map();
  const outPos = [], outCol = [];
  const id = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const cx = cell(x), cy = cell(y), cz = cell(z);
    let found = -1;
    // A vertex within eps can sit in a neighbouring cell, so the 27 cells around are checked.
    for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) {
      const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const ddx = outPos[j * 3] - x, ddy = outPos[j * 3 + 1] - y, ddz = outPos[j * 3 + 2] - z;
        if (ddx * ddx + ddy * ddy + ddz * ddz <= e2) { found = j; break; }
      }
    }
    if (found < 0) {
      found = outPos.length / 3;
      outPos.push(x, y, z);
      if (o.colors) outCol.push(o.colors[i * 3], o.colors[i * 3 + 1], o.colors[i * 3 + 2]);
      const k = `${cx},${cy},${cz}`;
      const list = grid.get(k);
      if (list) list.push(found); else grid.set(k, [found]);
    }
    id[i] = found;
  }
  const index = [];
  let dropped = 0;
  for (let t = 0; t < n; t += 3) {
    const a = id[t], b = id[t + 1], c = id[t + 2];
    if (a === b || b === c || a === c) dropped++;
    else index.push(a, b, c);
  }
  return { positions: Float32Array.from(outPos), index: Uint32Array.from(index), ...(o.colors ? { colors: Float32Array.from(outCol) } : {}), welded: n - outPos.length / 3, dropped };
}
