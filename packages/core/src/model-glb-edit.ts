/**
 * Shared plumbing of the chat's GLB mesh tools that change meshes and write a new file (`model_clean`, `model_lod`,
 * `model_collision`): reading a plain triangle primitive, appending new data to the file's binary chunk, and the
 * "read a .glb from the chat's folder, write a new one beside it" steps with the same guards as `model_subdivide`
 * (the file must be inside the chat's folder, at most 64 MB, and the original is never overwritten).
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import type { SkinApi } from "./model-bones-tool.js";
import { readAcc, type Acc, type Gltf, type Prim } from "./model-subdivide-tool.js";

/** The GLB reader and writer (from the editor's skin module). */
export type GlbApi = Pick<SkinApi, "readGlb" | "writeGlb">;
/** A triangle mesh as the editor's pure modules take it. */
export interface PlainMesh { positions: Float32Array; index: Uint32Array | null; uv?: Float32Array; normals?: Float32Array }
/** The context a tool's `run` gets. */
export type ToolCtx = Parameters<AgentTool["run"]>[1];

/** Largest GLB these tools read. */
export const MAX_GLB_BYTES = 64 * 1024 * 1024;

/**
 * Reads a plain triangle primitive (positions, optional indices, uv and normals). Returns a reason (a short phrase)
 * when the primitive is skinned, morphing, not triangles or not readable, so the caller can leave it and say why.
 *
 * @param json - The glTF JSON.
 * @param bin - The binary chunk.
 * @param prim - The primitive.
 * @returns The mesh, or why it is left alone.
 */
export function readPlainPrim(json: Gltf, bin: Uint8Array, prim: Prim): PlainMesh | string {
  const at = prim.attributes ?? {};
  if ((prim.mode ?? 4) !== 4) return "not a triangle mesh";
  if (at.JOINTS_0 !== undefined || prim.targets?.length) return "skinned or morphing meshes are not changed";
  const positions = readAcc(json, bin, at.POSITION, "float");
  const index = prim.indices === undefined ? null : readAcc(json, bin, prim.indices, "index");
  const uv = at.TEXCOORD_0 === undefined ? undefined : readAcc(json, bin, at.TEXCOORD_0, "float");
  const normals = at.NORMAL === undefined ? undefined : readAcc(json, bin, at.NORMAL, "float");
  for (const x of [positions, index, uv, normals]) if (typeof x === "string") return x;
  const n = (positions as Float32Array).length / 3;
  if (json.accessors![at.POSITION!]!.type !== "VEC3" || (uv && json.accessors![at.TEXCOORD_0!]!.type !== "VEC2") || (normals && json.accessors![at.NORMAL!]!.type !== "VEC3")) return "unusual attribute shape";
  if ((uv && (uv as Float32Array).length / 2 !== n) || (normals && (normals as Float32Array).length / 3 !== n)) return "an attribute does not fit the corners";
  return { positions: positions as Float32Array, index: index as Uint32Array | null, ...(uv ? { uv: uv as Float32Array } : {}), ...(normals ? { normals: normals as Float32Array } : {}) };
}

/** The set of mesh numbers a node or mesh name (or every mesh when empty) points at. */
export function pickMeshes(json: Gltf, mesh?: string): Set<number> {
  const out = new Set<number>();
  (json.nodes ?? []).forEach((n) => { if (n.mesh !== undefined && (!mesh || n.name === mesh || json.meshes?.[n.mesh]?.name === mesh)) out.add(n.mesh); });
  return out;
}

