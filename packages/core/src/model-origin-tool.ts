/**
 * The chat's `model_origin` tool: moves the origin (pivot) of the meshes of a GLB in the chat's folder, with the same
 * rules as the 3D editor's "Origin to…" menu (plugins/model-editor/ui/origin.js, loaded while that plugin is active):
 * the shape stays where it is in the scene, the node's translation moves by the same amount, children keep their world
 * place. A new .glb is written beside the original (never over it). Meshes that are skinned, morphing, animated, share a
 * mesh with another node or sit in a node with a matrix are left as they are and said so.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import type { SkinApi } from "./model-bones-tool.js";
import { readAcc, type Acc, type Gltf } from "./model-subdivide-tool.js";

/** The part of the editor's origin module this tool uses (a plain browser module, so it has no types of its own). */
export interface OriginApi {
  MODES: string[];
  PICK_MODES: string[];
  originPoint(positions: ArrayLike<number>, mode: string, o?: { world?: number[]; index?: ArrayLike<number> | null; vertex?: number; face?: number; point?: number[]; cursor?: number[] }): number[] | null;
  nearestVertex(positions: ArrayLike<number>, point: number[], o?: { tri?: number; index?: ArrayLike<number> | null }): number;
  nearestFace(positions: ArrayLike<number>, index: ArrayLike<number> | null, point: number[]): number;
  recentre(positions: ArrayLike<number>, point: number[]): Float32Array;
  isAtOrigin(positions: ArrayLike<number>, point: number[]): boolean;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_ORIGIN_NOTE = "model_origin moves the origin (pivot) of the meshes of a .glb in this chat's folder to the center, bottom, top, the average of the corners, world zero, the corner or triangle nearest to a point (`near`) an exact `point` or the 3D cursor (`cursor`), without moving the shape, and writes a new .glb; the user can do the same in the 3D editor's Origin menu.";

const MAX_GLB_BYTES = 64 * 1024 * 1024;

/** A vector turned by a unit quaternion (x, y, z, w). */
function rotate(q: number[], v: number[]): number[] {
  const [x, y, z, w] = q as [number, number, number, number], [vx, vy, vz] = v as [number, number, number];
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/** What `originGlb` returns. */
export interface OriginResult { bytes: Uint8Array; moved: number; skipped: string[] }

/**
 * Moves the origin of the meshes of a GLB.
 *
 * @param api - The editor's origin module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param mode - One of the module's MODES.
 * @param mesh - A node or mesh name (every mesh when empty).
 * @param where - For modes vertex and face: `near`, a point [x,y,z] in the mesh's own units (the nearest corner or the triangle
 *   whose middle is nearest becomes the origin); for mode point: `point`, the exact place in the mesh's own units.
 *   For mode cursor: `cursor`, the editor's 3D cursor in the scene (the node's parent space; the file's `cursor3d` extra), which is
 *   turned into the mesh's own units here.
 * @returns The new file and counts, or a reason nothing could be done.
 */
export function originGlb(api: OriginApi, glbApi: Pick<SkinApi, "readGlb" | "writeGlb">, glb: Uint8Array, mode: string, mesh?: string, where: { near?: number[]; point?: number[]; cursor?: number[] } = {}): OriginResult | { error: string } {
  const picks = api.PICK_MODES ?? [];
  if (!api.MODES.includes(mode) && !picks.includes(mode)) return { error: `mode must be one of ${[...api.MODES, ...picks].join(", ")}.` };
  const isPoint = (v?: number[]) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if ((mode === "vertex" || mode === "face") && !isPoint(where.near)) return { error: `mode ${mode} needs near: [x, y, z], a point in the mesh's own units; the nearest ${mode === "vertex" ? "corner" : "triangle"} becomes the origin.` };
  if (mode === "point" && !isPoint(where.point)) return { error: "mode point needs point: [x, y, z] in the mesh's own units." };
  const read = glbApi.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const json = read.json as unknown as Gltf, bin = read.bin, nodes = json.nodes ?? [];
  if (mode === "cursor" && !isPoint(where.cursor)) {
    // Not given: the cursor the editor saved in the file (the model node's extras, key cursor3d).
    const saved = [...nodes, ...((json as { scenes?: unknown[] }).scenes ?? [])].map((n) => (n as { extras?: { cursor3d?: number[] } }).extras?.cursor3d).find(isPoint);
    if (!saved) return { error: "mode cursor needs cursor: [x, y, z], the 3D cursor's place in the scene (or a file the editor saved with a 3D cursor)." };
    where = { ...where, cursor: saved };
  }
  const users = new Map<number, number>();
  nodes.forEach((n) => { if (n.mesh !== undefined) users.set(n.mesh, (users.get(n.mesh) ?? 0) + 1); });
  const animated = new Set<number>();
  for (const a of json.animations ?? []) for (const c of a.channels ?? []) if (c.target?.node !== undefined) animated.add(c.target.node);
  json.accessors ??= []; json.bufferViews ??= []; json.buffers ??= [{ byteLength: 0 }];
  const chunks: Uint8Array[] = [];
  let size = (bin.length + 3) & ~3;
  const push = (data: Float32Array, count: number, min: number[], max: number[]): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    json.bufferViews!.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, target: 34962 });
    json.accessors!.push({ bufferView: json.bufferViews!.length - 1, componentType: 5126, count, type: "VEC3", min, max } as Acc & { min: number[]; max: number[] });
    chunks.push(bytes);
    size = (size + bytes.length + 3) & ~3;
    return json.accessors!.length - 1;
  };
  const skipped: string[] = [];
  let moved = 0, matched = 0;
  nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return;
    const label = node.name ?? json.meshes?.[node.mesh]?.name ?? `node ${ni}`;
    if (mesh && node.name !== mesh && json.meshes?.[node.mesh]?.name !== mesh) return;
    matched++;
    const prims = json.meshes?.[node.mesh]?.primitives ?? [];
    if (node.skin !== undefined || prims.some((p) => p.attributes?.JOINTS_0 !== undefined || p.targets?.length)) return void skipped.push(`${label}: skinned or morphing`);
    if (animated.has(ni)) return void skipped.push(`${label}: animated`);
    if (node.matrix) return void skipped.push(`${label}: placed by a matrix`);
    if ((users.get(node.mesh) ?? 0) > 1) return void skipped.push(`${label}: its mesh is shared by other nodes`);
    if (!prims.length || prims.some((p) => (p.mode ?? 4) !== 4)) return void skipped.push(`${label}: not a triangle mesh`);
    const reads = prims.map((p) => readAcc(json, bin, p.attributes?.POSITION, "float"));
    const bad = reads.find((r) => typeof r === "string");
    if (bad !== undefined || reads.some((r) => (r.length % 3) !== 0)) return void skipped.push(`${label}: ${typeof bad === "string" ? bad : "unusual positions"}`);
    const all = reads as Float32Array[];
    const t = node.translation ?? [0, 0, 0], q = node.rotation ?? [0, 0, 0, 1], s = node.scale ?? [1, 1, 1];
    if (s.some((v) => !v)) return void skipped.push(`${label}: a zero scale`);
    // The parent's origin as the mesh sees it: inverse of (translate, rotate, scale) applied to zero.
    const unrot = rotate([-q[0]!, -q[1]!, -q[2]!, q[3]!], [-t[0]!, -t[1]!, -t[2]!]);
    const world = [unrot[0]! / s[0]!, unrot[1]! / s[1]!, unrot[2]! / s[2]!];
    const joined = new Float32Array(all.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of all) { joined.set(a, at); at += a.length; }
    let pick: { vertex?: number; face?: number; point?: number[]; cursor?: number[] } = {}, joinedIndex: Uint32Array | null = null;
    if (mode === "cursor") {
      // The cursor is in the node's parent space: undo the node's translation, rotation and scale to get the mesh's own units.
      const c = where.cursor!, back = rotate([-q[0]!, -q[1]!, -q[2]!, q[3]!], [c[0]! - t[0]!, c[1]! - t[1]!, c[2]! - t[2]!]);
      pick = { cursor: [back[0]! / s[0]!, back[1]! / s[1]!, back[2]! / s[2]!] };
    } else if (mode === "vertex") pick = { vertex: api.nearestVertex(joined, where.near!) };
    else if (mode === "point") pick = { point: where.point! };
    else if (mode === "face") {
      // The triangles of every primitive in one list, numbered over the joined corners.
      const parts: number[] = [];
      let base = 0;
      for (let i = 0; i < prims.length; i++) {
        const ix = prims[i]!.indices === undefined ? null : readAcc(json, bin, prims[i]!.indices, "index");
        if (typeof ix === "string") return void skipped.push(`${label}: ${ix}`);
        const n = all[i]!.length / 3;
        if (ix) for (const v of ix as Uint32Array) parts.push(v + base); else for (let v = 0; v < n; v++) parts.push(v + base);
        base += n;
      }
      joinedIndex = Uint32Array.from(parts);
      pick = { face: api.nearestFace(joined, joinedIndex, where.near!) };
    }
    const point = api.originPoint(joined, mode, { world, index: joinedIndex, ...pick });
    if (!point) return void skipped.push(`${label}: the origin could not be worked out`);
    if (api.isAtOrigin(joined, point)) return void skipped.push(`${label}: the origin is already there`);
    prims.forEach((p, i) => {
      const next = api.recentre(all[i]!, point), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < next.length; k++) { lo[k % 3] = Math.min(lo[k % 3]!, next[k]!); hi[k % 3] = Math.max(hi[k % 3]!, next[k]!); }
      p.attributes!.POSITION = push(next, next.length / 3, lo, hi);
    });
    const turned = rotate(q, [point[0]! * s[0]!, point[1]! * s[1]!, point[2]! * s[2]!]);
    node.translation = [t[0]! + turned[0]!, t[1]! + turned[1]!, t[2]! + turned[2]!];
    for (const c of node.children ?? []) {
      const child = nodes[c];
      if (!child) continue;
      if (child.matrix) { child.matrix = [...child.matrix]; for (let k = 0; k < 3; k++) child.matrix[12 + k] = child.matrix[12 + k]! - point[k]!; } else {
        const ct = child.translation ?? [0, 0, 0];
        child.translation = [ct[0]! - point[0]!, ct[1]! - point[1]!, ct[2]! - point[2]!];
      }
    }
    moved++;
  });
  if (!matched) return { error: mesh ? `No mesh named "${mesh}" in that GLB.` : "That GLB has no mesh." };
  if (!moved) return { error: `Nothing to change (${skipped.slice(0, 4).join("; ")}).` };
  const grown = new Uint8Array(size);
  grown.set(bin);
  let pos = (bin.length + 3) & ~3;
  for (const c of chunks) { grown.set(c, pos); pos = (pos + c.length + 3) & ~3; }
  json.buffers[0]!.byteLength = grown.length;
  return { bytes: new Uint8Array(glbApi.writeGlb(json, grown)), moved, skipped };
}

