/**
 * The chat's `model_lod` tool: makes lighter copies of the meshes of a GLB in the chat's folder with the same reduction as
 * the 3D editor's Reduce row (plugins/model-editor/ui/lod.js, loaded while that plugin is active). With `ratios` (default
 * 50 %, 25 %, 10 %) every mesh node gets sibling nodes named `Name_LOD1`, `Name_LOD2`, ... in the same place (the original
 * becomes `Name_LOD0`), the names Unity and Unreal read as a level-of-detail group when they import the file. With one
 * `ratio` the meshes are reduced in place instead. A new .glb is written beside the original. Skinned, morphing and
 * animated meshes are left as they are and said so.
 */
import type { AgentTool } from "@kesher/agent";
import { GlbWriter, loadGlbInput, pickMeshes, readPlainPrim, saveGlbOutput, type GlbApi, type PlainMesh } from "./model-glb-edit.js";
import type { Gltf } from "./model-subdivide-tool.js";

/** The part of the editor's LOD module this tool uses (a plain browser module, so it has no types of its own). */
export interface LodApi {
  LOD_RATIOS: number[];
  LIMITS: { tris: number; minTris: number };
  decimate(mesh: PlainMesh, ratio: number, o?: { maxError?: number }): PlainMesh & { index: Uint32Array; trisBefore: number; trisAfter: number; reached?: number; stopped?: "target" | "error" | "exhausted" };
  lodName(base: string, level: number): string;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_LOD_NOTE = "model_lod makes lighter copies (LODs) of the meshes of a .glb in this chat's folder for a game: by default 50 %, 25 % and 10 % of the triangles as Name_LOD1..3 beside Name_LOD0 (Unity and Unreal read these names), or one `ratio` in place; it writes a new .glb; the user can reduce a part in the 3D editor's Reduce row.";

/** A glTF node as far as this tool reads it. */
type GNode = NonNullable<Gltf["nodes"]>[number] & { extras?: Record<string, unknown> };

/** What `lodGlb` returns. */
export interface LodResult { bytes: Uint8Array; meshes: number; levels: Array<{ ratio: number; triangles: number; stoppedEarly?: { reached: number } }>; trisBefore: number; notes: string[] }

/**
 * Makes the LODs of a GLB.
 *
 * @param api - The editor's LOD module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param o - `ratios` (a set of LOD nodes) or `ratio` (reduce in place); `mesh`: a node or mesh name (all when empty).
 * @returns The new file and counts, or a reason it could not be done.
 */
export function lodGlb(api: LodApi, glbApi: GlbApi, glb: Uint8Array, o: { ratios?: number[]; ratio?: number; mesh?: string; maxError?: number }): LodResult | { error: string } {
  if (o.maxError !== undefined && !(Number.isFinite(o.maxError) && o.maxError > 0)) return { error: "maxError must be a number above 0 (in model units)." };
  const inPlace = o.ratio !== undefined;
  const ratios = inPlace ? [o.ratio!] : [...(o.ratios?.length ? o.ratios : api.LOD_RATIOS)].sort((a, b) => b - a);
  if (!ratios.every((r) => Number.isFinite(r) && r > 0 && r < 1)) return { error: "A ratio must be above 0 and below 1 (for example 0.5 for half of the triangles)." };
  if (ratios.length > 5) return { error: "At most 5 levels." };
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf & { scenes?: Array<{ nodes?: number[] }> }, nodes = (json.nodes ?? []) as GNode[];
  const meshes = pickMeshes(json, o.mesh);
  if (!meshes.size) return { error: o.mesh ? `No mesh named "${o.mesh}" in that GLB.` : "That GLB has no mesh." };
  const animated = new Set<number>();
  for (const a of json.animations ?? []) for (const c of a.channels ?? []) if (c.target?.node !== undefined) animated.add(c.target.node);
  const w = new GlbWriter(json, read.bin), notes: string[] = [];
  // Per mesh: the reduced copies of its primitives (null = left alone).
  const made = new Map<number, Array<Array<PlainMesh & { index: Uint32Array }>>>();
  let trisBefore = 0;
  const totals: LodResult["levels"] = ratios.map((ratio) => ({ ratio, triangles: 0 }));
  for (const m of meshes) {
    const label = json.meshes?.[m]?.name ?? `mesh ${m}`;
    const users = nodes.map((n, i) => ({ n, i })).filter((x) => x.n.mesh === m);
    if (users.some((u) => u.n.skin !== undefined || animated.has(u.i))) { notes.push(`${label}: skinned or animated meshes are not changed`); continue; }
    const levels: Array<Array<PlainMesh & { index: Uint32Array }>> = ratios.map(() => []);
    let fine = true;
    for (const prim of json.meshes?.[m]?.primitives ?? []) {
      const src = readPlainPrim(json, read.bin, prim);
      if (typeof src === "string") { notes.push(`${label}: ${src}`); fine = false; break; }
      if ((src.index?.length ?? src.positions.length / 3) / 3 > api.LIMITS.tris) { notes.push(`${label}: too many triangles (the most is ${api.LIMITS.tris})`); fine = false; break; }
      try {
        const before = (src.index?.length ?? src.positions.length / 3) / 3;
        trisBefore += before;
        ratios.forEach((r, i) => {
          const d = o.maxError === undefined ? api.decimate(src, r) : api.decimate(src, r, { maxError: o.maxError });
          levels[i]!.push(d); totals[i]!.triangles += d.trisAfter;
          if (d.stopped === "error") totals[i]!.stoppedEarly = { reached: 0 };
        });
      } catch (e) { notes.push(`${label}: ${e instanceof Error ? e.message : "could not be reduced"}`); fine = false; break; }
    }
    if (fine && levels[0]!.length) made.set(m, levels);
  }
  for (const t of totals) if (t.stoppedEarly) t.stoppedEarly.reached = trisBefore ? t.triangles / trisBefore : 1;
  if (!made.size) return { error: notes.length ? `Nothing to change (${notes.slice(0, 4).join("; ")}).` : "Nothing to change." };
  if (inPlace) {
    for (const [m, levels] of made) json.meshes![m]!.primitives!.forEach((prim, i) => w.setPrim(prim, levels[0]![i]!));
  } else {
    const parentOf = new Map<number, number>();
    nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(c, i)));
    const scene = json.scenes?.[(json as { scene?: number }).scene ?? 0] ?? json.scenes?.[0];
    json.meshes = json.meshes ?? [];
    const original = nodes.length;
    for (let ni = 0; ni < original; ni++) {
      const node = nodes[ni]!;
      const levels = node.mesh === undefined ? undefined : made.get(node.mesh);
      if (!levels) continue;
      const base = node.name ?? json.meshes[node.mesh!]?.name ?? `Mesh${ni}`;
      node.name = api.lodName(base, 0);
      levels.forEach((prims, li) => {
        const src = json.meshes![node.mesh!]!;
        const copy = { ...src, name: api.lodName(src.name ?? base, li + 1), primitives: src.primitives!.map((p) => ({ ...p })) };
        copy.primitives.forEach((p, pi) => w.setPrim(p, prims[pi]!));
        json.meshes!.push(copy);
        const clone: GNode = { name: api.lodName(base, li + 1), mesh: json.meshes!.length - 1, extras: { kesherLod: { level: li + 1, ratio: ratios[li] } } };
        for (const k of ["translation", "rotation", "scale", "matrix"] as const) if (node[k]) clone[k] = [...node[k]!];
        nodes.push(clone);
        const parent = parentOf.get(ni);
        if (parent !== undefined) (nodes[parent]!.children ??= []).push(nodes.length - 1);
        else if (scene) (scene.nodes ??= []).push(nodes.length - 1);
      });
    }
  }
  return { bytes: w.finish(glbApi), meshes: made.size, levels: totals, trisBefore, notes };
}

