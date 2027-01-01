/**
 * The chat's `model_clean` tool: cleans the meshes of a GLB in the chat's folder with the same rules as the 3D editor's
 * Clean-up row (plugins/model-editor/ui/mesh-clean.js, loaded while that plugin is active): `clean` merges corners at the
 * same place and drops flat triangles and unused corners, `recalc` makes every front side agree and point outwards,
 * `flip` turns every front side around. Texture seams and hard edges stay (corners only merge when their uv and normal
 * match). A new .glb is written beside the original. Skinned and morphing meshes are left as they are and said so.
 */
import type { AgentTool } from "@kesher/agent";
import { GlbWriter, droppedKeys, loadGlbInput, pickMeshes, readPlainPrim, saveGlbOutput, type GlbApi, type PlainMesh } from "./model-glb-edit.js";
import type { Gltf } from "./model-subdivide-tool.js";

/** The part of the editor's clean-up module this tool uses (a plain browser module, so it has no types of its own). */
export interface CleanApi {
  OPS: string[];
  cleanMesh(mesh: PlainMesh, o?: { distance?: number }): PlainMesh & { index: Uint32Array; merged: number; degenerate: number; unused: number };
  recalcNormals(mesh: PlainMesh, outward?: boolean): { index: Uint32Array; flipped: number; pieces: number };
  flipWinding(index: Uint32Array): Uint32Array;
  fillHoles(mesh: PlainMesh, o?: { maxEdges?: number }): PlainMesh & { index: Uint32Array; filled: number; added: number; left: number };
  removeLoose(mesh: PlainMesh, o?: { minTris?: number; minShare?: number }): PlainMesh & { index: Uint32Array; pieces: number; removed: number; trisRemoved: number };
  orientNormals(normals: Float32Array, positions: Float32Array, index: Uint32Array): Float32Array;
  meshSize(positions: Float32Array): number;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_CLEAN_NOTE = "model_clean tidies the meshes of a .glb in this chat's folder for a game: clean (merge corners at the same place, drop flat triangles and unused corners), recalc (make every front side agree and face outwards) or flip (turn every front side around), fill (close open holes with a cap) or loose (remove small floating pieces), and writes a new .glb; the user can do the same in the 3D editor's Clean-up row.";

/** What `cleanGlb` returns (`nonManifoldFound` and `nonManifoldFixed` only when the non-manifold option was on). */
export interface CleanGlbResult { bytes: Uint8Array; primitives: number; merged: number; degenerate: number; flipped: number; filled: number; added: number; left: number; removed: number; notes: string[]; nonManifoldFound?: number; nonManifoldFixed?: number }

/** An edge (vertex `a` < vertex `b`) and the faces that use it. */
export interface MeshEdge { a: number; b: number; faces: number[] }
/** The edges of a mesh that are not used by exactly two faces. */
export interface EdgeReport { nonManifold: MeshEdge[]; boundary: MeshEdge[] }

function edgeMap(index: ArrayLike<number>): Map<string, MeshEdge> {
  const edges = new Map<string, MeshEdge>();
  for (let f = 0; f < Math.floor(index.length / 3); f++) {
    for (let k = 0; k < 3; k++) {
      const p = index[f * 3 + k]!, q = index[f * 3 + (k + 1) % 3]!;
      if (p === q) continue;
      const a = Math.min(p, q), b = Math.max(p, q), key = `${a}_${b}`, e = edges.get(key);
      if (e) e.faces.push(f); else edges.set(key, { a, b, faces: [f] });
    }
  }
  return edges;
}

/**
 * Finds the non-manifold edges (used by more than two faces) and the boundary edges (used by one face) of an indexed triangle mesh.
 *
 * @param index - Three vertex numbers per triangle.
 * @returns The two lists, each edge with the faces that use it.
 */
export function findNonManifoldEdges(index: ArrayLike<number>): EdgeReport {
  const nonManifold: MeshEdge[] = [], boundary: MeshEdge[] = [];
  for (const e of edgeMap(index).values()) {
    if (e.faces.length > 2) nonManifold.push(e); else if (e.faces.length === 1) boundary.push(e);
  }
  return { nonManifold, boundary };
}

/**
 * Splits vertices so that no edge is used by more than two faces: on each such edge the first two faces stay, every other
 * face gets its own copy of the edge's two vertices (position, normal and uv are copied). A mesh with no such edge comes back as it is.
 *
 * @param mesh - The mesh (no index means every three vertices are one triangle).
 * @returns The new mesh and how many non-manifold edges were found and fixed.
 */
export function repairNonManifoldEdges(mesh: PlainMesh): { mesh: PlainMesh & { index: Uint32Array }; found: number; fixed: number } {
  const count = mesh.positions.length / 3;
  const index = mesh.index ? Uint32Array.from(mesh.index) : Uint32Array.from({ length: count }, (_, i) => i);
  const { nonManifold } = findNonManifoldEdges(index);
  if (!nonManifold.length) return { mesh: { ...mesh, index: mesh.index ? mesh.index : index }, found: 0, fixed: 0 };
  const copies: number[] = [], copyOf = new Map<string, number>();
  for (const e of nonManifold) for (const f of e.faces.slice(2)) for (const v of [e.a, e.b]) {
    const key = `${f}_${v}`;
    let c = copyOf.get(key);
    if (c === undefined) { c = count + copies.length; copies.push(v); copyOf.set(key, c); }
    for (let k = 0; k < 3; k++) if (index[f * 3 + k] === v) index[f * 3 + k] = c;
  }
  const grow = (src: Float32Array, size: number): Float32Array => {
    const out = new Float32Array(src.length + copies.length * size);
    out.set(src);
    copies.forEach((v, i) => out.set(src.subarray(v * size, v * size + size), src.length + i * size));
    return out;
  };
  const out: PlainMesh & { index: Uint32Array } = { positions: grow(mesh.positions, 3), index, ...(mesh.uv ? { uv: grow(mesh.uv, 2) } : {}), ...(mesh.normals ? { normals: grow(mesh.normals, 3) } : {}) };
  return { mesh: out, found: nonManifold.length, fixed: nonManifold.length - findNonManifoldEdges(index).nonManifold.length };
}

/**
 * Cleans the meshes of a GLB.
 *
 * @param api - The editor's clean-up module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param op - One of the module's OPS.
 * @param distance - For `clean`: corners closer than this fraction of the mesh's size merge (0 = only the same place).
 * @param mesh - A mesh or node name (every mesh when empty).
 * @param opts - `maxEdges` for `fill` (longest hole border to close), `minShare` for `loose` (pieces under this share of the biggest go).
 * @returns The new file and counts, or a reason it could not be done.
 */
export function cleanGlb(api: CleanApi, glbApi: GlbApi, glb: Uint8Array, op: string, distance = 0, mesh?: string, opts: { maxEdges?: number; minShare?: number; nonManifold?: boolean } = {}): CleanGlbResult | { error: string } {
  if (!api.OPS.includes(op)) return { error: `op must be one of ${api.OPS.join(", ")}.` };
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf, meshes = pickMeshes(json, mesh);
  if (!meshes.size) return { error: mesh ? `No mesh named "${mesh}" in that GLB.` : "That GLB has no mesh." };
  const w = new GlbWriter(json, read.bin), notes: string[] = [];
  let primitives = 0, merged = 0, degenerate = 0, flipped = 0, filled = 0, added = 0, left = 0, removed = 0, nmFound = 0, nmFixed = 0;
  for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? []) {
    const label = json.meshes?.[m]?.name ?? `mesh ${m}`, src = readPlainPrim(json, read.bin, prim);
    if (typeof src === "string") { notes.push(`${label}: ${src}`); continue; }
    const dropped = droppedKeys(prim);
    try {
      let out: PlainMesh & { index: Uint32Array };
      if (op === "clean") {
        const r = api.cleanMesh(src, { distance: Math.max(0, distance) * api.meshSize(src.positions) });
        merged += r.merged; degenerate += r.degenerate;
        out = r;
      } else if (op === "fill") {
        const r = api.fillHoles(src, { ...(opts.maxEdges ? { maxEdges: opts.maxEdges } : {}) });
        filled += r.filled; added += r.added; left += r.left;
        if (!r.filled) { notes.push(`${label}: no hole to close${r.left ? ` (${r.left} too long or tangled)` : ""}`); continue; }
        out = r;
      } else if (op === "loose") {
        const r = api.removeLoose(src, { ...(opts.minShare !== undefined ? { minShare: opts.minShare } : {}) });
        removed += r.removed;
        if (!r.removed) { notes.push(`${label}: no loose piece`); continue; }
        out = r;
      } else {
        let index: Uint32Array;
        if (op === "flip") { index = api.flipWinding(src.index ?? Uint32Array.from({ length: src.positions.length / 3 }, (_, i) => i)); flipped += index.length / 3; }
        else { const r = api.recalcNormals(src); index = r.index; flipped += r.flipped; }
        out = { ...src, index, ...(src.normals ? { normals: api.orientNormals(src.normals, src.positions, index) } : {}) };
      }
      if (op === "clean" && out.normals) out = { ...out, normals: api.orientNormals(out.normals, out.positions, out.index) };
      if (opts.nonManifold) {
        const r = repairNonManifoldEdges(out);
        nmFound += r.found; nmFixed += r.fixed;
        out = r.mesh;
      }
      w.setPrim(prim, out);
      primitives++;
      for (const k of dropped) if (!notes.includes(`${k} not carried over`)) notes.push(`${k} not carried over`);
    } catch (e) { notes.push(`${label}: ${e instanceof Error ? e.message : "could not be cleaned"}`); }
  }
  if (!primitives) return { error: notes.length ? `Nothing to change (${notes.slice(0, 4).join("; ")}).` : "Nothing to change." };
  return { bytes: w.finish(glbApi), primitives, merged, degenerate, flipped, filled, added, left, removed, notes, ...(opts.nonManifold ? { nonManifoldFound: nmFound, nonManifoldFixed: nmFixed } : {}) };
}

