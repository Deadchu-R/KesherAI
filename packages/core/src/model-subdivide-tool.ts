/**
 * The chat's `model_subdivide` tool: rounds the meshes of a GLB in the chat's folder with the same Loop subdivision as
 * the 3D editor's Subdivide row (plugins/model-editor/ui/subdivide.js, loaded while that plugin is active). The result is
 * a new .glb beside the original (the original is never changed); smooth normals are computed again, the picture
 * coordinates (uv) and the editor's creased edges are kept, other per-corner data (vertex colours, tangents, a second uv set) is dropped and said so.
 * No model is loaded and nothing is downloaded: it is plain arithmetic on the file.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import type { SkinApi } from "./model-bones-tool.js";

/** The part of the editor's subdivide module this tool uses (a plain browser module, so it has no types of its own). */
export interface SubdivideApi {
  LIMITS: { levels: number[]; tris: number };
  subdivide(mesh: { positions: Float32Array; index?: Uint32Array | null; uv?: Float32Array; creases?: Crease[] }, levels?: number): { positions: Float32Array; index: Uint32Array; uv?: Float32Array; creases?: Crease[] };
  creasePairs(keys: unknown[] | undefined, count: number, weights?: unknown[]): Crease[];
  weld(positions: Float32Array, count: number): Uint32Array;
  trisAfter(tris: number, levels: number): number;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_SUBDIVIDE_NOTE = "model_subdivide rounds the meshes of a .glb in this chat's folder with smooth (Loop) subdivision, 1-3 levels (each makes four triangles from one), and writes a new .glb; the user can do the same in the 3D editor's Subdivide row.";

const MAX_GLB_BYTES = 64 * 1024 * 1024;
/** A glTF mesh primitive (the fields these tools read). */
export interface Prim { attributes?: Record<string, number>; indices?: number; mode?: number; material?: number; targets?: unknown[] }
/** A glTF accessor. */
export interface Acc { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }
/** A glTF buffer view. */
export interface View { buffer?: number; byteOffset?: number; byteLength?: number; byteStride?: number; target?: number }
/** The glTF JSON as far as these tools read it. */
export interface Gltf { meshes?: Array<{ name?: string; primitives?: Prim[] }>; accessors?: Acc[]; bufferViews?: View[]; buffers?: Array<{ byteLength: number }>; nodes?: Array<{ name?: string; extras?: Record<string, unknown>; mesh?: number; skin?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }>; animations?: Array<{ channels?: Array<{ target?: { node?: number } }> }> }

/** The bytes per component of a glTF componentType. */
const SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3 };

/** Reads an accessor as a plain number list (float, or an unsigned integer index); a reason when it cannot. */
export function readAcc(json: Gltf, bin: Uint8Array, at: number | undefined, want: "float" | "index"): Float32Array | Uint32Array | string {
  const acc = at === undefined ? undefined : json.accessors?.[at];
  if (!acc || acc.bufferView === undefined) return "an accessor is missing";
  const view = json.bufferViews?.[acc.bufferView], w = WIDTH[acc.type], size = SIZE[acc.componentType];
  if (!view || !w || !size) return "an accessor has a kind this tool does not read";
  if (want === "float" ? acc.componentType !== 5126 : ![5121, 5123, 5125].includes(acc.componentType)) return "an accessor has an unsupported number type";
  const stride = view.byteStride ?? w * size;
  // A stride of 0 (or less than one element) would let a tiny file claim billions of elements and allocate gigabytes below.
  if (!Number.isInteger(stride) || stride < w * size || !Number.isInteger(acc.count)) return "an accessor has an unusable stride or count";
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  if (acc.count < 1 || !Number.isFinite(base) || base < 0 || base + (acc.count - 1) * stride + w * size > bin.byteLength) return "an accessor runs past the file";
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = want === "float" ? new Float32Array(acc.count * w) : new Uint32Array(acc.count * w);
  for (let i = 0; i < acc.count; i++) for (let c = 0; c < w; c++) {
    const o = base + i * stride + c * size;
    out[i * w + c] = want === "float" ? dv.getFloat32(o, true) : size === 4 ? dv.getUint32(o, true) : size === 2 ? dv.getUint16(o, true) : dv.getUint8(o);
  }
  return out;
}

