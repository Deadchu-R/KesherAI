/**
 * The chat's `model_bones` tool: builds a skeleton (bones, child bones) and skins a mesh of a GLB to it, with the same
 * pure logic as the 3D editor's bones (plugins/model-editor/ui/skin.js, loaded while that plugin is active). Before this
 * the bones lived only in the editor's page. The rig is a JSON file in the chat's outputs folder, so a later call with
 * the same name continues the same rig; a GLB is only read; the skinned copy is written beside it (`skinGlb`, using the editor's
 * `addSkinToGlb`), and both stay in the chat's own folder.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { writeFileSafe } from "./replace-file.js";

/** One bone as the editor keeps it. */
export interface Bone { id: string; head: number[]; tail: number[]; radius: number; falloff: number; parent?: string; anim?: unknown[] }

/** The part of the plugin's module this tool uses (a plain browser module, so it has no types of its own). */
export interface SkinApi {
  MAX_BONES: number;
  cleanBones(data: unknown): Bone[];
  setBoneParent(bones: Bone[], i: number, parentId: string | null): Bone[] | null;
  removeBoneKeepChildren(bones: Bone[], i: number): Bone[];
  mirrorBones(bones: Bone[], axis?: 0 | 1 | 2, center?: number): { bones: Bone[]; added: number };
  skinWeights(bones: Bone[], positions: ArrayLike<number>): { joints: Uint16Array; weights: Float32Array; vertices: number; fallback: number };
  skinSummary(skin: { joints: ArrayLike<number>; weights: ArrayLike<number>; vertices: number; fallback: number }, boneCount: number): { vertices: number; bonesUsed: number; bones: number; fallback: number };
  readGlb(glb: ArrayBuffer | Uint8Array): { json: GltfJson; bin: Uint8Array } | null;
  writeGlb(json: unknown, bin: Uint8Array): Uint8Array;
  addSkinToGlb(glb: ArrayBuffer | Uint8Array, bones: Bone[], clip?: { duration?: number; fps?: number }): ArrayBuffer | Uint8Array;
}

/** The few glTF fields read here. */
interface GltfJson {
  nodes?: Array<{ name?: string; mesh?: number; children?: number[]; extras?: Record<string, unknown>; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }>;
  meshes?: Array<{ name?: string; primitives?: Array<{ attributes?: Record<string, number> }> }>;
  accessors?: Array<{ bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }>;
  bufferViews?: Array<{ buffer?: number; byteOffset?: number; byteLength?: number; byteStride?: number; target?: number }>;
  buffers?: Array<{ byteLength: number }>;
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
}

/** The one line the model gets when the tool is offered. */
export const MODEL_BONES_NOTE = "model_bones builds a skeleton for a 3D model from bone operations (add a bone with a head, tail and radius; add a child bone that continues from its parent's tail; set, re-parent, remove) and can skin a mesh of a GLB in this chat's folder to it (up to 4 bone weights per vertex). Call it again with the same name to change that rig; the user sees and edits the same bones in the 3D editor.";

/** At most this many operations in one call, and this many vertices read from a GLB (a larger mesh is refused, not cut). */
const MAX_OPS = 200;
const MAX_VERTICES = 400_000;
const MAX_GLB_BYTES = 64 * 1024 * 1024;

/**
 * A name made safe for a file: letters, digits, `-` and `_` only.
 *
 * @param s - What the model gave.
 * @returns The name (never empty).
 */
export function rigName(s: unknown): string {
  const n = String(s ?? "").replace(/[^\w-]+/g, "").slice(0, 60) || "Rig";
  // Windows device names (CON, NUL, COM1…) stay devices even with an extension.
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? `${n}_` : n;
}

/**
 * Loads the plugin's skin module.
 *
 * @param file - The module's absolute path (`PluginHost.fileOf("model-editor", "ui/skin.js")`).
 */
export async function loadSkin(file: string): Promise<SkinApi> {
  const { pathToFileURL } = await import("node:url");
  return (await import(pathToFileURL(file).href)) as SkinApi;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const point = (v: unknown): number[] | undefined => (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => num(x) !== undefined) ? v.slice(0, 3) as number[] : undefined);

