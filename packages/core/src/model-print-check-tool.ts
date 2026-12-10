/**
 * The chat's `model_print_check` tool: inspects a GLB in the chat's folder for 3D-printability defects (non-manifold
 * edges, open holes) and reports its bounding dimensions in mm. Optionally repairs watertightness in one click by
 * filling holes and recalculating normals outward. Uses the same pure-logic module as the 3D editor's Printability
 * panel (plugins/model-editor/ui/printability.js). A new .glb is written only when `repair` is true; otherwise the
 * tool is read-only.
 */
import type { AgentTool } from "@kesher/agent";
import { GlbWriter, loadGlbInput, pickMeshes, readPlainPrim, saveGlbOutput, type GlbApi, type PlainMesh } from "./model-glb-edit.js";
import type { Gltf } from "./model-subdivide-tool.js";

/** The part of the editor's printability module this tool uses. */
export interface PrintApi {
  inspect(mesh: PlainMesh, o?: { unitScale?: number }): {
    manifold: boolean; watertight: boolean; nonManifoldEdges: number; boundaryEdges: number;
    holes: number; boundsMm: { x: number; y: number; z: number }; tris: number; verts: number;
  };
  repairWatertight(cleanApi: unknown, mesh: PlainMesh & { index: Uint32Array }, o?: { maxEdges?: number }): {
    positions: Float32Array; index: Uint32Array; normals?: Float32Array; filled: number; flipped: number; watertight: boolean;
  };
}

/** The one line the model gets when the tool is offered. */
export const MODEL_PRINT_CHECK_NOTE = "model_print_check inspects a .glb for 3D printing: flags non-manifold edges and holes, reports bounding dimensions in mm, and with repair: true fills holes and fixes normals to make it watertight (writes a new .glb).";

/** What the tool needs. */
export interface ModelPrintCheckDeps {
  load: () => Promise<{ print: PrintApi; clean: unknown; glb: GlbApi }>;
}

/**
 * The tool.
 */
