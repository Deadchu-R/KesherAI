/**
 * The chat's `model_unwrap` tool: unwraps the meshes of a GLB in the chat's folder along seams (cut where the surface bends
 * by an angle, and/or along the shortest path between points the user names), or relaxes the UVs a file already has, with
 * the same maths as the 3D editor's seam and unwrap buttons (plugins/model-editor/ui/uv-unwrap.js, loaded while that plugin
 * is active). The result is a new .glb beside the original (never over it). Everything a corner carries (normals, colours,
 * bone weights) is copied along; tangents are dropped. No model is loaded and nothing is downloaded: plain arithmetic.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import type { SkinApi } from "./model-bones-tool.js";
import { readAcc, type Acc, type Gltf, type Prim } from "./model-subdivide-tool.js";
import { rawElements } from "./model-uv-tool.js";
import { packSeams, SEAMS_EXTRA, unpackSeams } from "./model-seams.js";

type Mesh = { positions: Float32Array; index: Uint32Array | null };
type Stretch = { mean: number; worst: number };

/** The part of the editor's uv-unwrap module this tool uses (a plain browser module, so it has no types of its own). */
export interface UnwrapApi {
  seamsByAngle(mesh: Mesh, angleDeg?: number): string[];
  nearestCorner(mesh: Mesh, point: number[]): number;
  seamPath(mesh: Mesh, from: number, to: number): string[] | null;
  unwrapBySeams(mesh: Mesh, seams: string[], o?: { padding?: number; autoCut?: boolean }): { positions: Float32Array; index: Uint32Array; uv: Float32Array; remap: Uint32Array; islands: number; cut: number; seams: string[]; used: number; stretch: Stretch };
  relaxUV(mesh: Mesh & { uv: Float32Array }, o?: { iterations?: number; strength?: number }): { uv: Float32Array; moved: number; before: Stretch; after: Stretch; improved: boolean; inner: number };
}

/** The one line the model gets when the tool is offered. */
export const MODEL_UNWRAP_NOTE = "model_unwrap unwraps the meshes of a .glb in this chat's folder along seams (cut where the surface bends by `angle` degrees, default 66, and/or along the shortest path between `seamPoints`) into flat islands with even texel density packed in the picture, or relaxes (`op` relax) the UVs a file already has to lessen stretching, and writes a new .glb; `op` mark only saves the seams in the file (the 3D editor shows them red); the user can do the same in the 3D editor's seam and unwrap buttons.";

const MAX_GLB_BYTES = 64 * 1024 * 1024;

/** What `unwrapGlb` returns. */
export interface UnwrapResult { bytes: Uint8Array; seams: number; primitives: number; islands: number; cut: number; stretch: Stretch; before?: Stretch; skipped: string[] }

/** What the tool is asked for. */
export interface UnwrapOptions {
  /** "mark" only saves the seams in the file (the part's node extras) without cutting anything. */
  op: "unwrap" | "relax" | "mark";
  /** Seam angle in degrees (default 66 when no `points` are given; 0 = no angle seams). */
  angle?: number;
  /** Pairs of points [x,y,z] in the mesh's own units: a seam runs along the shortest edge path between each pair. */
  points?: number[][][];
  iterations?: number;
  strength?: number;
  padding?: number;
  mesh?: string;
  /** Also use the seams the file already holds (saved by the 3D editor or an earlier "mark"); default yes. */
  saved?: boolean;
}

/**
 * Unwraps or relaxes the meshes of a GLB and returns the new file. Only plain triangle primitives are changed.
 *
 * @param api - The editor's uv-unwrap module.
 * @param glbApi - The skin module (it holds the GLB reader and writer).
 * @param glb - The file's bytes (never changed).
 * @param o - What to do.
 * @returns The new file and counts, or a reason it could not be done.
 */