/** What the tool needs. */
export interface ModelOriginDeps {
  /** Loads the plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ origin: OriginApi; glb: Pick<SkinApi, "readGlb" | "writeGlb"> }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_origin`.
 */
export function modelOriginTool(d: ModelOriginDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_origin",
      description: "Move the origin (pivot) of the meshes of a 3D model without moving the shape: `mode` center (middle of the box), bottom (middle of the lowest face: the part then stands on y = 0 when placed there), top, mass (average of the corners) or world (the scene's zero); vertex or face put it at the corner or triangle middle nearest to `near`, point at an exact `point` (both in the mesh's own units, as the editor's tapped-vertex and tapped-face origin). Works on a .glb in this chat's folder and writes a new .glb beside it (or as `out`); the original is never changed. `mesh` names one node or mesh (all when empty). Skinned, animated, shared-mesh and matrix-placed meshes are left alone and listed.",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          mode: { type: "string", enum: ["center", "bottom", "top", "mass", "world", "vertex", "face", "point", "cursor"], description: "vertex / face: the corner / triangle nearest to `near` becomes the origin; point: exactly `point`; cursor: the editor's 3D cursor (`cursor`, or the one saved in the file)." },
          cursor: { type: "array", items: { type: "number" }, description: "[x, y, z] the 3D cursor in the scene (the node's parent space), for mode cursor; default: the cursor saved in the .glb by the editor." },
          near: { type: "array", items: { type: "number" }, description: "[x, y, z] in the mesh's own units (before the node's transform), for mode vertex or face." },
          point: { type: "array", items: { type: "number" }, description: "[x, y, z] in the mesh's own units, for mode point." },
          mesh: { type: "string", description: "The node or mesh name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .origin.glb)." },
        },
        required: ["glb", "mode"],
      },
    },
    preview: async (input) => `Move the origin (${String(input.mode ?? "?")}) of the meshes of ${String(input.glb ?? "a .glb")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.glb !== "string" || !/\.glb$/i.test(input.glb)) return { output: "model_origin needs a .glb file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.glb).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.glb} in this chat's folder.` };
      if (info.size > MAX_GLB_BYTES) return { output: "That GLB is too big to read here." };
      const { origin, glb } = await d.load();
      const r = originGlb(origin, glb, await readFile(path), String(input.mode ?? ""), typeof input.mesh === "string" && input.mesh ? input.mesh : undefined, { ...(Array.isArray(input.near) ? { near: input.near.map(Number) } : {}), ...(Array.isArray(input.point) ? { point: input.point.map(Number) } : {}), ...(Array.isArray(input.cursor) ? { cursor: input.cursor.map(Number) } : {}) });
      if ("error" in r) return { output: r.error };
      const rel = typeof input.out === "string" && /\.glb$/i.test(input.out) ? input.out : `${join(dirname(input.glb), basename(input.glb, extname(input.glb)))}.origin.glb`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .glb inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, r.bytes);
      return { output: `Moved the origin (${String(input.mode)}) of ${r.moved} mesh${r.moved === 1 ? "" : "es"}; the shapes stayed in place. Saved as ${rel}.${r.skipped.length ? ` Left alone: ${r.skipped.slice(0, 6).join("; ")}.` : ""}` };
    },
  };
}
