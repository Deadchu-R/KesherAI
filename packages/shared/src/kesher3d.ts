/**
 * `.kesher3d`: the model editor's own open project file (task r-20261209-22; research
 * gemini-2026-12-09-blender-level-3d-model-editor). A zip with plain parts any tool can read:
 *
 * - `manifest.json`: format, version, name, times, the meshes and the operation log's size.
 * - `meshes/<id>.bin`: one quad mesh each (little-endian): magic `KQM1`, u32 vertex count, u32 face count,
 *   f32 positions (x, y, z per vertex), u32 faces (4 indices per face; a triangle's 4th index is {@link NO_VERTEX}).
 * - `ops.jsonl`: the operation log, one `{ seq, at, op, args }` per line, oldest first (so a project can be replayed).
 * - `preview.glb`: optional, a glTF binary for previews and other apps.
 *
 * This file only turns a project into named parts and back, and checks every part; the zip itself is the caller's
 * (core uses its fflate). Reading never trusts the archive: only the known paths are read, every size is capped and
 * every index is checked against the vertex count.
 */

/** The format's name in the manifest. */
export const KESHER3D_FORMAT = "kesher3d";
/** The format version this code writes and reads. */
export const KESHER3D_VERSION = 1;
/** The 4th index of a triangle face. */
export const NO_VERTEX = 0xffffffff;
/** The most vertices (and the most faces) in one mesh. */
export const KESHER3D_MAX_VERTICES = 2_000_000;
/** The most meshes in one project. */
export const KESHER3D_MAX_MESHES = 256;
/** The most operations kept in the log. */
export const KESHER3D_MAX_OPS = 100_000;
/** The largest preview GLB (bytes). */
export const KESHER3D_MAX_PREVIEW = 64 * 1024 * 1024;

const MAGIC = [0x4b, 0x51, 0x4d, 0x31]; // "KQM1"
const GLB_MAGIC = 0x46546c67; // "glTF"
const ID = /^[\w-]{1,64}$/;
const OP = /^[a-z][\w.-]{0,63}$/;

/** One quad mesh: positions (3 per vertex) and faces (4 indices each; a triangle ends with {@link NO_VERTEX}). */
export interface QuadMesh {
  /** Its id (letters, digits, `_` and `-`; also its file name). */
  id: string;
  /** What the user calls it. */
  name: string;
  positions: Float32Array;
  faces: Uint32Array;
}

/** One step of the operation log. */
export interface Kesher3dOp {
  /** 1, 2, 3… in order. */
  seq: number;
  /** When (ms). */
  at: number;
  /** The operation's name, e.g. `mesh.extrude`. */
  op: string;
  /** Its arguments (plain JSON). */
  args: Record<string, unknown>;
}

/** A whole project in memory. */
export interface Kesher3dProject {
  name: string;
  createdAt: number;
  updatedAt: number;
  meshes: QuadMesh[];
  ops: Kesher3dOp[];
  /** The preview GLB, when there is one. */
  preview?: Uint8Array;
}

/** The manifest as written. */
export interface Kesher3dManifest {
  format: typeof KESHER3D_FORMAT;
  version: number;
  name: string;
  createdAt: number;
  updatedAt: number;
  meshes: { id: string; name: string; vertices: number; faces: number; file: string }[];
  ops: { count: number; file: "ops.jsonl" };
  preview?: "preview.glb";
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

/** Cuts a user name to 120 characters and drops control characters. */
function cleanName(s: unknown): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is dropped
  return typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "";
}

/**
 * Checks one mesh: sizes inside the caps, whole vertices, every index a real vertex (a triangle may end with
 * {@link NO_VERTEX}, never earlier).
 *
 * @param m - The mesh.
 * @returns Why it is wrong, or undefined when it is fine.
 */
export function quadMeshProblem(m: QuadMesh): string | undefined {
  if (!ID.test(m.id)) return `mesh id "${String(m.id).slice(0, 70)}" is not allowed`;
  if (m.positions.length % 3) return `mesh ${m.id}: positions are not whole vertices`;
  const v = m.positions.length / 3;
  if (v > KESHER3D_MAX_VERTICES) return `mesh ${m.id}: more than ${KESHER3D_MAX_VERTICES} vertices`;
  if (m.faces.length % 4) return `mesh ${m.id}: faces are not 4 indices each`;
  if (m.faces.length / 4 > KESHER3D_MAX_VERTICES) return `mesh ${m.id}: more than ${KESHER3D_MAX_VERTICES} faces`;
  for (let i = 0; i < m.positions.length; i++) if (!Number.isFinite(m.positions[i])) return `mesh ${m.id}: a position is not a number`;
  for (let f = 0; f < m.faces.length; f += 4) {
    for (let k = 0; k < 4; k++) {
      const ix = m.faces[f + k]!;
      if (ix === NO_VERTEX && k === 3) continue;
      if (ix >= v) return `mesh ${m.id}: face ${f / 4} points past the vertices`;
    }
  }
  return undefined;
}