export function unwrapGlb(api: UnwrapApi, glbApi: Pick<SkinApi, "readGlb" | "writeGlb">, glb: Uint8Array, o: UnwrapOptions): UnwrapResult | { error: string } {
  if (o.op !== "unwrap" && o.op !== "relax" && o.op !== "mark") return { error: "op must be unwrap, relax or mark." };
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
  const nodeOf = new Map<number, NonNullable<Gltf["nodes"]>[number]>();
  (json.nodes ?? []).forEach((n) => { if (n.mesh !== undefined && !nodeOf.has(n.mesh)) nodeOf.set(n.mesh, n); });
  const skipped: string[] = [];
  let seamCount = 0;
  let primitives = 0, islands = 0, cut = 0, weight = 0, mean = 0, worst = 1, beforeMean = 0;
  const angle = o.angle === undefined ? (o.points?.length ? 0 : 66) : o.angle;
  for (const m of meshes) for (const prim of json.meshes?.[m]?.primitives ?? [] as Prim[]) {
    const at = prim.attributes ?? {}, label = json.meshes?.[m]?.name ?? `mesh ${m}`;
    if ((prim.mode ?? 4) !== 4) { skipped.push(`${label}: not a triangle mesh`); continue; }
    if (prim.targets?.length) { skipped.push(`${label}: morphing meshes are not changed`); continue; }
    const positions = readAcc(json, bin, at.POSITION, "float"), index = prim.indices === undefined ? null : readAcc(json, bin, prim.indices, "index");
    if (typeof positions === "string" || typeof index === "string") { skipped.push(`${label}: ${typeof positions === "string" ? positions : index}`); continue; }
    if (json.accessors[at.POSITION!]!.type !== "VEC3") { skipped.push(`${label}: unusual position shape`); continue; }
    const mesh: Mesh = { positions: positions as Float32Array, index: index as Uint32Array | null };
    try {
      if (o.op === "relax") {
        if (at.TEXCOORD_0 === undefined) { skipped.push(`${label}: no UVs to relax (unwrap or project them first)`); continue; }
        const old = readAcc(json, bin, at.TEXCOORD_0, "float");
        if (typeof old === "string" || json.accessors[at.TEXCOORD_0]!.type !== "VEC2" || old.length / 2 !== mesh.positions.length / 3) { skipped.push(`${label}: ${typeof old === "string" ? old : "unusual UVs"}`); continue; }
        const r = api.relaxUV({ ...mesh, uv: old as Float32Array }, { ...(o.iterations ? { iterations: o.iterations } : {}), ...(o.strength ? { strength: o.strength } : {}) });
        if (!r.improved) { skipped.push(`${label}: already even (stretch ${r.before.mean.toFixed(2)})`); continue; }
        prim.attributes = { ...at, TEXCOORD_0: push(new Uint8Array(r.uv.buffer, r.uv.byteOffset, r.uv.byteLength), 34962, 5126, r.uv.length / 2, "VEC2") };
        if (prim.attributes.TANGENT !== undefined) delete prim.attributes.TANGENT;
        primitives++; mean += r.after.mean; beforeMean += r.before.mean; worst = Math.max(worst, r.after.worst); weight++;
        continue;
      }
      const seams = new Set<string>(angle > 0 ? api.seamsByAngle(mesh, angle) : []);
      for (const [a, b] of o.points ?? []) {
        if (!a || !b) continue;
        const path = api.seamPath(mesh, api.nearestCorner(mesh, a), api.nearestCorner(mesh, b));
        if (!path) { skipped.push(`${label}: no edge path between two seam points`); continue; }
        for (const k of path) seams.add(k);
      }
      const node = nodeOf.get(m);
      if (o.saved !== false && node) for (const k of unpackSeams(node.extras?.[SEAMS_EXTRA], mesh.positions.length / 3, mesh.index?.length ?? 0)) seams.add(k);
      if (o.op === "mark") {
        const packed = packSeams(seams, mesh.positions.length / 3, mesh.index?.length ?? 0);
        if (!node || !packed) { skipped.push(`${label}: no seams to save`); continue; }
        node.extras = { ...node.extras, [SEAMS_EXTRA]: packed };
        primitives++; seamCount += seams.size;
        continue;
      }
      // Every other per-corner attribute is read as bytes first, so a mesh that cannot be copied whole is left untouched.
      const others: Array<{ name: string; elem: { bytes: Uint8Array; size: number; acc: Acc } }> = [];
      let bad = "";
      for (const [name, acc] of Object.entries(at)) {
        if (name === "POSITION" || name === "TEXCOORD_0" || name === "TANGENT") continue;
        const e = rawElements(json, bin, acc);
        if (typeof e === "string") { bad = `${name}: ${e}`; break; }
        if (e.acc.count !== mesh.positions.length / 3) { bad = `${name} does not fit the corners`; break; }
        others.push({ name, elem: e });
      }
      if (bad) { skipped.push(`${label}: ${bad}`); continue; }
      const r = api.unwrapBySeams(mesh, [...seams], { ...(Number.isFinite(o.padding) ? { padding: o.padding as number } : {}) });
      let uv = r.uv, stretch = r.stretch;
      if (o.iterations) { const x = api.relaxUV({ positions: r.positions, index: r.index, uv }, { iterations: o.iterations, ...(o.strength ? { strength: o.strength } : {}) }); if (x.improved) { uv = x.uv; stretch = x.after; } }
      const n = r.remap.length, attrs: Record<string, number> = {};
      const posAcc = json.accessors[at.POSITION!]! as Acc & { min?: number[]; max?: number[] };
      attrs.POSITION = push(new Uint8Array(r.positions.buffer, r.positions.byteOffset, r.positions.byteLength), 34962, 5126, n, "VEC3", { ...(posAcc.min ? { min: posAcc.min } : {}), ...(posAcc.max ? { max: posAcc.max } : {}) } as Partial<Acc>);
      attrs.TEXCOORD_0 = push(new Uint8Array(uv.buffer, uv.byteOffset, uv.byteLength), 34962, 5126, n, "VEC2");
      for (const { name, elem } of others) {
        const out = new Uint8Array(n * elem.size);
        for (let i = 0; i < n; i++) out.set(elem.bytes.subarray(r.remap[i]! * elem.size, (r.remap[i]! + 1) * elem.size), i * elem.size);
        const a = elem.acc;
        attrs[name] = push(out, 34962, a.componentType, n, a.type, { ...(a.normalized ? { normalized: true } : {}) });
      }
      prim.attributes = attrs;
      // The part's seams now speak the new corners (saved so the editor shows them and a second unwrap keeps them).
      const node2 = nodeOf.get(m), packed2 = packSeams(r.seams, n, r.index.length);
      if (node2) { const { [SEAMS_EXTRA]: _old, ...rest } = node2.extras ?? {}; node2.extras = { ...rest, ...(packed2 ? { [SEAMS_EXTRA]: packed2 } : {}) }; if (!Object.keys(node2.extras).length) delete node2.extras; }
      prim.indices = push(new Uint8Array(r.index.buffer, r.index.byteOffset, r.index.byteLength), 34963, 5125, r.index.length, "SCALAR");
      primitives++; islands += r.islands; cut += r.cut; mean += stretch.mean; worst = Math.max(worst, stretch.worst); weight++;
    } catch (e) { skipped.push(`${label}: ${e instanceof Error ? e.message : "could not be done"}`); }
  }
  if (!primitives) return { error: skipped.length ? `Nothing to change (${skipped.slice(0, 4).join("; ")}).` : "Nothing to change." };
  const grown = new Uint8Array(size);
  grown.set(bin);
  let pos = (bin.length + 3) & ~3;
  for (const c of chunks) { grown.set(c, pos); pos = (pos + c.length + 3) & ~3; }
  json.buffers[0]!.byteLength = grown.length;
  return { bytes: new Uint8Array(glbApi.writeGlb(json, grown)), seams: seamCount, primitives, islands, cut, stretch: { mean: weight ? mean / weight : 0, worst }, ...(o.op === "relax" ? { before: { mean: beforeMean / weight, worst } } : {}), skipped };
}