/**
 * Smooth vertex normals of an indexed triangle mesh: every corner at the same place shares one normal (a texture seam
 * does not show), each triangle weighing in by its area.
 *
 * @param positions - x,y,z per corner.
 * @param index - Triangle corners.
 * @returns x,y,z unit normals per corner (a corner with no area gets up).
 */
export function smoothNormals(positions: Float32Array, index: Uint32Array): Float32Array {
  const n = positions.length / 3, sum = new Map<string, number[]>(), keys: string[] = new Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < positions.length; i++) { if (positions[i]! < lo) lo = positions[i]!; if (positions[i]! > hi) hi = positions[i]!; }
  const q = 1e6 / (hi - lo || 1);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(positions[i * 3]! * q)},${Math.round(positions[i * 3 + 1]! * q)},${Math.round(positions[i * 3 + 2]! * q)}`;
    keys[i] = k;
    if (!sum.has(k)) sum.set(k, [0, 0, 0]);
  }
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t]!, b = index[t + 1]!, c = index[t + 2]!;
    const ux = positions[b * 3]! - positions[a * 3]!, uy = positions[b * 3 + 1]! - positions[a * 3 + 1]!, uz = positions[b * 3 + 2]! - positions[a * 3 + 2]!;
    const vx = positions[c * 3]! - positions[a * 3]!, vy = positions[c * 3 + 1]! - positions[a * 3 + 1]!, vz = positions[c * 3 + 2]! - positions[a * 3 + 2]!;
    const f = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; // the cross product: its length is twice the area
    for (const i of [a, b, c]) { const s = sum.get(keys[i]!)!; s[0]! += f[0]!; s[1]! += f[1]!; s[2]! += f[2]!; }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = sum.get(keys[i]!)!, len = Math.hypot(s[0]!, s[1]!, s[2]!);
    if (len > 0) { out[i * 3] = s[0]! / len; out[i * 3 + 1] = s[1]! / len; out[i * 3 + 2] = s[2]! / len; } else out[i * 3 + 1] = 1;
  }
  return out;
}

/** The 3D editor's creased edges as its saved GLB keeps them (node extras): edge names "a|b" and the part's size then. */
interface Creases { keys?: unknown[]; weights?: unknown[]; n?: number; idx?: number }
/** A creased edge as two corners, plus its weight 0..1 when that is not 1 (a bare pair means 1). */
type Crease = [number, number] | [number, number, number];

/** What `subdivideGlb` returns. */
export interface SubdivideResult { bytes: Uint8Array; meshes: number; primitives: number; trisBefore: number; trisAfter: number; dropped: string[] }

/**
 * Subdivides meshes of a GLB and returns the new file. Only plain triangle primitives are changed (positions,
 * optional indices and uv); a skinned, morphing or non-triangle primitive is left as it is and said so.
 *
 * @param sub - The editor's subdivide module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param levels - 1 to 3.
 * @param mesh - A mesh or node name (every mesh when empty).
 * @returns The new file and counts, or a reason it could not be done.
 */
export function subdivideGlb(sub: SubdivideApi, glbApi: Pick<SkinApi, "readGlb" | "writeGlb">, glb: Uint8Array, levels: number, mesh?: string): SubdivideResult | { error: string } {
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf, bin = read.bin;
  const meshes = new Set<number>();
  (json.nodes ?? []).forEach((n) => { if (n.mesh !== undefined && (!mesh || n.name === mesh || json.meshes?.[n.mesh]?.name === mesh)) meshes.add(n.mesh); });
  if (!meshes.size) return { error: mesh ? `No mesh named "${mesh}" in that GLB.` : "That GLB has no mesh." };
  json.accessors ??= []; json.bufferViews ??= []; json.buffers ??= [{ byteLength: 0 }];
  const chunks: Uint8Array[] = [];
  let size = (bin.length + 3) & ~3;
  const push = (data: ArrayBufferView, target: number, componentType: number, count: number, type: string, extra: Partial<Acc> = {}): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    json.bufferViews!.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, target });
    json.accessors!.push({ bufferView: json.bufferViews!.length - 1, componentType, count, type, ...extra });
    chunks.push(bytes);
    size = (size + bytes.length + 3) & ~3;
    return json.accessors!.length - 1;
  };
  const dropped = new Set<string>(), skipped: string[] = [];
  const plan: Array<{ prim: Prim; positions: Float32Array; index: Uint32Array | null; uv: Float32Array | undefined; creases: Crease[]; nodes: NonNullable<Gltf["nodes"]> }> = [];
  let before = 0, after = 0;
  for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? []) {
    const at = prim.attributes ?? {}, label = json.meshes?.[m]?.name ?? `mesh ${m}`;
    if ((prim.mode ?? 4) !== 4) { skipped.push(`${label}: not a triangle mesh`); continue; }
    if (at.JOINTS_0 !== undefined || prim.targets?.length) { skipped.push(`${label}: skinned or morphing meshes are not changed`); continue; }
    const positions = readAcc(json, bin, at.POSITION, "float") as Float32Array | string, index = prim.indices === undefined ? null : readAcc(json, bin, prim.indices, "index");
    const uv = (at.TEXCOORD_0 === undefined ? undefined : readAcc(json, bin, at.TEXCOORD_0, "float")) as Float32Array | string | undefined;
    if (typeof positions === "string" || typeof index === "string" || typeof uv === "string") { skipped.push(`${label}: ${[positions, index, uv].find((x) => typeof x === "string")}`); continue; }
    if (json.accessors[at.POSITION!]!.type !== "VEC3" || (uv && json.accessors[at.TEXCOORD_0!]!.type !== "VEC2")) { skipped.push(`${label}: unusual attribute shape`); continue; }
    if (uv && uv.length / 2 !== positions.length / 3) { skipped.push(`${label}: the uv does not fit the corners`); continue; }
    const tris = (index ? index.length : positions.length / 3) / 3;
    before += tris; after += sub.trisAfter(tris, levels);
    // Creases are kept per node, for a part with one primitive; edge names from before the part changed do not count.
    const nodes = json.meshes?.[m]?.primitives?.length === 1 ? (json.nodes ?? []).filter((n) => n.mesh === m) : [];
    const kept = nodes.map((n) => n.extras?.kesherCreases as Creases | undefined).find((c) => Array.isArray(c?.keys) && c.n === positions.length / 3 && c.idx === (index ? index.length : 0));
    plan.push({ prim, positions, index: index as Uint32Array | null, uv, creases: sub.creasePairs(kept?.keys, positions.length / 3, kept?.weights), nodes });
  }
  if (!plan.length) return { error: skipped.length ? `Nothing to change (${skipped.slice(0, 4).join("; ")}).` : "Nothing to change." };
  if (after > sub.LIMITS.tris) return { error: `That would make ${after} triangles; the most is ${sub.LIMITS.tris}. Try fewer levels or a smaller mesh.` };
  for (const p of plan) {
    let r;
    try { r = sub.subdivide({ positions: p.positions, index: p.index, ...(p.uv ? { uv: p.uv } : {}), ...(p.creases.length ? { creases: p.creases } : {}) }, levels); } catch (e) { return { error: e instanceof Error ? e.message : "Could not subdivide." }; }
    for (const k of Object.keys(p.prim.attributes ?? {})) if (!["POSITION", "NORMAL", "TEXCOORD_0"].includes(k)) dropped.add(k);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < r.positions.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, r.positions[i]!); hi[i % 3] = Math.max(hi[i % 3]!, r.positions[i]!); }
    const n = r.positions.length / 3;
    const attrs: Record<string, number> = { POSITION: push(r.positions, 34962, 5126, n, "VEC3", { min: lo, max: hi } as Partial<Acc>), NORMAL: push(smoothNormals(r.positions, r.index), 34962, 5126, n, "VEC3") };
    if (r.uv) attrs.TEXCOORD_0 = push(r.uv, 34962, 5126, n, "VEC2");
    p.prim.attributes = attrs;
    p.prim.indices = push(r.index, 34963, 5125, r.index.length, "SCALAR");
    // The halves of the creased edges, named as the editor names them (bevel.js), so it still shows them.
    const w = r.creases?.length ? sub.weld(r.positions, n) : undefined;
    const found = new Map<string, number>();
    if (w) for (const [a, b, wt] of r.creases!) { const k = `${Math.min(w[a]!, w[b]!)}|${Math.max(w[a]!, w[b]!)}`; found.set(k, Math.max(wt ?? 1, found.get(k) ?? 0)); }
    const keys = [...found.keys()], weights = keys.map((k) => Math.round(found.get(k)! * 1e4) / 1e4);
    for (const node of p.nodes) {
      if (keys.length) node.extras = { ...node.extras, kesherCreases: { keys, ...(weights.some((x) => x < 1) ? { weights } : {}), n, idx: r.index.length } };
      else delete node.extras?.kesherCreases;
    }
  }
  const grown = new Uint8Array(size);
  grown.set(bin);
  let at = (bin.length + 3) & ~3;
  for (const c of chunks) { grown.set(c, at); at = (at + c.length + 3) & ~3; }
  json.buffers[0]!.byteLength = grown.length;
  return { bytes: new Uint8Array(glbApi.writeGlb(json, grown)), meshes: meshes.size, primitives: plan.length, trisBefore: before, trisAfter: after, dropped: [...dropped, ...skipped] };
}

/** What the tool needs. */
export interface ModelSubdivideDeps {
  /** Loads the two plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ sub: SubdivideApi; glb: Pick<SkinApi, "readGlb" | "writeGlb"> }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_subdivide`.
 */
