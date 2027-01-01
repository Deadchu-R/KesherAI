/**
 * The chat's `model_uv` tool: gives the meshes of a GLB in the chat's folder new picture coordinates (UVs) by box, planar
 * or cylindrical projection, with the same maths as the 3D editor's "Project UVs" row (plugins/model-editor/ui/uv-project.js,
 * loaded while that plugin is active). The result is a new .glb beside the original (the original is never changed). A corner
 * that two sides need to place differently (the edge of a box, the seam of a cylinder) is copied, and everything else a
 * corner carries (normals, colours, a second uv set, bone weights) is copied with it byte for byte; tangents depend on the
 * uv, so they are dropped (a viewer makes new ones). No model is loaded and nothing is downloaded: it is plain arithmetic.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import type { SkinApi } from "./model-bones-tool.js";
import { readAcc, type Acc, type Gltf, type Prim } from "./model-subdivide-tool.js";

/** The part of the editor's uv-project module this tool uses (a plain browser module, so it has no types of its own). */
export interface UvApi {
  MODES: string[];
  AXES: string[];
  projectUV(mesh: { positions: Float32Array; index?: Uint32Array | null }, mode: string, o?: { axis?: string; tile?: number; dir?: number[]; up?: number[]; back?: string }): { positions: Float32Array; index: Uint32Array; uv: Float32Array; remap: Uint32Array; skipped?: number };
  uvStats(uv: Float32Array, index: Uint32Array | null): { triangles: number; mirrored: number; degenerate: number; outside: number; area: number };
  packUV(uv: Float32Array, index: Uint32Array | null, o?: { padding?: number; rotate?: boolean }): { uv: Float32Array; islands: number; scale: number; rotated: number; used: number };
}

/** Three finite numbers from a tool input, or null. */
function numVec(v: unknown): number[] | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as number[]) : null;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_UV_NOTE = "model_uv gives the meshes of a .glb in this chat's folder new UVs (picture coordinates) by box, planar (front/side/top) or cylindrical projection, fitted into the picture or repeating every `tile` units, and writes a new .glb; `pack` (or mode \"pack\" for the UVs a file already has) lays the UV islands out side by side in the square without overlap, for baking and atlases; the user can do the same in the 3D editor's UV row, which also shows the layout and a checker.";

const MAX_GLB_BYTES = 64 * 1024 * 1024;
const SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** What `uvGlb` returns. */
export interface UvResult { bytes: Uint8Array; primitives: number; triangles: number; mirrored: number; copiedCorners: number; dropped: string[]; islands?: number; used?: number }

/**
 * Reads the elements of a vertex attribute as tight bytes (whatever its number type), or a reason it cannot.
 *
 * @param json - The glTF.  @param bin - The binary chunk.  @param at - The accessor.
 */
export function rawElements(json: Gltf, bin: Uint8Array, at: number): { bytes: Uint8Array; size: number; acc: Acc } | string {
  const acc = json.accessors?.[at];
  if (!acc || acc.bufferView === undefined) return "an attribute has no data of its own";
  const view = json.bufferViews?.[acc.bufferView], w = WIDTH[acc.type], c = SIZE[acc.componentType];
  if (!view || !w || !c) return "an attribute has a kind this tool does not copy";
  const size = w * c, stride = view.byteStride ?? size, base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  if (!Number.isInteger(stride) || stride < size || !Number.isInteger(acc.count) || acc.count < 1) return "an attribute has an unusable stride or count";
  if (!Number.isFinite(base) || base < 0 || base + (acc.count - 1) * stride + size > bin.byteLength) return "an attribute runs past the file";
  const bytes = new Uint8Array(acc.count * size);
  for (let i = 0; i < acc.count; i++) bytes.set(bin.subarray(base + i * stride, base + i * stride + size), i * size);
  return { bytes, size, acc };
}

/**
 * Projects the UVs of meshes of a GLB and returns the new file. Only plain triangle primitives are changed; a morphing
 * or non-triangle primitive is left as it is and said so.
 *
 * @param uvApi - The editor's uv-project module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param o - `mode`, `axis`, `tile`, and `mesh` (a mesh or node name; every mesh when empty).
 * @returns The new file and counts, or a reason it could not be done.
 */