/** What the tool needs. */
export interface ModelLodDeps {
  /** Loads the plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ lod: LodApi; glb: GlbApi }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_lod`.
 */
export function modelLodTool(d: ModelLodDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_lod",
      description: "Make lighter versions (levels of detail) of a 3D model for a game. Default: for every mesh, copies with 50 %, 25 % and 10 % of the triangles named Name_LOD1, Name_LOD2, Name_LOD3 (the original becomes Name_LOD0), in the same place, which Unity and Unreal read as LOD groups. `ratios` sets the levels (each above 0 and below 1, at most 5); `ratio` (one number) instead reduces the meshes in place. Borders and texture seams are held, uv and normals are kept. Works on a .glb in this chat's folder (at most 300000 triangles per mesh) and writes a new .glb beside it (or as `out`); the original is never changed. `mesh` names one mesh or node (all when empty).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          ratios: { type: "array", items: { type: "number" }, description: "Shares of the triangles for LOD1, LOD2, ... (default 0.5, 0.25, 0.1)." },
          ratio: { type: "number", description: "One share: reduce the meshes in place instead of making LOD copies." },
          maxError: { type: "number", description: "Optional: the most the surface may move, in model units (for example 0.01 for 1 cm in a model in meters). A level stops above its share when the next step would go over it, and the answer says so." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .lod.glb)." },
        },
        required: ["glb"],
      },
    },
    preview: async (input) => `Make LODs of the meshes of ${String(input.glb ?? "a .glb")} into a new file.`,
    async run(input, ctx) {
      const file = await loadGlbInput(ctx, input, "model_lod");
      if ("output" in file) return file;
      const { lod, glb } = await d.load();
      const ratios = Array.isArray(input.ratios) ? input.ratios.map(Number) : undefined;
      const one = input.ratio === undefined || input.ratio === null ? undefined : Number(input.ratio);
      const r = lodGlb(lod, glb, file.bytes, { ...(ratios ? { ratios } : {}), ...(one !== undefined ? { ratio: one } : {}), ...(typeof input.mesh === "string" && input.mesh ? { mesh: input.mesh } : {}), ...(input.maxError === undefined || input.maxError === null ? {} : { maxError: Number(input.maxError) }) });
      if ("error" in r) return { output: r.error };
      const saved = await saveGlbOutput(ctx, input, file, ".lod.glb", r.bytes);
      if ("output" in saved) return saved;
      const lv = r.levels.map((l, i) => `${one !== undefined ? "reduced" : `LOD${i + 1}`} ${Math.round(l.ratio * 100)}%: ${l.triangles} triangles${l.stoppedEarly ? ` (stopped early at ${Math.round(l.stoppedEarly.reached * 100)}% because of maxError)` : ""}`).join(", ");
      return { output: `${r.meshes} mesh${r.meshes === 1 ? "" : "es"} (${r.trisBefore} triangles): ${lv}. Saved as ${saved.rel}.${r.notes.length ? ` Left alone: ${r.notes.slice(0, 6).join("; ")}.` : ""}` };
    },
  };
}