/** What the tool needs. */
export interface ModelUnwrapDeps {
  /** Loads the two plugin modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<{ unwrap: UnwrapApi; glb: Pick<SkinApi, "readGlb" | "writeGlb"> }>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `model_unwrap`.
 */
export function modelUnwrapTool(d: ModelUnwrapDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_unwrap",
      description: "Unwrap a 3D model's meshes along seams, or relax their UVs. `op` unwrap: the surface is cut at seams (where it bends by `angle` degrees, default 66 like Blender's Smart UV Project, and along the shortest edge path between each pair of `seamPoints`), every piece is flattened keeping angles (conformal), given the same texel density, and all pieces are packed in the 0-1 picture; a closed piece with no seam is opened by itself. `op` relax: evens out the inside of the islands of the UVs the file already has (borders held, no triangle turned over). `iterations` after an unwrap also relaxes it. `op` mark: only saves the seams (by `angle` and `seamPoints`, plus those already saved) inside the new file, in the part's node extras, so the 3D editor shows them and a later unwrap uses them; nothing is cut. Seams saved in the file by the 3D editor are always used by unwrap (`saved` false ignores them). Works on a .glb in this chat's folder and writes a new .glb beside it (or as `out`); the original is never changed. Tangents are dropped; morphing meshes are left alone and listed. `mesh` names one node or mesh (all when empty).",
      inputSchema: {
        type: "object",
        properties: {
          glb: { type: "string", description: "A .glb file in this chat's folder." },
          op: { type: "string", enum: ["unwrap", "relax", "mark"] },
          saved: { type: "boolean", description: "Use the seams already saved in the file (default true)." },
          angle: { type: "number", description: "unwrap: seam angle in degrees (1-180, default 66; 0 = only the seamPoints)." },
          seamPoints: { type: "array", items: { type: "array", items: { type: "array", items: { type: "number" } } }, description: "unwrap: pairs of [x,y,z] points in the model's own units; a seam is cut along the edges between the corners nearest to each pair." },
          iterations: { type: "number", description: "relax sweeps (1-500; default 40 for op relax; with unwrap, none unless given)." },
          strength: { type: "number", description: "relax: 0.05-1 share of each step taken (default 1)." },
          padding: { type: "number", description: "unwrap: gap between islands as a share of the picture (default 0.01, at most 0.05)." },
          mesh: { type: "string", description: "The node or mesh name (every mesh when empty)." },
          out: { type: "string", description: "Name of the new .glb (default: the name with .unwrap.glb)." },
        },
        required: ["glb", "op"],
      },
    },
    preview: async (input) => `${input.op === "relax" ? "Relax the UVs of" : input.op === "mark" ? "Save seams in" : "Unwrap by seams the meshes of"} ${String(input.glb ?? "a .glb")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.glb !== "string" || !/\.glb$/i.test(input.glb)) return { output: "model_unwrap needs a .glb file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.glb).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.glb} in this chat's folder.` };
      if (info.size > MAX_GLB_BYTES) return { output: "That GLB is too big to read here." };
      const num = (v: unknown): number | undefined => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
      const points: number[][][] = [];
      if (Array.isArray(input.seamPoints)) for (const pair of input.seamPoints.slice(0, 64)) {
        if (Array.isArray(pair) && pair.length === 2 && pair.every((p) => Array.isArray(p) && p.length === 3 && p.every((x) => Number.isFinite(Number(x))))) points.push(pair.map((p: number[]) => p.map(Number)));
      }
      const op = input.op === "relax" ? "relax" : input.op === "mark" ? "mark" : "unwrap";
      const iterations = num(input.iterations) ?? (op === "relax" ? 40 : undefined), angle = num(input.angle), strength = num(input.strength), padding = num(input.padding);
      const { unwrap, glb } = await d.load();
      const r = unwrapGlb(unwrap, glb, await readFile(path), { op, ...(input.saved === false ? { saved: false } : {}), ...(angle !== undefined ? { angle } : {}), ...(points.length ? { points } : {}), ...(iterations ? { iterations: Math.min(500, Math.max(1, Math.round(iterations))) } : {}), ...(strength ? { strength } : {}), ...(padding !== undefined ? { padding } : {}), ...(typeof input.mesh === "string" && input.mesh ? { mesh: input.mesh } : {}) });
      if ("error" in r) return { output: r.error };
      const rel = typeof input.out === "string" && /\.glb$/i.test(input.out) ? input.out : `${join(dirname(input.glb), basename(input.glb, extname(input.glb)))}${op === "mark" ? ".seams" : ".unwrap"}.glb`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .glb inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, r.bytes);
      const s = (x: Stretch) => `${x.mean.toFixed(2)} (worst ${x.worst.toFixed(2)})`;
      const what = op === "mark" ? `Saved ${r.seams} seam edge${r.seams === 1 ? "" : "s"} on ${r.primitives} mesh part${r.primitives === 1 ? "" : "s"} (shown red in the 3D editor, used by the next unwrap).` : op === "relax" ? `Relaxed the UVs of ${r.primitives} mesh part${r.primitives === 1 ? "" : "s"}; stretch ${s(r.before!)} to ${s(r.stretch)}.` : `Unwrapped ${r.primitives} mesh part${r.primitives === 1 ? "" : "s"} into ${r.islands} island${r.islands === 1 ? "" : "s"}${r.cut ? ` (${r.cut} edges cut open by itself)` : ""}; stretch ${s(r.stretch)} (1 = none).`;
      return { output: `${what} Saved as ${rel}.${r.skipped.length ? ` Not changed: ${r.skipped.slice(0, 6).join("; ")}.` : ""}` };
    },
  };
}
