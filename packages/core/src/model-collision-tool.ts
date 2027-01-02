/**
 * The chat's `model_collision` tool: adds collision shapes to a GLB in the chat's folder with the same rules as the 3D
 * editor's Collision row (plugins/model-editor/ui/collision.js, loaded while that plugin is active). For every mesh node a
 * sibling node is added in the same place, holding a box, sphere, capsule or convex hull around the mesh, named the way the
 * chosen engine reads it on import (Unreal `UBX_` / `USP_` / `UCP_` / `UCX_`, Godot `-convcolonly`, Unity
 * `_Collider_00`). The shape's numbers are also written into the node's extras (`kesherCollision`). A new .glb is written
 * beside the original. Skinned and animated meshes are left as they are and said so.
 */
import type { AgentTool } from "@kesher/agent";
import { GlbWriter, loadGlbInput, pickMeshes, readPlainPrim, saveGlbOutput, type GlbApi } from "./model-glb-edit.js";
import type { Gltf } from "./model-subdivide-tool.js";

/** One collision shape (a hull also has its triangles). */
export interface Shape { type: string; center?: number[]; half?: number[] | number; radius?: number; axis?: number; positions?: Float32Array; index?: Uint32Array; [k: string]: unknown }

/** The part of the editor's collision module this tool uses (a plain browser module, so it has no types of its own). */
export interface CollisionApi {
  SHAPES: string[];
  ENGINES: string[];
  LIMITS: { corners: number; hull: number[]; defaultHull: number };
  collisionShape(positions: ArrayLike<number>, shape?: string, o?: { maxCorners?: number; maxHulls?: number; index?: ArrayLike<number> }): Shape;
  shapeMesh(shape: Shape): { positions: Float32Array; index: Uint32Array };
  collisionName(engine: string, kind: string, base: string, i?: number): string;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_COLLISION_NOTE = "model_collision adds collision shapes (box, sphere, capsule or convex hull, or the simplest that fits) to the meshes of a .glb in this chat's folder, named for Unreal (UBX_/UCX_), Godot, Unity or plain, and writes a new .glb; the user can do the same in the 3D editor's Collision row.";

type GNode = NonNullable<Gltf["nodes"]>[number] & { extras?: Record<string, unknown> };

/** What `collisionGlb` returns. */
export interface CollisionResult { bytes: Uint8Array; added: Array<{ node: string; shape: string }>; notes: string[] }

/** Rounds shape numbers so the extras stay short. */
const round = (v: number[] | undefined) => v?.map((x) => Math.round(x * 1e5) / 1e5);

/**
 * Adds collision nodes to a GLB.
 *
 * @param api - The editor's collision module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param o - `shape` (default auto), `engine` (default generic), `maxCorners` for hulls, `mesh`: a node or mesh name.
 * @returns The new file and what was added, or a reason it could not be done.
 */
export function collisionGlb(api: CollisionApi, glbApi: GlbApi, glb: Uint8Array, o: { shape?: string; engine?: string; maxCorners?: number; maxHulls?: number; mesh?: string }): CollisionResult | { error: string } {
  const shape = o.shape ?? "auto", engine = o.engine ?? "generic";
  if (!api.SHAPES.includes(shape)) return { error: `shape must be one of ${api.SHAPES.join(", ")}.` };
  if (!api.ENGINES.includes(engine)) return { error: `engine must be one of ${api.ENGINES.join(", ")}.` };
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf & { scenes?: Array<{ nodes?: number[] }>; scene?: number }, nodes = (json.nodes ?? []) as GNode[];
  const wanted = pickMeshes(json, o.mesh);
  if (!wanted.size) return { error: o.mesh ? `No mesh named "${o.mesh}" in that GLB.` : "That GLB has no mesh." };
  const animated = new Set<number>();
  for (const a of json.animations ?? []) for (const c of a.channels ?? []) if (c.target?.node !== undefined) animated.add(c.target.node);
  const parentOf = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(c, i)));
  const scene = json.scenes?.[json.scene ?? 0] ?? json.scenes?.[0];
  const w = new GlbWriter(json, read.bin), notes: string[] = [], added: CollisionResult["added"] = [];
  json.meshes = json.meshes ?? [];
  const count = new Map<string, number>(), original = nodes.length;
  for (let ni = 0; ni < original; ni++) {
    const node = nodes[ni]!;
    if (node.mesh === undefined || !wanted.has(node.mesh) || String(node.name ?? "").match(/^(UBX|USP|UCP|UCX)_|_collision_|_Collider_|-convcolonly$/)) continue;
    const label = node.name ?? json.meshes[node.mesh]?.name ?? `node ${ni}`;
    if (node.skin !== undefined || animated.has(ni)) { notes.push(`${label}: skinned or animated meshes get no collision`); continue; }
    // All the primitives' corners together (positions are read plainly, other attributes are not needed).
    const all: number[] = [], tris: number[] = [];
    let bad = "";
    for (const prim of json.meshes[node.mesh]!.primitives ?? []) {
      const src = readPlainPrim(json, read.bin, prim);
      if (typeof src === "string") { bad = src; break; }
      const base = all.length / 3;
      for (let i = 0; i < src.positions.length; i++) all.push(src.positions[i]!);
      // The triangles too (the decomposition into hulls needs them); a mesh with no index is read three corners at a time.
      if (src.index) for (let i = 0; i < src.index.length; i++) tris.push(base + src.index[i]!);
      else for (let i = 0; i + 2 < src.positions.length / 3; i++) tris.push(base + i);
      if (all.length / 3 > api.LIMITS.corners) { bad = "too many corners"; break; }
    }
    if (bad || !all.length) { notes.push(`${label}: ${bad || "no corners"}`); continue; }
    let made: Shape;
    try { made = api.collisionShape(Float32Array.from(all), shape, { ...(o.maxCorners ? { maxCorners: o.maxCorners } : {}), ...(o.maxHulls ? { maxHulls: o.maxHulls } : {}), ...(shape === "hulls" ? { index: Uint32Array.from(tris) } : {}) }); } catch (e) { notes.push(`${label}: ${e instanceof Error ? e.message : "no shape"}`); continue; }
    // A decomposition ("hulls") is written as one node per convex hull, each named and stored like a single hull.
    for (const sh of made.type === "hulls" && Array.isArray(made.hulls) ? (made.hulls as Shape[]) : [made]) {
    const m = api.shapeMesh(sh);
    const i = count.get(label) ?? 0;
    count.set(label, i + 1);
    const name = api.collisionName(engine, sh.type, label, i);
    const prim = { attributes: {} as Record<string, number> };
    w.setPrim(prim, { positions: m.positions, index: m.index });
    json.meshes.push({ name, primitives: [prim] });
    // The shape's numbers go along for engines that want a primitive collider (a box's half sizes, a capsule's half height).
    const ex: Record<string, unknown> = { shape: sh.type, engine };
    if (sh.center) ex.center = round(sh.center);
    if (Array.isArray(sh.half)) ex.half = round(sh.half);
    else if (typeof sh.half === "number") ex.halfHeight = Math.round(sh.half * 1e5) / 1e5;
    if (typeof sh.radius === "number") ex.radius = Math.round(sh.radius * 1e5) / 1e5;
    if (sh.axis !== undefined) ex.axis = sh.axis;
    if (Array.isArray(sh.axes)) ex.axes = (sh.axes as number[][]).map((a) => round(a)); // an oriented box: its three unit axes
    const clone: GNode = { name, mesh: json.meshes.length - 1, extras: { kesherCollision: ex } };
    for (const k of ["translation", "rotation", "scale", "matrix"] as const) if (node[k]) clone[k] = [...node[k]!];
    nodes.push(clone);
    const parent = parentOf.get(ni);
    if (parent !== undefined) (nodes[parent]!.children ??= []).push(nodes.length - 1);
    else if (scene) (scene.nodes ??= []).push(nodes.length - 1);
    added.push({ node: name, shape: sh.type });
    }
  }
  if (!added.length) return { error: notes.length ? `Nothing to add (${notes.slice(0, 4).join("; ")}).` : "Nothing to add." };
  return { bytes: w.finish(glbApi), added, notes };
}