/** Appends new accessors to a GLB's binary chunk, then builds the grown chunk. */
export class GlbWriter {
  private readonly chunks: Uint8Array[] = [];
  private size: number;
  /**
   * @param json - The glTF JSON (changed in place: accessors and buffer views are appended).
   * @param bin - The file's binary chunk (not changed).
   */
  constructor(readonly json: Gltf, private readonly bin: Uint8Array) {
    json.accessors ??= []; json.bufferViews ??= []; json.buffers ??= [{ byteLength: 0 }];
    this.size = (bin.length + 3) & ~3;
  }
  /** Adds data as a new buffer view and accessor; returns the accessor's number. */
  push(data: ArrayBufferView, target: number, componentType: number, count: number, type: string, extra: Partial<Acc> = {}): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.json.bufferViews!.push({ buffer: 0, byteOffset: this.size, byteLength: bytes.length, target });
    this.json.accessors!.push({ bufferView: this.json.bufferViews!.length - 1, componentType, count, type, ...extra });
    this.chunks.push(bytes);
    this.size = (this.size + bytes.length + 3) & ~3;
    return this.json.accessors!.length - 1;
  }
  /** Writes a mesh as a primitive's attributes and indices (positions with their box, normals and uv when the mesh has them). */
  setPrim(prim: Prim, m: PlainMesh & { index: Uint32Array }): void {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, m.positions[i]!); hi[i % 3] = Math.max(hi[i % 3]!, m.positions[i]!); }
    const n = m.positions.length / 3;
    const attrs: Record<string, number> = { POSITION: this.push(m.positions, 34962, 5126, n, "VEC3", { min: lo, max: hi } as Partial<Acc>) };
    if (m.normals) attrs.NORMAL = this.push(m.normals, 34962, 5126, n, "VEC3");
    if (m.uv) attrs.TEXCOORD_0 = this.push(m.uv, 34962, 5126, n, "VEC2");
    prim.attributes = attrs;
    prim.indices = this.push(m.index, 34963, 5125, m.index.length, "SCALAR");
  }
  /** The finished file. */
  finish(glbApi: GlbApi): Uint8Array {
    const grown = new Uint8Array(this.size);
    grown.set(this.bin);
    let at = (this.bin.length + 3) & ~3;
    for (const c of this.chunks) { grown.set(c, at); at = (at + c.length + 3) & ~3; }
    this.json.buffers![0]!.byteLength = grown.length;
    return new Uint8Array(glbApi.writeGlb(this.json as never, grown));
  }
}

/** Attribute names a rewritten primitive does not keep (everything but positions, normals and the first uv), for the reply. */
export function droppedKeys(prim: Prim): string[] {
  return Object.keys(prim.attributes ?? {}).filter((k) => !["POSITION", "NORMAL", "TEXCOORD_0"].includes(k));
}

/** What `loadGlbInput` returns. */
export interface GlbInput { path: string; rel: string; bytes: Uint8Array }

/**
 * Finds the .glb the tool was asked for inside the chat's folder and reads it.
 *
 * @param ctx - The tool's context.
 * @param input - The tool's input (`glb`).
 * @param name - The tool's name, for the messages.
 * @returns The file, or a message for the model.
 */
export async function loadGlbInput(ctx: ToolCtx, input: Record<string, unknown>, name: string): Promise<GlbInput | { output: string }> {
  if (!ctx.workspace || typeof input.glb !== "string" || !/\.glb$/i.test(input.glb)) return { output: `${name} needs a .glb file in this chat's folder.` };
  const path = await resolveInWorkspace(ctx.workspace, input.glb).catch(() => undefined);
  const info = path ? await stat(path).catch(() => undefined) : undefined;
  if (!path || !info?.isFile()) return { output: `Could not find ${input.glb} in this chat's folder.` };
  if (info.size > MAX_GLB_BYTES) return { output: "That GLB is too big to read here." };
  return { path, rel: input.glb, bytes: new Uint8Array(await readFile(path)) };
}

/**
 * Writes the new file beside the original (as `out`, or the name with `suffix`), never over an existing file.
 *
 * @param ctx - The tool's context.
 * @param input - The tool's input (`out`).
 * @param from - The file that was read.
 * @param suffix - The default ending, such as ".clean.glb".
 * @param bytes - The new file.
 * @returns The path as the model sees it, or a message for the model.
 */
export async function saveGlbOutput(ctx: ToolCtx, input: Record<string, unknown>, from: GlbInput, suffix: string, bytes: Uint8Array): Promise<{ rel: string } | { output: string }> {
  const rel = typeof input.out === "string" && /\.glb$/i.test(input.out) ? input.out : `${join(dirname(from.rel), basename(from.rel, extname(from.rel)))}${suffix}`;
  const target = await resolveInWorkspace(ctx.workspace!, rel).catch(() => undefined);
  if (!target || target === from.path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .glb inside this chat's folder)." };
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return { rel };
}