/**
 * Applies the bone operations in order, one failed operation never stops the rest.
 *
 * @param api - The skin module.
 * @param start - The rig so far.
 * @param ops - `add {id, head, tail, radius?, falloff?, parent?}`, `child {parent, id?, tail?}`, `set {bone, head?, tail?, radius?, falloff?}`,
 *   `parent {bone, parent?}` (no parent = top level), `remove {bone}` (its children keep their place and go up one level),
 *   `mirror {axis?: "x"|"y"|"z", center?}` (a mirrored copy of every bone off the plane, left/right names swapped).
 * @returns The new rig and a line per skipped operation.
 */
export function applyBoneOps(api: SkinApi, start: Bone[], ops: unknown[]): { bones: Bone[]; applied: number; skipped: string[] } {
  let bones = start;
  let applied = 0;
  const skipped: string[] = [];
  const idx = (id: unknown) => bones.findIndex((b) => b.id === id);
  const fresh = (): string => { let n = bones.length + 1; while (bones.some((b) => b.id === `bone ${n}`)) n++; return `bone ${n}`; };
  for (const raw of ops.slice(0, MAX_OPS)) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const fail = (why: string) => { skipped.push(`${String(o.op)}: ${why}`); };
    switch (o.op) {
      case "add": {
        const head = point(o.head), tail = point(o.tail);
        if (!head || !tail) { fail("head and tail need three numbers each"); break; }
        const id = typeof o.id === "string" && o.id.trim() ? o.id.trim().slice(0, 60) : fresh();
        if (idx(id) >= 0) { fail(`"${id}" already exists`); break; }
        if (o.parent !== undefined && idx(o.parent) < 0) { fail(`parent "${String(o.parent)}" not found`); break; }
        const next = api.cleanBones([...bones, { id, head, tail, radius: num(o.radius), falloff: num(o.falloff), ...(typeof o.parent === "string" ? { parent: o.parent } : {}) }]);
        if (next.length === bones.length) fail(`the most bones in one rig is ${api.MAX_BONES}`); else { bones = next; applied++; }
        break;
      }
      case "child": {
        const pi = idx(o.parent);
        if (pi < 0) { fail(`parent "${String(o.parent)}" not found`); break; }
        const p = bones[pi]!;
        const id = typeof o.id === "string" && o.id.trim() ? o.id.trim().slice(0, 60) : fresh();
        if (idx(id) >= 0) { fail(`"${id}" already exists`); break; }
        // Starts at the parent's tail and goes on the same way (the editor's "+ Child bone"), so a chain skins smoothly.
        const tail = point(o.tail) ?? p.tail.map((v, k) => v + (v - p.head[k]!));
        const next = api.cleanBones([...bones, { id, parent: p.id, head: p.tail, tail, radius: num(o.radius) ?? p.radius, falloff: num(o.falloff) ?? p.falloff }]);
        if (next.length === bones.length) fail(`the most bones in one rig is ${api.MAX_BONES}`); else { bones = next; applied++; }
        break;
      }
      case "set": {
        const i = idx(o.bone);
        if (i < 0) { fail(`bone "${String(o.bone)}" not found`); break; }
        const cur = bones[i]!;
        const next = bones.slice();
        next[i] = { ...cur, head: point(o.head) ?? cur.head, tail: point(o.tail) ?? cur.tail, radius: num(o.radius) ?? cur.radius, falloff: num(o.falloff) ?? cur.falloff };
        bones = api.cleanBones(next);
        applied++;
        break;
      }
      case "parent": {
        const i = idx(o.bone);
        if (i < 0) { fail(`bone "${String(o.bone)}" not found`); break; }
        const parentId = typeof o.parent === "string" && o.parent ? o.parent : null;
        if (parentId && idx(parentId) < 0) { fail(`parent "${parentId}" not found`); break; }
        // A parent that is the bone itself or below it would close a loop: the module answers null.
        const next = api.setBoneParent(bones, i, parentId);
        if (!next) fail("that parent would make a loop"); else { bones = next; applied++; }
        break;
      }
      case "remove": {
        const i = idx(o.bone);
        if (i < 0) { fail(`bone "${String(o.bone)}" not found`); break; }
        bones = api.removeBoneKeepChildren(bones, i);
        applied++;
        break;
      }
      case "mirror": {
        const axis = o.axis === "y" ? 1 : o.axis === "z" ? 2 : 0;
        const r = api.mirrorBones(bones, axis, num(o.center) ?? 0);
        if (!r.added) fail("nothing to mirror (the bones are on the plane or already mirrored)"); else { bones = r.bones; applied++; }
        break;
      }
      default: fail("unknown operation");
    }
  }
  return { bones, applied, skipped };
}