export function uvGlb(uvApi: UvApi, glbApi: Pick<SkinApi, "readGlb" | "writeGlb">, glb: Uint8Array, o: { mode: string; axis?: string; tile?: number; dir?: number[]; up?: number[]; back?: string; mesh?: string; pack?: boolean; padding?: number }): UvResult | { error: string } {
  const packOnly = o.mode === "pack";
  if (!packOnly && !uvApi.MODES.includes(o.mode)) return { error: `mode must be one of ${[...uvApi.MODES, "pack"].join(", ")}.` };
  if (o.axis !== undefined && !uvApi.AXES.includes(o.axis)) return { error: `axis must be one of ${uvApi.AXES.join(", ")}.` };
  if (o.pack && o.tile) return { error: "pack and tile do not go together (tiling repeats the picture; packing fits islands in it)." };
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf, bin = read.bin;
  const meshes = new Set<number>();
  (json.nodes ?? []).forEach((n) => { if (n.mesh !== undefined && (!o.mesh || n.name === o.mesh || json.meshes?.[n.mesh]?.name === o.mesh)) meshes.add(n.mesh); });
  if (!meshes.size) return { error: o.mesh ? `No mesh named "${o.mesh}" in that GLB.` : "That GLB has no mesh." };
  json.accessors ??= []; json.bufferViews ??= []; json.buffers ??= [{ byteLength: 0 }];
  const chunks: Uint8Array[] = [];
  let size = (bin.length + 3) & ~3;
  const push = (bytes: Uint8Array, target: number, componentType: number, count: number, type: string, extra: Partial<Acc> = {}): number => {
    json.bufferViews!.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, target });
    json.accessors!.push({ bufferView: json.bufferViews!.length - 1, componentType, count, type, ...extra });
    chunks.push(bytes);
    size = (size + bytes.length + 3) & ~3;
    return json.accessors!.length - 1;
  };
  const dropped = new Set<string>(), skipped: string[] = [];
  let primitives = 0, triangles = 0, mirrored = 0, copied = 0, islands = 0, usedSum = 0;
  const packOpts = { ...(Number.isFinite(o.padding) ? { padding: o.padding as number } : {}) };
  for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? [] as Prim[]) {
    const at = prim.attributes ?? {}, label = json.meshes?.[m]?.name ?? `mesh ${m}`;
    if ((prim.mode ?? 4) !== 4) { skipped.push(`${label}: not a triangle mesh`); continue; }
    if (prim.targets?.length) { skipped.push(`${label}: morphing meshes are not changed`); continue; }
    const positions = readAcc(json, bin, at.POSITION, "float"), index = prim.indices === undefined ? null : readAcc(json, bin, prim.indices, "index");
    if (typeof positions === "string" || typeof index === "string") { skipped.push(`${label}: ${typeof positions === "string" ? positions : index}`); continue; }
    if (json.accessors[at.POSITION!]!.type !== "VEC3") { skipped.push(`${label}: unusual position shape`); continue; }
    if (packOnly) { // only the picture coordinates change: read them, pack them, write a new TEXCOORD_0 (the corners stay)
      if (at.TEXCOORD_0 === undefined) { skipped.push(`${label}: no UVs to pack (project them first)`); continue; }
      const old = readAcc(json, bin, at.TEXCOORD_0, "float");
      if (typeof old === "string" || json.accessors[at.TEXCOORD_0]!.type !== "VEC2" || old.length / 2 !== positions.length / 3) { skipped.push(`${label}: ${typeof old === "string" ? old : "unusual UVs"}`); continue; }
      let pk;
      try { pk = uvApi.packUV(old as Float32Array, index as Uint32Array | null, packOpts); }
      catch (e) { skipped.push(`${label}: ${e instanceof Error ? e.message : "could not pack"}`); continue; }
      prim.attributes = { ...at, TEXCOORD_0: push(new Uint8Array(pk.uv.buffer, pk.uv.byteOffset, pk.uv.byteLength), 34962, 5126, pk.uv.length / 2, "VEC2") };
      if (prim.attributes.TANGENT !== undefined) { delete prim.attributes.TANGENT; dropped.add("TANGENT (made again by the viewer)"); }
      const s = uvApi.uvStats(pk.uv, index as Uint32Array | null);
      primitives++; triangles += s.triangles; mirrored += s.mirrored; islands += pk.islands; usedSum += pk.used;
      continue;
    }
    // Every other per-corner attribute is read as bytes first, so a mesh that cannot be copied whole is left untouched.
    const others: Array<{ name: string; elem: { bytes: Uint8Array; size: number; acc: Acc } }> = [];
    let bad = "";
    for (const [name, acc] of Object.entries(at)) {
      if (name === "POSITION" || name === "TEXCOORD_0") continue;
      if (name === "TANGENT") { dropped.add("TANGENT (made again by the viewer)"); continue; }
      const e = rawElements(json, bin, acc);
      if (typeof e === "string") { bad = `${name}: ${e}`; break; }
      if (e.acc.count !== positions.length / 3) { bad = `${name} does not fit the corners`; break; }
      others.push({ name, elem: e });
    }
    if (bad) { skipped.push(`${label}: ${bad}`); continue; }
    let r;
    try { r = uvApi.projectUV({ positions: positions as Float32Array, index: index as Uint32Array | null }, o.mode, { ...(o.axis ? { axis: o.axis } : {}), ...(o.tile ? { tile: o.tile } : {}), ...(o.dir ? { dir: o.dir } : {}), ...(o.up ? { up: o.up } : {}), ...(o.back ? { back: o.back } : {}) }); }
    catch (e) { skipped.push(`${label}: ${e instanceof Error ? e.message : "could not project"}`); continue; }
    let packed: { islands: number; used: number } | null = null;
    if (o.pack) {
      try { const pk = uvApi.packUV(r.uv, r.index, packOpts); r.uv = pk.uv; packed = pk; }
      catch (e) { skipped.push(`${label}: not packed (${e instanceof Error ? e.message : "could not pack"})`); }
    }
    const n = r.remap.length, attrs: Record<string, number> = {};
    const posAcc = json.accessors[at.POSITION!]! as Acc & { min?: number[]; max?: number[] };
    attrs.POSITION = push(new Uint8Array(r.positions.buffer, r.positions.byteOffset, r.positions.byteLength), 34962, 5126, n, "VEC3", { ...(posAcc.min ? { min: posAcc.min } : {}), ...(posAcc.max ? { max: posAcc.max } : {}) } as Partial<Acc>);
    attrs.TEXCOORD_0 = push(new Uint8Array(r.uv.buffer, r.uv.byteOffset, r.uv.byteLength), 34962, 5126, n, "VEC2");
    for (const { name, elem } of others) {
      const out = new Uint8Array(n * elem.size);
      for (let i = 0; i < n; i++) out.set(elem.bytes.subarray(r.remap[i]! * elem.size, (r.remap[i]! + 1) * elem.size), i * elem.size);
      const a = elem.acc;
      attrs[name] = push(out, 34962, a.componentType, n, a.type, { ...(a.normalized ? { normalized: true } : {}) });
    }
    prim.attributes = attrs;
    prim.indices = push(new Uint8Array(r.index.buffer, r.index.byteOffset, r.index.byteLength), 34963, 5125, r.index.length, "SCALAR");
    const s = uvApi.uvStats(r.uv, r.index);
    primitives++; triangles += s.triangles; mirrored += s.mirrored; copied += n - positions.length / 3;
    if (packed) { islands += packed.islands; usedSum += packed.used; }
  }
  if (!primitives) return { error: skipped.length ? `Nothing to change (${skipped.slice(0, 4).join("; ")}).` : "Nothing to change." };
  const grown = new Uint8Array(size);
  grown.set(bin);
  let pos = (bin.length + 3) & ~3;
  for (const c of chunks) { grown.set(c, pos); pos = (pos + c.length + 3) & ~3; }
  json.buffers[0]!.byteLength = grown.length;
  return { bytes: new Uint8Array(glbApi.writeGlb(json, grown)), primitives, triangles, mirrored, copiedCorners: copied, dropped: [...dropped, ...skipped], ...(islands ? { islands, used: usedSum / primitives } : {}) };
}

