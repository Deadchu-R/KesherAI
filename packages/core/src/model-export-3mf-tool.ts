/**
 * The chat's `model_export_3mf` tool: exports one or more meshes of a GLB to a multi-colour, unit-locked .3mf file
 * suitable for 3D printing. Each mesh keeps its own colour (from its material's base colour) and the file's unit is
 * locked to millimetres via `unitScale`. Uses the same pure-logic module as the 3D editor's 3MF exporter
 * (plugins/model-editor/ui/export-3mf.js). Quadric LOD decimation is already available through `model_lod`; this
 * tool focuses on the print-ready export step.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { loadGlbInput, pickMeshes, readPlainPrim, type GlbApi } from "./model-glb-edit.js";
import type { Gltf } from "./model-subdivide-tool.js";

/** The part of the editor's 3MF exporter this tool uses. */
export interface Export3mfApi {
  export3mf(meshes: Array<{ name: string; positions: Float32Array; index?: Uint32Array | null; color?: [number, number, number] }>, o?: { unitScale?: number }): Uint8Array;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_EXPORT_3MF_NOTE = "model_export_3mf exports a .glb to a multi-color, unit-locked .3mf file for 3D printing. unitScale converts model units to mm (default 1). Each mesh keeps its material's base colour.";

/** What the tool needs. */
export interface ModelExport3mfDeps {
  load: () => Promise<{ exp: Export3mfApi; glb: GlbApi }>;
}

/**
 * Reads a mesh's base colour from its material (best-effort: first pbrMetallicRoughness.baseColorFactor).
 */
function baseColorOf(json: Record<string, unknown>, prim: { material?: number }): [number, number, number] | undefined {
  if (prim.material === undefined) return undefined;
  const mats = json.materials as Array<{ pbrMetallicRoughness?: { baseColorFactor?: number[] } }> | undefined;
  const mat = mats?.[prim.material];
  const f = mat?.pbrMetallicRoughness?.baseColorFactor;
  if (Array.isArray(f) && f.length >= 3) return [f[0]!, f[1]!, f[2]!];
  return undefined;
}

/**
 * The tool.
 */
export function modelExport3mfTool(d: ModelExport3mfDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_export_3mf",
      description: "Export a .glb to a multi-color, unit-locked .3mf file for 3D printing. Each mesh keeps its material's base colour. unitScale converts model units to mm (default 1 = already mm). mesh names one mesh or node (all when empty). Writes a .3mf beside the original (or as out).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          unitScale: { type: "number", description: "Multiplier from model units to mm (default 1)." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the .3mf file (default: the name with .3mf)." },
        },
        required: ["glb"],
      },
    },
    preview: async (input) => `Export ${String(input.glb ?? "a .glb")} to .3mf for 3D printing.`,
    async run(input, ctx) {
      const file = await loadGlbInput(ctx, input, "model_export_3mf");
      if ("output" in file) return file;
      const { exp, glb } = await d.load();
      const read = glb.readGlb(file.bytes);
      if (!read) return { output: "That is not a GLB file." };
      const json = read.json as unknown as Gltf;
      const meshes = pickMeshes(json, typeof input.mesh === "string" && input.mesh ? input.mesh : undefined);
      if (!meshes.size) return { output: input.mesh ? `No mesh named "${input.mesh}" in that GLB.` : "That GLB has no mesh." };

      const parts: Array<{ name: string; positions: Float32Array; index?: Uint32Array | null; color?: [number, number, number] }> = [];
      const notes: string[] = [];
      const jsonRaw = read.json as Record<string, unknown>;
      for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? []) {
        const label = json.meshes?.[m]?.name ?? `mesh ${m}`;
        const src = readPlainPrim(json, read.bin, prim);
        if (typeof src === "string") { notes.push(`${label}: ${src}`); continue; }
        parts.push({ name: label, positions: src.positions, index: src.index ?? null, color: baseColorOf(jsonRaw, prim) });
      }
      if (!parts.length) return { output: notes.length ? `Nothing to export (${notes.slice(0, 3).join("; ")}).` : "Nothing to export." };

      try {
        const bytes = exp.export3mf(parts, { unitScale: typeof input.unitScale === "number" ? input.unitScale : undefined });
        const baseName = file.rel.replace(/\.glb$/i, "");
         const outName = typeof input.out === "string" && input.out.trim() ? input.out.trim() : `${baseName}.3mf`;
         const outPath = join(ctx.workspace ?? ".", outName);
        await writeFile(outPath, bytes);
        const msg = [`Exported ${parts.length} mesh(es) to ${outName}.`, `Unit: millimetre (scale ${input.unitScale ?? 1}).`];
        if (notes.length) msg.push(`Notes: ${notes.slice(0, 3).join("; ")}.`);
        return { output: msg.join(" "), files: [outName] };
      } catch (e) {
        return { output: e instanceof Error ? e.message : "Could not export to 3MF." };
      }
    },
  };
}