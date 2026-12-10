/**
 * The chat's `model_solidify` tool: gives the meshes of a GLB in the chat's folder a wall thickness with the same maths
 * as the 3D editor's Thickness row (plugins/model-editor/ui/solidify.js, loaded while that plugin is active): a closed
 * mesh becomes hollow, a sheet becomes a slab with walls along its open edges. The meshes are changed in place in a new
 * .glb written beside the original. Skinned, morphing and animated meshes are left as they are and said so.
 */
import type { AgentTool } from "@kesher/agent";
import { GlbWriter, loadGlbInput, pickMeshes, readPlainPrim, saveGlbOutput, type GlbApi, type PlainMesh } from "./model-glb-edit.js";
import type { Gltf } from "./model-subdivide-tool.js";

/** The part of the editor's solidify module this tool uses (a plain browser module, so it has no types of its own). */
export interface SolidifyApi {
  LIMITS: { tris: number };
  solidify(mesh: PlainMesh, thickness: number, o?: { outward?: boolean; even?: boolean }): PlainMesh & { index: Uint32Array; trisBefore: number; trisAfter: number; borders: number };
}

/** The one line the model gets when the tool is offered. */
export const MODEL_SOLIDIFY_NOTE = "model_solidify gives the meshes of a .glb in this chat's folder a wall thickness (a closed mesh becomes hollow, a sheet becomes a slab with walls on its open edges; good for 3D printing, leaves, cloth, walls drawn as one plane); it writes a new .glb; the user can do the same in the 3D editor's Thickness row.";

/** What `solidifyGlb` returns. */
export interface SolidifyResult { bytes: Uint8Array; meshes: number; trisBefore: number; trisAfter: number; borders: number; notes: string[] }

/**
 * Gives a GLB's meshes a thickness.
 *
 * @param api - The editor's solidify module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param o - `thickness` (above 0, in the model's units), `outward` (the new skin outside), `mesh` (a node or mesh name; all when empty).
 * @returns The new file and counts, or a reason it could not be done.
 */
export function solidifyGlb(api: SolidifyApi, glbApi: GlbApi, glb: Uint8Array, o: { thickness: number; outward?: boolean; mesh?: string }): SolidifyResult | { error: string } {
  if (!Number.isFinite(o.thickness) || o.thickness <= 0) return { error: "The thickness must be a number above 0, in the model's own units (a model in metres: 0.01 is one centimetre)." };
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf, nodes = json.nodes ?? [];
  const meshes = pickMeshes(json, o.mesh);
  if (!meshes.size) return { error: o.mesh ? `No mesh named "${o.mesh}" in that GLB.` : "That GLB has no mesh." };
  const animated = new Set<number>();
  for (const a of json.animations ?? []) for (const c of a.channels ?? []) if (c.target?.node !== undefined) animated.add(c.target.node);
  const w = new GlbWriter(json, read.bin), notes: string[] = [];
  let done = 0, trisBefore = 0, trisAfter = 0, borders = 0;
  for (const m of meshes) {
    const label = json.meshes?.[m]?.name ?? `mesh ${m}`;
    if (nodes.some((n, i) => n.mesh === m && (n.skin !== undefined || animated.has(i)))) { notes.push(`${label}: skinned or animated meshes are not changed`); continue; }
    const made: Array<ReturnType<SolidifyApi["solidify"]>> = [];
    const prims = json.meshes?.[m]?.primitives ?? [];
    let fine = true;
    for (const prim of prims) {
      const src = readPlainPrim(json, read.bin, prim);
      if (typeof src === "string") { notes.push(`${label}: ${src}`); fine = false; break; }
      const tris = src.index ? src.index.length / 3 : src.positions.length / 9;
        if (tris > api.LIMITS.tris) { notes.push(`${label}: too many triangles (the most is ${api.LIMITS.tris})`); fine = false; break; }
      try { made.push(api.solidify(src, o.thickness, { outward: o.outward === true })); } catch (e) { notes.push(`${label}: ${e instanceof Error ? e.message : "could not be solidified"}`); fine = false; break; }
    }
    if (!fine || !made.length) continue;
    prims.forEach((p, i) => { w.setPrim(p, made[i]!); trisBefore += made[i]!.trisBefore; trisAfter += made[i]!.trisAfter; borders += made[i]!.borders; });
    done++;
  }
  if (!done) return { error: notes.length ? `Nothing to change (${notes.slice(0, 4).join("; ")}).` : "Nothing to change." };
  return { bytes: w.finish(glbApi), meshes: done, trisBefore, trisAfter, borders, notes };
}

/** What the tool needs. */
export interface ModelSolidifyDeps {
  /** Loads the plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ solidify: SolidifyApi; glb: GlbApi }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_solidify`.
 */
export function modelSolidifyTool(d: ModelSolidifyDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_solidify",
      description: "Give a 3D model's surfaces a wall thickness (Blender's Solidify, Max's Shell): a closed mesh (a ball, a box) becomes hollow with an inner skin, a sheet (a leaf, cloth, a plane drawn as a wall) becomes a slab with walls along its open edges. `thickness` is in the model's own units (a model in metres: 0.01 is a centimetre). By default the new skin lies inside the surface, so the shape keeps its outline; with `outward` it lies outside. Writes a new .glb and leaves the original as it is. Skinned or animated meshes are not changed.",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          thickness: { type: "number", description: "The wall's thickness, above 0, in the model's units." },
          outward: { type: "boolean", description: "Put the new skin outside the surface instead of inside." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .solid.glb)." },
        },
        required: ["glb", "thickness"],
      },
    },
    preview: async (input) => `Give the meshes of ${String(input.glb ?? "a .glb")} a wall thickness into a new file.`,
    async run(input, ctx) {
      const file = await loadGlbInput(ctx, input, "model_solidify");
      if ("output" in file) return file;
      const { solidify, glb } = await d.load();
      const r = solidifyGlb(solidify, glb, file.bytes, { thickness: Number(input.thickness), outward: input.outward === true, ...(typeof input.mesh === "string" && input.mesh ? { mesh: input.mesh } : {}) });
      if ("error" in r) return { output: r.error };
      const saved = await saveGlbOutput(ctx, input, file, ".solid.glb", r.bytes);
      if ("output" in saved) return saved;
      return { output: `${r.meshes} mesh${r.meshes === 1 ? "" : "es"} given a thickness of ${Number(input.thickness)} (${r.trisBefore} → ${r.trisAfter} triangles${r.borders ? `, ${r.borders} open edge${r.borders === 1 ? "" : "s"} closed with walls` : ", closed mesh: hollow"}). Saved as ${saved.rel}.${r.notes.length ? ` Left alone: ${r.notes.slice(0, 6).join("; ")}.` : ""}` };
    },
  };
}