/**
 * Writes one mesh as its `KQM1` buffer.
 *
 * @param m - A mesh that passes {@link quadMeshProblem}.
 * @returns The bytes.
 */
export function encodeQuadMesh(m: QuadMesh): Uint8Array {
  const v = m.positions.length / 3;
  const f = m.faces.length / 4;
  const out = new Uint8Array(12 + m.positions.length * 4 + m.faces.length * 4);
  const dv = new DataView(out.buffer);
  out.set(MAGIC, 0);
  dv.setUint32(4, v, true);
  dv.setUint32(8, f, true);
  let o = 12;
  for (const p of m.positions) {
    dv.setFloat32(o, p, true);
    o += 4;
  }
  for (const i of m.faces) {
    dv.setUint32(o, i, true);
    o += 4;
  }
  return out;
}

/**
 * Reads one `KQM1` buffer back, checking its length against its counts and the caps.
 *
 * @param bytes - The buffer.
 * @param id - The mesh's id (from the manifest).
 * @param name - The mesh's name (from the manifest).
 * @returns The mesh.
 * @throws When the buffer is not a whole, valid mesh.
 */
export function decodeQuadMesh(bytes: Uint8Array, id: string, name: string): QuadMesh {
  if (bytes.length < 12 || MAGIC.some((b, i) => bytes[i] !== b)) throw new Error(`mesh ${id}: not a KQM1 buffer`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const v = dv.getUint32(4, true);
  const f = dv.getUint32(8, true);
  if (v > KESHER3D_MAX_VERTICES || f > KESHER3D_MAX_VERTICES) throw new Error(`mesh ${id}: too big`);
  if (bytes.length !== 12 + v * 12 + f * 16) throw new Error(`mesh ${id}: the buffer's length does not match its counts`);
  const positions = new Float32Array(v * 3);
  const faces = new Uint32Array(f * 4);
  let o = 12;
  for (let i = 0; i < positions.length; i++, o += 4) positions[i] = dv.getFloat32(o, true);
  for (let i = 0; i < faces.length; i++, o += 4) faces[i] = dv.getUint32(o, true);
  const m: QuadMesh = { id, name, positions, faces };
  const bad = quadMeshProblem(m);
  if (bad) throw new Error(bad);
  return m;
}

/** Whether the bytes start like a glTF binary (version 2). */
function isGlb(b: Uint8Array): boolean {
  if (b.length < 12) return false;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return dv.getUint32(0, true) === GLB_MAGIC && dv.getUint32(4, true) === 2;
}

/**
 * Turns a project into the archive's named parts (the caller zips them).
 *
 * @param p - The project.
 * @returns Path → bytes: `manifest.json`, `meshes/<id>.bin` each, `ops.jsonl`, and `preview.glb` when there is one.
 * @throws When a mesh, the log or the preview is not valid, or two meshes share an id.
 */
export function kesher3dParts(p: Kesher3dProject): Record<string, Uint8Array> {
  if (p.meshes.length > KESHER3D_MAX_MESHES) throw new Error(`more than ${KESHER3D_MAX_MESHES} meshes`);
  if (p.ops.length > KESHER3D_MAX_OPS) throw new Error(`more than ${KESHER3D_MAX_OPS} operations`);
  const parts: Record<string, Uint8Array> = {};
  const seen = new Set<string>();
  const meshes: Kesher3dManifest["meshes"] = [];
  for (const m of p.meshes) {
    const bad = quadMeshProblem(m);
    if (bad) throw new Error(bad);
    if (seen.has(m.id)) throw new Error(`two meshes are called ${m.id}`);
    seen.add(m.id);
    const file = `meshes/${m.id}.bin`;
    parts[file] = encodeQuadMesh(m);
    meshes.push({ id: m.id, name: cleanName(m.name), vertices: m.positions.length / 3, faces: m.faces.length / 4, file });
  }
  p.ops.forEach((o, i) => {
    if (o.seq !== i + 1 || !OP.test(o.op) || !Number.isFinite(o.at)) throw new Error(`operation ${i + 1} is not valid`);
  });
  parts["ops.jsonl"] = enc.encode(p.ops.map((o) => JSON.stringify({ seq: o.seq, at: o.at, op: o.op, args: o.args ?? {} })).join("\n"));
  if (p.preview) {
    if (p.preview.length > KESHER3D_MAX_PREVIEW || !isGlb(p.preview)) throw new Error("the preview is not a glTF binary (or is too big)");
    parts["preview.glb"] = p.preview;
  }
  const manifest: Kesher3dManifest = {
    format: KESHER3D_FORMAT,
    version: KESHER3D_VERSION,
    name: cleanName(p.name),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    meshes,
    ops: { count: p.ops.length, file: "ops.jsonl" },
    ...(p.preview ? { preview: "preview.glb" as const } : {}),
  };
  parts["manifest.json"] = enc.encode(JSON.stringify(manifest, null, 1));
  return parts;
}

/**
 * Reads a project from the archive's parts. Only the manifest's own paths are read; any other part is ignored.
 *
 * @param parts - Path → bytes, as unzipped.
 * @returns The project.
 * @throws When the manifest is missing or of another format or a newer version, or a part is missing or not valid.
 */
export function readKesher3d(parts: Record<string, Uint8Array>): Kesher3dProject {
  const raw = parts["manifest.json"];
  if (!raw) throw new Error("not a .kesher3d file (no manifest.json)");
  let m: Partial<Kesher3dManifest>;
  try {
    m = JSON.parse(dec.decode(raw)) as Partial<Kesher3dManifest>;
  } catch {
    throw new Error("manifest.json is not JSON");
  }
  if (m.format !== KESHER3D_FORMAT) throw new Error("not a .kesher3d file");
  if (typeof m.version !== "number" || m.version > KESHER3D_VERSION) throw new Error(`a newer .kesher3d version (${String(m.version)}): update KesherAI`);
  const list = Array.isArray(m.meshes) ? m.meshes : [];
  if (list.length > KESHER3D_MAX_MESHES) throw new Error(`more than ${KESHER3D_MAX_MESHES} meshes`);
  const meshes: QuadMesh[] = [];
  const seen = new Set<string>();
  for (const e of list) {
    const id = String(e?.id ?? "");
    if (!ID.test(id) || seen.has(id)) throw new Error(`mesh id "${id.slice(0, 70)}" is not allowed`);
    seen.add(id);
    const bytes = parts[`meshes/${id}.bin`];
    if (!bytes) throw new Error(`mesh ${id} is missing`);
    meshes.push(decodeQuadMesh(bytes, id, cleanName(e.name)));
  }
  const ops: Kesher3dOp[] = [];
  const log = parts["ops.jsonl"];
  if (log && log.length) {
    const lines = dec.decode(log).split("\n").filter((l) => l.trim());
    if (lines.length > KESHER3D_MAX_OPS) throw new Error(`more than ${KESHER3D_MAX_OPS} operations`);
    lines.forEach((l, i) => {
      let o: Partial<Kesher3dOp>;
      try {
        o = JSON.parse(l) as Partial<Kesher3dOp>;
      } catch {
        throw new Error(`operation ${i + 1} is not JSON`);
      }
      const args = o.args && typeof o.args === "object" && !Array.isArray(o.args) ? o.args : {};
      if (o.seq !== i + 1 || typeof o.op !== "string" || !OP.test(o.op) || typeof o.at !== "number" || !Number.isFinite(o.at)) throw new Error(`operation ${i + 1} is not valid`);
      ops.push({ seq: o.seq, at: o.at, op: o.op, args });
    });
  }
  let preview: Uint8Array | undefined;
  if (m.preview === "preview.glb" && parts["preview.glb"]) {
    const p = parts["preview.glb"];
    if (p.length > KESHER3D_MAX_PREVIEW || !isGlb(p)) throw new Error("preview.glb is not a glTF binary (or is too big)");
    preview = p;
  }
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  return { name: cleanName(m.name), createdAt: num(m.createdAt), updatedAt: num(m.updatedAt), meshes, ops, ...(preview ? { preview } : {}) };
}