export function modelPrintCheckTool(d: ModelPrintCheckDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_print_check",
      description: "Inspect a .glb for 3D printing: flags non-manifold edges and open holes, reports bounding dimensions in mm. With repair: true, fills holes and fixes normals to make it watertight and writes a new .glb beside the original (or as out). unitScale converts model units to mm (default 1 = already mm). mesh names one mesh or node (all when empty).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          unitScale: { type: "number", description: "Multiplier from model units to mm (default 1)." },
          repair: { type: "boolean", description: "Fill holes and fix normals to make it watertight; writes a new .glb." },
          maxEdges: { type: "number", description: "For repair: longest hole border to close, in edges (3-1000, default 64)." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the repaired .glb (default: the name with .print.glb)." },
        },
        required: ["glb"],
      },
    },
    preview: async (input) => input.repair
      ? `Repair and check printability of ${String(input.glb ?? "a .glb")}.`
      : `Check printability of ${String(input.glb ?? "a .glb")}.`,
    async run(input, ctx) {
      const file = await loadGlbInput(ctx, input, "model_print_check");
      if ("output" in file) return file;
      const { print, clean, glb } = await d.load();
      const read = glb.readGlb(file.bytes);
      if (!read) return { output: "That is not a GLB file." };
      const json = read.json as unknown as Gltf;
      const meshes = pickMeshes(json, typeof input.mesh === "string" && input.mesh ? input.mesh : undefined);
      if (!meshes.size) return { output: input.mesh ? `No mesh named "${input.mesh}" in that GLB.` : "That GLB has no mesh." };

      const scale = typeof input.unitScale === "number" && input.unitScale > 0 ? input.unitScale : 1;
      let totalTris = 0, totalVerts = 0, totalNonManifold = 0, totalBoundary = 0, totalHoles = 0;
      let allManifold = true, allWatertight = true;
      const notes: string[] = [];

      if (input.repair) {
        const w = new GlbWriter(json, read.bin);
        let repairedCount = 0, totalFilled = 0, totalFlipped = 0;
        for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? []) {
          const label = json.meshes?.[m]?.name ?? `mesh ${m}`;
          const src = readPlainPrim(json, read.bin, prim);
          if (typeof src === "string") { notes.push(`${label}: ${src}`); continue; }
          try {
            const idx = src.index ?? Uint32Array.from({ length: src.positions.length / 3 }, (_, i) => i);
            const r = print.repairWatertight(clean, { ...src, index: idx }, { maxEdges: typeof input.maxEdges === "number" ? input.maxEdges : undefined });
            w.setPrim(prim, r);
            repairedCount++;
            totalFilled += r.filled;
            totalFlipped += r.flipped;
            const post = print.inspect(r, { unitScale: scale });
            totalTris += post.tris; totalVerts += post.verts;
            totalNonManifold += post.nonManifoldEdges; totalBoundary += post.boundaryEdges; totalHoles += post.holes;
            if (!post.manifold) allManifold = false;
            if (!post.watertight) allWatertight = false;
            if (!r.watertight) notes.push(`${label}: still not watertight after repair`);
          } catch (e) { notes.push(`${label}: ${e instanceof Error ? e.message : "could not be repaired"}`); }
        }
        if (!repairedCount) return { output: notes.length ? `Nothing to repair (${notes.slice(0, 3).join("; ")}).` : "Nothing to repair." };
        const saved = await saveGlbOutput(ctx, input, file, ".print.glb", w.finish(glb));
        if ("output" in saved) return saved;
        const parts: string[] = [];
        parts.push(allWatertight ? "Watertight after repair." : "Not watertight after repair.");
        if (totalFilled) parts.push(`Filled ${totalFilled} hole(s).`);
        if (totalFlipped) parts.push(`Flipped ${totalFlipped} triangle(s).`);
        parts.push(`${totalTris} triangles, ${totalVerts} vertices.`);
        if (notes.length) parts.push(`Notes: ${notes.slice(0, 3).join("; ")}.`);
        parts.push(`Saved as ${saved.rel}.`);
        return { output: parts.join(" ") };
      }

      // Read-only inspection: aggregate per-mesh results. For global bounds we approximate from per-mesh sizes.
      let bx = 0, by = 0, bz = 0;
      for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? []) {
        const label = json.meshes?.[m]?.name ?? `mesh ${m}`;
        const src = readPlainPrim(json, read.bin, prim);
        if (typeof src === "string") { notes.push(`${label}: ${src}`); continue; }
        try {
          const r = print.inspect(src, { unitScale: scale });
          totalTris += r.tris; totalVerts += r.verts;
          totalNonManifold += r.nonManifoldEdges; totalBoundary += r.boundaryEdges; totalHoles += r.holes;
          if (!r.manifold) allManifold = false;
          if (!r.watertight) allWatertight = false;
          bx = Math.max(bx, r.boundsMm.x); by = Math.max(by, r.boundsMm.y); bz = Math.max(bz, r.boundsMm.z);
        } catch (e) { notes.push(`${label}: ${e instanceof Error ? e.message : "could not be inspected"}`); }
      }
      const parts: string[] = [];
      parts.push(allManifold ? "Manifold." : `Non-manifold: ${totalNonManifold} edge(s).`);
      parts.push(allWatertight ? "Watertight." : `${totalHoles} hole(s), ${totalBoundary} boundary edge(s).`);
      parts.push(`Bounds: ${bx.toFixed(1)} × ${by.toFixed(1)} × ${bz.toFixed(1)} mm.`);
      parts.push(`${totalTris} triangles, ${totalVerts} vertices.`);
      if (notes.length) parts.push(`Notes: ${notes.slice(0, 3).join("; ")}.`);
      return { output: parts.join(" ") };
    },
  };
}