/** What the tool needs. */
export interface ModelCollisionDeps {
  /** Loads the plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ col: CollisionApi; glb: GlbApi }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_collision`.
 */
export function modelCollisionTool(d: ModelCollisionDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_collision",
      description: "Add collision shapes to a 3D model for a game. For every mesh a node in the same place holds a `shape`: box, sphere, capsule, obb (oriented box: a rotated box, its axes in the extras), hull (convex, at most `maxCorners` corners, default 32) hulls (a concave mesh split into up to `maxHulls` convex hulls, default 8, one node each) or auto (the simplest one that fits snugly, else the hull). `engine` names the nodes the way that engine imports them: unreal (UBX_Name_00, USP_, UCP_, UCX_), godot (Name_col00-convcolonly), unity (Name_Collider_00) or generic. Skinned and animated meshes get none. Works on a .glb in this chat's folder and writes a new .glb beside it (or as `out`); the original is never changed. `mesh` names one mesh or node (all when empty).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          shape: { type: "string", enum: ["auto", "box", "sphere", "capsule", "hull", "obb", "hulls"] },
          engine: { type: "string", enum: ["generic", "unreal", "unity", "godot"] },
          maxCorners: { type: "number", description: "For a hull: the most corners (8 to 255, default 32)." },
          maxHulls: { type: "number", description: "For hulls (a concave mesh split into several convex hulls, one node each): the most hulls (1 to 64, default 8)." },
          mesh: { type: "string", description: "The mesh or node name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .collision.glb)." },
        },
        required: ["glb"],
      },
    },
    preview: async (input) => `Add collision shapes (${String(input.shape ?? "auto")}) to ${String(input.glb ?? "a .glb")} in a new file.`,
    async run(input, ctx) {
      const file = await loadGlbInput(ctx, input, "model_collision");
      if ("output" in file) return file;
      const { col, glb } = await d.load();
      const r = collisionGlb(col, glb, file.bytes, {
        ...(typeof input.shape === "string" ? { shape: input.shape } : {}), ...(typeof input.engine === "string" ? { engine: input.engine } : {}),
        ...(Number.isFinite(Number(input.maxCorners)) && input.maxCorners !== undefined ? { maxCorners: Number(input.maxCorners) } : {}), ...(Number.isFinite(Number(input.maxHulls)) && input.maxHulls !== undefined ? { maxHulls: Number(input.maxHulls) } : {}), ...(typeof input.mesh === "string" && input.mesh ? { mesh: input.mesh } : {}),
      });
      if ("error" in r) return { output: r.error };
      const saved = await saveGlbOutput(ctx, input, file, ".collision.glb", r.bytes);
      if ("output" in saved) return saved;
      return { output: `Added ${r.added.length} collision shape${r.added.length === 1 ? "" : "s"}: ${r.added.slice(0, 8).map((a) => `${a.node} (${a.shape})`).join(", ")}. Saved as ${saved.rel}.${r.notes.length ? ` Left alone: ${r.notes.slice(0, 6).join("; ")}.` : ""}` };
    },
  };
}