/** What the tool needs. */
export interface ModelUvDeps {
  /** Loads the two plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ uv: UvApi; glb: Pick<SkinApi, "readGlb" | "writeGlb"> }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_uv`.
 */
export function modelUvTool(d: ModelUvDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_uv",
      description: "Give the meshes of a 3D model new UVs (picture coordinates) so a texture fits: `mode` box (each side of the part gets its own upright cell of a 3x2 sheet, or world-size tiles), planar (one flat projection along `axis`: z = from the front, x = from the side, y = from above, auto = the thinnest direction) or cylindrical (around `axis`, default y). By default the picture is fitted into 0-1; with `tile` (a size in the model's own units, before any node scale) it repeats every `tile` units, which suits floors and walls. Works on a .glb in this chat's folder and writes a new .glb beside it (or as `out`); the original is never changed. Corners shared by two sides are copied; tangents are dropped; morphing meshes are left alone and listed. `mesh` names one node or mesh (all when empty).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          mode: { type: "string", enum: ["box", "planar", "cylindrical", "view", "pack"], description: "view = project along dir/up like Blender's Project From View (faces looking away get uv 0,0). pack = only lay out the UVs the file already has (islands side by side, no overlap)." },
          pack: { type: "boolean", description: "After a box/planar/cylindrical projection, also pack the islands into the 0-1 square (not with tile)." },
          padding: { type: "number", description: "Gap between islands as a share of the picture (default 0.01, at most 0.05)." },
          axis: { type: "string", enum: ["auto", "x", "y", "z"], description: "planar: the direction to look along; cylindrical: the cylinder's axis. Ignored by box." },
          dir: { type: "array", items: { type: "number" }, description: "view: the way the camera looks, [x,y,z]." },
          up: { type: "array", items: { type: "number" }, description: "view: the camera's up vector (default [0,1,0])." },
          back: { type: "string", enum: ["skip", "keep"], description: "view: skip (default) leaves faces that look away at uv 0,0; keep projects them too (mirrored)." },
          tile: { type: "number", description: "Model units one picture covers (repeating). Omit to fit the picture to the part." },
          mesh: { type: "string", description: "The node or mesh name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .uv.glb)." },
        },
        required: ["glb", "mode"],
      },
    },
    preview: async (input) => input.mode === "pack" ? `Pack the UV islands of ${String(input.glb ?? "a .glb")} into a new file.` : `Project ${String(input.mode ?? "?")} UVs on the meshes of ${String(input.glb ?? "a .glb")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.glb !== "string" || !/\.glb$/i.test(input.glb)) return { output: "model_uv needs a .glb file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.glb).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.glb} in this chat's folder.` };
      if (info.size > MAX_GLB_BYTES) return { output: "That GLB is too big to read here." };
      const { uv, glb } = await d.load();
      const tile = Number(input.tile);
      const r = uvGlb(uv, glb, await readFile(path), { mode: String(input.mode ?? ""), ...(typeof input.axis === "string" ? { axis: input.axis } : {}), ...(numVec(input.dir) ? { dir: numVec(input.dir)! } : {}), ...(numVec(input.up) ? { up: numVec(input.up)! } : {}), ...(input.back === "skip" || input.back === "keep" ? { back: input.back } : {}), ...(Number.isFinite(tile) && tile > 0 ? { tile } : {}), ...(typeof input.mesh === "string" && input.mesh ? { mesh: input.mesh } : {}), ...(input.pack === true ? { pack: true } : {}), ...(Number.isFinite(Number(input.padding)) && input.padding !== null && input.padding !== "" ? { padding: Number(input.padding) } : {}) });
      if ("error" in r) return { output: r.error };
      const rel = typeof input.out === "string" && /\.glb$/i.test(input.out) ? input.out : `${join(dirname(input.glb), basename(input.glb, extname(input.glb)))}.uv.glb`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .glb inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, r.bytes);
      const notes = [r.mirrored ? `${r.mirrored} of ${r.triangles} triangles face away from the projection and show the picture mirrored (normal for planar)` : "", r.dropped.length ? `Not carried over / not changed: ${r.dropped.slice(0, 6).join("; ")}` : ""].filter(Boolean);
      const packNote = r.islands ? ` Packed ${r.islands} UV island${r.islands === 1 ? "" : "s"} into the square (${Math.round((r.used ?? 0) * 100)}% covered).` : "";
      return { output: `${input.mode === "pack" ? "Packed the UVs on" : `Projected ${String(input.mode)} UVs on`} ${r.primitives} mesh part${r.primitives === 1 ? "" : "s"} (${r.triangles} triangles${r.copiedCorners ? `, ${r.copiedCorners} corners copied at the seams` : ""}). Saved as ${rel}.${packNote}${notes.length ? ` ${notes.join(". ")}.` : ""}` };
    },
  };
}