export function modelSubdivideTool(d: ModelSubdivideDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_subdivide",
      description: "Round (smooth) the meshes of a 3D model: Loop subdivision of a .glb in this chat's folder, 1-3 levels (each level makes four triangles from one; at most 200000 triangles after). Borders and texture seams stay closed, edges creased in the 3D editor stay sharp, uv is kept, normals are made smooth again. Writes a new .glb beside the original (or as `out`); the original is never changed. `mesh` names one mesh or node (all meshes when empty).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          levels: { type: "number", description: "1 to 3 (default 1)." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .smooth.glb)." },
        },
        required: ["glb"],
      },
    },
    preview: async (input) => `Smooth the meshes of ${String(input.glb ?? "a .glb")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.glb !== "string" || !/\.glb$/i.test(input.glb)) return { output: "model_subdivide needs a .glb file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.glb).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.glb} in this chat's folder.` };
      if (info.size > MAX_GLB_BYTES) return { output: "That GLB is too big to read here." };
      const { sub, glb } = await d.load();
      const levels = Math.min(sub.LIMITS.levels[1]!, Math.max(sub.LIMITS.levels[0]!, Math.round(Number(input.levels)) || 1));
      const r = subdivideGlb(sub, glb, await readFile(path), levels, typeof input.mesh === "string" ? input.mesh : undefined);
      if ("error" in r) return { output: r.error };
      const rel = typeof input.out === "string" && /\.glb$/i.test(input.out) ? input.out : `${join(dirname(input.glb), basename(input.glb, extname(input.glb)))}.smooth.glb`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path) return { output: "Could not write the new file there (it must be a new .glb inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, r.bytes);
      return { output: `Smoothed ${r.primitives} mesh part${r.primitives === 1 ? "" : "s"} by ${levels} level${levels === 1 ? "" : "s"}: ${r.trisBefore} -> ${r.trisAfter} triangles. Saved as ${rel}.${r.dropped.length ? ` Not carried over / not changed: ${r.dropped.slice(0, 6).join(", ")}.` : ""}` };
    },
  };
}