/** A node's matrix (column-major, 16 numbers) from its `matrix` or translation / rotation / scale. */
function nodeMatrix(n: NonNullable<GltfJson["nodes"]>[number]): number[] {
  if (n.matrix?.length === 16 && n.matrix.every((v) => Number.isFinite(v))) return n.matrix;
  const t = n.translation ?? [0, 0, 0], s = n.scale ?? [1, 1, 1], q = n.rotation ?? [0, 0, 0, 1];
  const [x, y, z, w] = q as [number, number, number, number];
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0];
  return [r[0]! * s[0]!, r[1]! * s[0]!, r[2]! * s[0]!, 0, r[4]! * s[1]!, r[5]! * s[1]!, r[6]! * s[1]!, 0, r[8]! * s[2]!, r[9]! * s[2]!, r[10]! * s[2]!, 0, t[0]!, t[1]!, t[2]!, 1];
}

/**
 * Reads one mesh's vertex positions (float VEC3) from a GLB, in the model's frame (the mesh node's own matrix applied;
 * parent nodes are not, the editor's exporter writes meshes at the top).
 *
 * @param api - The skin module.
 * @param glb - The file's bytes.
 * @param mesh - A mesh or node name (the first mesh when empty).
 * @returns The positions, or a reason it could not be read.
 */
