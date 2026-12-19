/* global btoa, atob */
// The 3D editor's open project, `.kesher3d` (packages/shared kesher3d.ts is the format; the server packs and checks it):
// each part as a quad mesh (4 corners per face; a triangle ends with NO_VERTEX), the log of what was done, and a GLB
// preview that keeps materials, bones and everything else the editor shows. Pure logic (no three.js, no DOM); the
// tests (packages/core/src/kesher3d-project.test.ts) run this file.

/** A face's fourth corner when the face is a triangle (as shared kesher3d.ts NO_VERTEX). */
export const NO_VERTEX = 0xffffffff;
/** At most this many operations are kept in the log (the format's own cap is higher; the oldest go first). */
export const MAX_OPS = 5000;

/**
 * Triangles to quad faces: two triangles that follow each other and share one edge (how quads are drawn: a, b, d then
 * b, c, d, or a, b, c then a, c, d) become one quad with the shared edge as its diagonal, in the triangles' turning
 * order; any other triangle stays a triangle.
 *
 * @param index - Three corners per triangle (or null: corners in order).
 * @param count - The number of corners, used when `index` is null.
 * @returns Four corners per face (Uint32Array).
 */
export function quadsFromTriangles(index, count) {
  const idx = index ?? Uint32Array.from({ length: count - (count % 3) }, (_, i) => i);
  const tris = Math.floor(idx.length / 3), out = [];
  for (let t = 0; t < tris; t++) {
    const a = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    if (t + 1 < tris) {
      const b = [idx[t * 3 + 3], idx[t * 3 + 4], idx[t * 3 + 5]];
      const q = joinPair(a, b);
      if (q) { out.push(...q); t++; continue; }
    }
    out.push(a[0], a[1], a[2], NO_VERTEX);
  }
  return Uint32Array.from(out);
}

/** One quad from two triangles sharing an edge in opposite directions (a consistent winding), else null. */
function joinPair(a, b) {
  if (new Set(a).size < 3 || new Set(b).size < 3) return null;
  for (let i = 0; i < 3; i++) {
    const p = a[i], q = a[(i + 1) % 3]; // edge p→q of a; b must have q→p
    for (let j = 0; j < 3; j++) {
      if (b[j] === q && b[(j + 1) % 3] === p) {
        const ra = a[(i + 2) % 3], rb = b[(j + 2) % 3];
        if (ra === rb) return null;
        return [p, rb, q, ra]; // around the quad: p, b's other corner, q, a's other corner
      }
    }
  }
  return null;
}

/**
 * Quad faces back to triangles for drawing: a quad (a, b, c, d) is a, b, c and a, c, d; a triangle stays.
 *
 * @param faces - Four corners per face.
 * @returns Three corners per triangle (Uint32Array).
 */
export function trianglesFromQuads(faces) {
  const out = [];
  for (let f = 0; f + 3 < faces.length; f += 4) {
    const [a, b, c, d] = [faces[f], faces[f + 1], faces[f + 2], faces[f + 3]];
    out.push(a, b, c);
    if (d !== NO_VERTEX) out.push(a, c, d);
  }
  return Uint32Array.from(out);
}

/**
 * Adds one step to the operation log (the format wants seq 1, 2, 3… and a name like `mesh.solidify`): a bad name is
 * skipped, the arguments are kept only when they are plain JSON (else `{}`), and the oldest steps go past {@link MAX_OPS}
 * (renumbered).
 *
 * @param log - The log so far (not changed).
 * @param op - The step's name.
 * @param args - Its arguments.
 * @param at - When (ms).
 * @returns The new log.
 */
export function logOp(log, op, args = {}, at = Date.now()) {
  if (typeof op !== "string" || !/^[a-z][\w.-]{0,63}$/.test(op)) return log;
  let plain = {};
  try { const j = JSON.parse(JSON.stringify(args ?? {})); if (j && typeof j === "object" && !Array.isArray(j)) plain = j; } catch { /* not JSON: none */ }
  const next = [...log, { seq: 0, at, op, args: plain }].slice(-MAX_OPS);
  return next.map((o, i) => ({ ...o, seq: i + 1 }));
}

/** Bytes to base64 (in pieces, so a big buffer does not overflow the call stack). */
export function toBase64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Base64 to bytes (a copy on its own buffer, so typed arrays over it are aligned). */
export function fromBase64(s) {
  const bin = atob(String(s ?? ""));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

/**
 * A project body for `files.saveProject`: each part (already in the model's space) as a quad mesh, the log, and the
 * preview GLB.
 *
 * @param name - The project's name.
 * @param parts - `{ id, name, positions: Float32Array, index: Uint32Array | null }` per part.
 * @param ops - The log ({@link logOp}).
 * @param preview - The GLB's bytes, or none.
 * @param createdAt - When the project was first saved (ms), or none.
 * @returns The body (kesher3d-file.ts `Kesher3dBody`).
 */
export function projectBody(name, parts, ops, preview, createdAt) {
  return {
    name: String(name ?? "").slice(0, 120),
    ...(Number.isFinite(createdAt) ? { createdAt } : {}),
    meshes: parts.map((p, i) => ({
      id: /^[\w-]{1,64}$/.test(p.id) ? p.id : `m${i + 1}`,
      name: String(p.name ?? "").slice(0, 120),
      positions: toBase64(p.positions),
      faces: toBase64(quadsFromTriangles(p.index, p.positions.length / 3)),
    })),
    ops,
    ...(preview ? { preview: toBase64(preview) } : {}),
  };
}

/**
 * The parts of an opened project, ready to draw: positions and a triangle index per part.
 *
 * @param body - What `files.openProject` returned.
 * @returns `{ name, parts: [{ id, name, positions, index }], ops, preview?: Uint8Array, createdAt }`.
 */
export function readProjectBody(body) {
  const parts = (body?.meshes ?? []).map((m) => {
    const pos = fromBase64(m.positions), faces = fromBase64(m.faces);
    return { id: m.id, name: m.name, positions: new Float32Array(pos.buffer), index: trianglesFromQuads(new Uint32Array(faces.buffer)) };
  });
  return { name: String(body?.name ?? ""), parts, ops: Array.isArray(body?.ops) ? body.ops : [], createdAt: body?.createdAt, ...(body?.preview ? { preview: fromBase64(body.preview) } : {}) };
}