/** What the tool needs. */
export interface ModelCleanDeps {
  /** Loads the plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ clean: CleanApi; glb: GlbApi }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_clean`.
 */
export function modelCleanTool(d: ModelCleanDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_clean",
      description: "Tidy the meshes of a 3D model for a game. `op` clean: merge corners at the same place (also those within `distance`, a fraction of the mesh's size such as 0.0001; texture seams and hard edges stay) and drop triangles with no area and corners nothing uses; recalc: make every front side agree with its neighbours and face outwards (fixes inside-out or patchy shading); flip: turn every front side around; fill: close open holes with a cap of triangles (borders up to `maxEdges` long, default 64); loose: remove floating pieces smaller than `minShare` (default 0.1) of the biggest piece. Works on a .glb in this chat's folder and writes a new .glb beside it (or as `out`); the original is never changed. `mesh` names one mesh or node (all when empty). Skinned and morphing meshes are left alone and listed.",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          op: { type: "string", enum: ["clean", "recalc", "flip", "fill", "loose"] },
          maxEdges: { type: "number", description: "For fill: the longest hole border to close, in edges (3-1000, default 64)." },
          minShare: { type: "number", description: "For loose: pieces with fewer triangles than this share of the biggest piece go (0-1, default 0.1)." },
          distance: { type: "number", description: "For clean: merge distance as a fraction of the mesh's size (default 0 = only the same place; at most 0.05)." },
          nonManifold: { type: "boolean", description: "Also split vertices so no edge is used by more than two faces (default false)." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .clean.glb)." },
        },
        required: ["glb", "op"],
      },
    },
    preview: async (input) => `Clean (${String(input.op ?? "?")}) the meshes of ${String(input.glb ?? "a .glb")} into a new file.`,
    async run(input, ctx) {
      const file = await loadGlbInput(ctx, input, "model_clean");
      if ("output" in file) return file;
      const { clean, glb } = await d.load();
      const dist = Math.min(0.05, Math.max(0, Number(input.distance) || 0));
      const r = cleanGlb(clean, glb, file.bytes, String(input.op ?? ""), dist, typeof input.mesh === "string" && input.mesh ? input.mesh : undefined, { ...(input.nonManifold === true ? { nonManifold: true } : {}), ...(Number(input.maxEdges) > 0 ? { maxEdges: Number(input.maxEdges) } : {}), ...(input.minShare !== undefined && input.minShare !== "" && Number.isFinite(Number(input.minShare)) ? { minShare: Math.min(1, Math.max(0, Number(input.minShare))) } : {}) });
      if ("error" in r) return { output: r.error };
      const saved = await saveGlbOutput(ctx, input, file, ".clean.glb", r.bytes);
      if ("output" in saved) return saved;
      const what = input.op === "fill" ? `closed ${r.filled} hole${r.filled === 1 ? "" : "s"} with ${r.added} triangle${r.added === 1 ? "" : "s"}${r.left ? ` (${r.left} border${r.left === 1 ? "" : "s"} too long or tangled, left open)` : ""}` : input.op === "loose" ? `removed ${r.removed} loose piece${r.removed === 1 ? "" : "s"}` : input.op === "clean" ? `merged ${r.merged} corner${r.merged === 1 ? "" : "s"}, dropped ${r.degenerate} flat triangle${r.degenerate === 1 ? "" : "s"}` : input.op === "recalc" ? `turned ${r.flipped} triangle${r.flipped === 1 ? "" : "s"} to face the same way` : `flipped ${r.flipped} triangles`;
      return { output: `Cleaned ${r.primitives} mesh part${r.primitives === 1 ? "" : "s"}: ${what}. ${r.nonManifoldFound !== undefined ? ` Non-manifold edges: ${r.nonManifoldFound} found, ${r.nonManifoldFixed} fixed.` : ""} Saved as ${saved.rel}.${r.notes.length ? ` Notes: ${r.notes.slice(0, 6).join("; ")}.` : ""}` };
    },
  };
}