export function readMeshPositions(api: SkinApi, glb: Uint8Array, mesh?: string): { positions: Float32Array; name: string } | { error: string } {
  const read = api.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const { json, bin } = read;
  const nodes = json.nodes ?? [];
  const at = nodes.findIndex((n) => n.mesh !== undefined && (!mesh || n.name === mesh || json.meshes?.[n.mesh]?.name === mesh));
  const node = nodes[at];
  if (!node || node.mesh === undefined) return { error: mesh ? `No mesh named "${mesh}" in that GLB.` : "That GLB has no mesh." };
  const acc = json.accessors?.[json.meshes?.[node.mesh]?.primitives?.[0]?.attributes?.POSITION ?? -1];
  if (!acc || acc.type !== "VEC3" || acc.componentType !== 5126 || acc.bufferView === undefined) return { error: "The mesh's positions are not plain floats." };
  if (acc.count > MAX_VERTICES) return { error: `That mesh has ${acc.count} vertices; the most is ${MAX_VERTICES}.` };
  const view = json.bufferViews?.[acc.bufferView];
  const stride = view?.byteStride ?? 12, base = (view?.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  if (!view || base + (acc.count - 1) * stride + 12 > bin.byteLength) return { error: "The mesh's positions run past the file." };
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength), m = nodeMatrix(node), out = new Float32Array(acc.count * 3);
  for (let v = 0; v < acc.count; v++) {
    const x = dv.getFloat32(base + v * stride, true), y = dv.getFloat32(base + v * stride + 4, true), z = dv.getFloat32(base + v * stride + 8, true);
    out[v * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[v * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[v * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
  return { positions: out, name: node.name ?? json.meshes?.[node.mesh]?.name ?? `mesh ${at}` };
}

/**
 * Skins one mesh of a GLB to the rig and returns the new file: the mesh gets JOINTS_0 / WEIGHTS_0 (from `skinWeights`),
 * then the editor's `addSkinToGlb` adds the joint nodes, the skin and the bones' animation. The mesh node's own
 * transform moves into the inverse bind matrices (glTF ignores it on a skinned mesh), so the model looks the same.
 *
 * @param api - The skin module.
 * @param glb - The file's bytes (never changed).
 * @param bones - The rig.
 * @param mesh - A mesh or node name (the first mesh when empty).
 * @returns The skinned GLB with the weight summary, or a reason it could not be done.
 */
export function skinGlb(api: SkinApi, glb: Uint8Array, bones: Bone[], mesh?: string): { bytes: Uint8Array; name: string; summary: ReturnType<SkinApi["skinSummary"]> } | { error: string } {
  const m = readMeshPositions(api, glb, mesh);
  if ("error" in m) return m;
  const read = api.readGlb(glb);
  if (!read) return { error: "That is not a GLB file." };
  const { json, bin } = read;
  const nodes = json.nodes ?? [];
  const at = nodes.findIndex((n) => n.mesh !== undefined && (!mesh || n.name === mesh || json.meshes?.[n.mesh]?.name === mesh));
  const node = nodes[at]!;
  const prims = json.meshes?.[node.mesh!]?.primitives ?? [];
  if (prims.length !== 1) return { error: `"${m.name}" has ${prims.length} primitives; skinning needs a mesh with exactly one.` };
  const attrs = (prims[0]!.attributes ??= {});
  if (attrs.JOINTS_0 !== undefined || attrs.WEIGHTS_0 !== undefined) return { error: `"${m.name}" is already skinned.` };
  const skin = api.skinWeights(bones, m.positions);
  // The weights go after the existing binary data, each block on a 4-byte boundary, as new buffer views and accessors.
  const joints = new Uint8Array(skin.joints.buffer, skin.joints.byteOffset, skin.joints.byteLength);
  const weights = new Uint8Array(skin.weights.buffer, skin.weights.byteOffset, skin.weights.byteLength);
  const start = (bin.length + 3) & ~3;
  const grown = new Uint8Array(start + joints.length + weights.length);
  grown.set(bin); grown.set(joints, start); grown.set(weights, start + joints.length);
  json.bufferViews ??= []; json.accessors ??= []; json.buffers ??= [{ byteLength: 0 }];
  json.buffers[0]!.byteLength = grown.length;
  for (const [name, from, bytes, componentType] of [["JOINTS_0", start, joints, 5123], ["WEIGHTS_0", start + joints.length, weights, 5126]] as const) {
    json.bufferViews.push({ buffer: 0, byteOffset: from, byteLength: bytes.length, target: 34962 });
    json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType, count: skin.vertices, type: "VEC4" });
    attrs[name] = json.accessors.length - 1;
  }
  // The editor's marker: the mesh's matrix in the model's frame, then its own transform is dropped (it lives in the skin now).
  node.extras = { ...node.extras, kesherSkin: { m: nodeMatrix(node) } };
  delete node.matrix; delete node.translation; delete node.rotation; delete node.scale;
  // A file with no scene gets one with its top-level nodes, so the joints have somewhere to hang.
  if (!json.scenes?.length) {
    const child = new Set(nodes.flatMap((n) => n.children ?? []));
    json.scenes = [{ nodes: nodes.map((_, i) => i).filter((i) => !child.has(i)) }];
  }
  const bytes = api.addSkinToGlb(api.writeGlb(json, grown), bones);
  return { bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), name: m.name, summary: api.skinSummary(skin, bones.length) };
}

/** What the tool needs. */
export interface ModelBonesDeps {
  /** Loads the plugin's module (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<SkinApi>;
  /** Where rigs are kept (the chat's outputs folder). */
  dir: string;
}

/**
 * The tool.
 *
 * @param d - How to load the module and the folder for rigs.
 * @returns `model_bones`.
 */
export function modelBonesTool(d: ModelBonesDeps): AgentTool {
  const file = (name: string) => join(d.dir, `${name}.bones.json`);
  return {
    risk: "write",
    spec: {
      name: "model_bones",
      description: "Build or change the skeleton of a 3D model with bone operations, and optionally skin a mesh of a GLB to it. The rig is kept under its name, so a later call with the same name continues it. Ops run in order: add {id, head:[x,y,z], tail:[x,y,z], radius?, falloff?, parent?}, child {parent, id?, tail?} (starts at the parent's tail, same direction and radius), set {bone, head?, tail?, radius?, falloff?}, parent {bone, parent?} (empty = top level), remove {bone}, mirror {axis?: x|y|z, center?} (mirrored copies of the bones, left/right names swapped). Coordinates are in the model's own units. skin {glb, mesh?, out?} reads a GLB in this chat's folder, works out how its vertices share the bones (up to 4 per vertex, weights add up to 1) and writes a skinned copy (joints, weights, inverse bind matrices, bone animation) as `out` (default <glb name>.skinned.glb); the original is never changed. The mesh needs one primitive and no skin yet.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The rig's name (letters, digits, - and _)." },
          ops: { type: "array", items: { type: "object", properties: { op: { type: "string", enum: ["add", "child", "set", "parent", "remove", "mirror"] } }, required: ["op"] } },
          reset: { type: "boolean", description: "Start the rig again with no bones." },
          skin: { type: "object", properties: { glb: { type: "string", description: "A .glb file in this chat's folder." }, mesh: { type: "string", description: "The mesh or node name (the first mesh when empty)." }, out: { type: "string", description: "Name of the skinned .glb to write in this chat's folder." } }, required: ["glb"] },
        },
        required: ["name"],
      },
    },
    preview: async (input) => `Change the bone rig "${rigName(input.name)}" (kept in this chat's outputs).`,
    async run(input, ctx) {
      const api = await d.load();
      const name = rigName(input.name);
      let bones: Bone[] = [];
      if (input.reset !== true) bones = api.cleanBones(await readFile(file(name), "utf8").then((t) => JSON.parse(t) as unknown, () => []));
      const lines: string[] = [];
      const ops = Array.isArray(input.ops) ? input.ops : [];
      if (ops.length) {
        const r = applyBoneOps(api, bones, ops);
        bones = r.bones;
        lines.push(`${r.applied} of ${Math.min(ops.length, MAX_OPS)} operations applied.${r.skipped.length ? ` Skipped: ${r.skipped.slice(0, 8).join("; ")}` : ""}`);
      }
      await mkdir(d.dir, { recursive: true });
      await writeFileSafe(file(name), JSON.stringify(bones));
      const roots = bones.filter((b) => !b.parent).length;
      lines.push(`Rig ${name}: ${bones.length} bones (${roots} at the top level): ${bones.slice(0, 20).map((b) => b.id + (b.parent ? `<-${b.parent}` : "")).join(", ")}${bones.length > 20 ? ", …" : ""}.`);
      const sk = input.skin && typeof input.skin === "object" ? input.skin as Record<string, unknown> : undefined;
      if (sk) {
        if (!bones.length) lines.push("Nothing to skin: the rig has no bones.");
        else if (!ctx.workspace || typeof sk.glb !== "string" || !/\.glb$/i.test(sk.glb)) lines.push("Skin needs a .glb file in this chat's folder.");
        else {
          // The chat's folder only, links followed; the size is checked before the file is read into memory.
          const path = await resolveInWorkspace(ctx.workspace, sk.glb).catch(() => undefined);
          const info = path ? await stat(path).catch(() => undefined) : undefined;
          if (!path || !info?.isFile()) lines.push(`Could not find ${sk.glb} in this chat's folder.`);
          else if (info.size > MAX_GLB_BYTES) lines.push("That GLB is too big to read here.");
          else {
            const r = skinGlb(api, await readFile(path), bones, typeof sk.mesh === "string" ? sk.mesh : undefined);
            if ("error" in r) lines.push(r.error);
            else {
              // The copy is written beside the original (or as `out`), in the chat's folder; the original is never overwritten.
              const rel = typeof sk.out === "string" && /\.glb$/i.test(sk.out) ? sk.out : `${join(dirname(sk.glb), basename(sk.glb, extname(sk.glb)))}.skinned.glb`;
              const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
              if (!target || target === path) lines.push("Could not write the skinned file there (it must be a new .glb inside this chat's folder).");
              else {
                await mkdir(dirname(target), { recursive: true });
                await writeFile(target, r.bytes);
                const s = r.summary;
                lines.push(`Skinned "${r.name}": ${s.vertices} vertices, ${s.bonesUsed} of ${s.bones} bones pull on it${s.fallback ? `, ${s.fallback} vertices outside every bone's reach went to the nearest bone (make the radius larger or add a bone there)` : ""}. Written as ${rel} (${r.bytes.length} bytes).`);
              }
            }
          }
        }
      }
      return { output: lines.join("\n") };
    },
  };
}
