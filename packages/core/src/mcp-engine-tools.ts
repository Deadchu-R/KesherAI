/**
 * Game-engine tools on KesherAI's MCP server (`/mcp`) that work while the engine is closed (GE-8): another app on this
 * computer (Claude Code, Cursor…) reads a Unity or Godot scene from its file, turns a material graph into a Unity Shader
 * Graph or an Unreal material command, and lists a project's assets (Unreal packages with their kinds from their
 * headers). They only read files and return text: nothing is written into a project.
 *
 * Owner only: routes/mcp-server.ts offers them to requests from this computer, never to other devices.
 */
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { listAssets } from "@kesher/agent";
import { readTscn } from "./tscn.js";
import { withUnrealKinds, type IndexedAsset } from "./unreal-assets.js";
import type { UnityObject } from "./unity-scene.js";
import type { MaterialDocApi, MaterialGraph } from "./material-graph-tool.js";

/** Reads a Unity scene or prefab for the stand-in (routes/unity-scene.ts `unitySceneOf`; given by the route, which may import it). */
export type UnitySceneReader = (project: string, rel: string, ext: "unity" | "prefab") => Promise<{ objects: UnityObject[]; partial?: boolean; note?: string }>;

/** One MCP tool (the shape routes/mcp-server.ts lists and calls). */
export interface EngineMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<Array<{ type: "text"; text: string }>>;
}

/** What the tools need. */
export interface EngineMcpDeps {
  /** Reads a Unity scene (its placed prefabs expanded, looks resolved). */
  unityScene: UnitySceneReader;
  /** Loads the 3D editor plugin's material module; undefined when that plugin is not active. */
  materialDoc?: () => Promise<MaterialDocApi>;
}

/** The engine tools' names, in the order they are listed. */
export const MCP_ENGINE_TOOLS = ["kesher_read_scene", "kesher_translate_material", "kesher_index_assets"] as const;

/** At most this many lines of objects or assets in one answer (a big project stays cheap to read). */
const MAX_LINES = 1500;
/** A .tscn file bigger than this is not read (a scene with baked resources). */
const MAX_TSCN = 16 * 1024 * 1024;

const text = (t: string) => [{ type: "text" as const, text: t }];
const num = (n: number) => String(Math.round(n * 1000) / 1000);

function absPath(v: unknown, what: string): string {
  const p = String(v ?? "").trim();
  if (!p || !isAbsolute(p)) throw new Error(`Give the ${what}'s full path.`);
  return resolve(p);
}

/** The Unity project a file is in: the nearest folder above it with Assets and ProjectSettings. */
function unityProjectOf(file: string): string | undefined {
  for (let dir = dirname(file); ; ) {
    if (existsSync(join(dir, "Assets")) && existsSync(join(dir, "ProjectSettings"))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** Keeps the first MAX_LINES lines and says how many were left out. */
function capped(lines: string[]): string {
  return lines.length > MAX_LINES ? `${lines.slice(0, MAX_LINES).join("\n")}\n… ${lines.length - MAX_LINES} more not shown.` : lines.join("\n");
}

async function readUnity(unitySceneOf: UnitySceneReader, file: string): Promise<string> {
  const project = unityProjectOf(file);
  if (!project) throw new Error("That file is not inside a Unity project (no Assets and ProjectSettings above it).");
  const rel = relative(project, file).replace(/\\/g, "/");
  const ext = /\.prefab$/i.test(file) ? "prefab" : "unity";
  const { objects, partial, note } = await unitySceneOf(project, rel, ext);
  const kids = new Map<string, typeof objects>();
  for (const o of objects) kids.set(o.parent, [...(kids.get(o.parent) ?? []), o]);
  const ids = new Set(objects.map((o) => o.id));
  const lines: string[] = [];
  const walk = (parent: string, depth: number) => {
    for (const o of kids.get(parent) ?? []) {
      const extra = [o.prefab ? "prefab" : "", o.active === false ? "off" : "", o.model ?? "", o.sprite ? `sprite ${o.sprite}` : "", o.components?.length ? `[${o.components.join(", ")}]` : ""].filter(Boolean).join(" ");
      lines.push(`${"  ".repeat(depth)}- ${o.name} (id ${o.id}) pos ${o.position.map(num).join(",")} scale ${o.scale.map(num).join(",")}${extra ? ` ${extra}` : ""}`);
      if (depth < 64) walk(o.id, depth + 1);
    }
  };
  // Top objects: no parent, or a parent not in the list (a prefab's root).
  for (const p of new Set(objects.filter((o) => o.parent === "0" || !ids.has(o.parent)).map((o) => o.parent))) walk(p, 0);
  const head = `Unity ${ext} ${rel} in ${project}: ${objects.length} objects${partial ? " (partial: some placed prefabs stay one object)" : ""}.${note ? ` ${note}` : ""}`;
  return `${head}\n${capped(lines)}`;
}

async function readGodot(file: string): Promise<string> {
  const size = (await stat(file)).size;
  if (size > MAX_TSCN) throw new Error(`That scene is ${Math.round(size / 1048576)} MB; KesherAI reads .tscn files up to 16 MB.`);
  const nodes = readTscn(await readFile(file, "utf8"));
  const lines = nodes.map((n) => {
    const depth = n.path === "." ? 0 : n.path.split("/").length;
    const where = n.transform ? ` pos ${n.transform.origin.map(num).join(",")}` : n.position2d ? ` pos ${n.position2d.map(num).join(",")}` : "";
    const extra = [n.model ?? "", n.scene ? `scene ${n.scene}` : "", n.script ? `script ${n.script}` : "", n.collision ?? "", n.texture ?? ""].filter(Boolean).join(" ");
    return `${"  ".repeat(depth)}- ${n.name}${n.type ? ` (${n.type})` : ""}${where}${extra ? ` ${extra}` : ""}`;
  });
  return `Godot scene ${file}: ${nodes.length} nodes.\n${capped(lines)}`;
}

/**
 * The engine tools.
 *
 * @param d - The Unity scene reader, and how to load the material module (when the 3D editor plugin is active).
 * @returns Read-only MCP tools; a failure is thrown, so the client sees an error result.
 */
export function engineMcpTools(d: EngineMcpDeps): EngineMcpTool[] {
  return [
    {
      name: "kesher_read_scene",
      description: "Read a game scene from its file, with the engine closed: a Unity scene (.unity) or prefab (.prefab), or a Godot scene (.tscn). Returns its objects as a tree: name, id, position, scale, components or node type, models and scripts. Give the file's full path.",
      inputSchema: { type: "object", properties: { path: { type: "string", description: "Full path of the .unity, .prefab or .tscn file." } }, required: ["path"] },
      annotations: { readOnlyHint: true },
      async run(args) {
        const file = absPath(args.path, "scene file");
        const ext = extname(file).toLowerCase();
        if (ext === ".unity" || ext === ".prefab") return text(await readUnity(d.unityScene, file));
        if (ext === ".tscn") return text(await readGodot(file));
        throw new Error("kesher_read_scene reads .unity, .prefab and .tscn files.");
      },
    },
    {
      name: "kesher_translate_material",
      description: "Turn a node material graph into a Unity Shader Graph (URP Lit, the .shadergraph file's text) or an Unreal material command. Give either `graph` (KesherAI's material JSON: version, name, nodes, links) or `ops` (node operations: add, connect, set, delete, move, disconnect, applied to a new graph that has an Output node 'out' and a Color node 'base' into its BaseColor). Nothing is written to a project.",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["unity", "unreal"] },
          name: { type: "string", description: "The material's name (with ops)." },
          graph: { type: "object", description: "A material graph (version, name, nodes, links)." },
          ops: { type: "array", items: { type: "object" }, description: "Node operations, e.g. {op:'add', cls:'Color', id:'c', props:{value:'#ff8000'}}, {op:'connect', from:'c', to:'out', in:'BaseColor'}." },
          unreal_path: { type: "string", description: "Where the Unreal material goes (e.g. /Game/Materials/M_Rock)." },
        },
        required: ["target"],
      },
      annotations: { readOnlyHint: true },
      async run(args) {
        if (!d.materialDoc) throw new Error("The material tools come with KesherAI's 3D editor plugin; turn it on in KesherAI → Plugins.");
        const m = await d.materialDoc();
        let doc: MaterialGraph;
        const notes: string[] = [];
        if (args.graph && typeof args.graph === "object") doc = args.graph as MaterialGraph;
        else if (Array.isArray(args.ops)) {
          const r = m.applyMaterialOps(m.starterDoc(), args.ops.slice(0, 200));
          doc = { ...r.doc, name: typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, 60) : r.doc.name || "Material" };
          for (const x of r.results) if (x.error) notes.push(`${x.op ?? "op"}: ${x.error}`);
        } else throw new Error("Give `graph` or `ops`.");
        const check = m.validateMaterialDoc(doc);
        const issues = (list?: Array<{ en: string }>) => (list ?? []).map((i) => `- ${i.en}`).join("\n");
        const head = [notes.length ? `Operations that failed:\n${notes.map((n) => `- ${n}`).join("\n")}` : "", check.ok ? "" : `Graph issues:\n${issues(check.issues)}`].filter(Boolean).join("\n\n");
        const unsupported = (u?: Array<{ id: string; cls: string; en: string }>) => (u?.length ? `\n\nNot supported there:\n${u.map((x) => `- ${x.id} (${x.cls}): ${x.en}`).join("\n")}` : "");
        if (args.target === "unreal") {
          const r = m.unrealMaterialCommand(doc, typeof args.unreal_path === "string" ? args.unreal_path : undefined);
          if (!r.ok) throw new Error(`${head}\n\nNo Unreal command:\n${issues(r.issues)}${unsupported(r.unsupported)}`.trim());
          return text(`${head ? `${head}\n\n` : ""}Unreal material command "${r.command}":\n${JSON.stringify(r.args, null, 2)}${unsupported(r.unsupported)}`);
        }
        if (args.target !== "unity") throw new Error("target is unity or unreal.");
        const r = m.exportShaderGraph(doc, { name: doc.name });
        if (!r.ok || !r.text) throw new Error(`${head}\n\nNo Shader Graph:\n${issues(r.issues)}${unsupported(r.unsupported)}`.trim());
        return text(`${head ? `${head}\n\n` : ""}Unity Shader Graph (save as ${doc.name || "Material"}.shadergraph):${unsupported(r.unsupported)}\n\n${r.text}`);
      },
    },
    {
      name: "kesher_index_assets",
      description: "List a game project's assets with their kinds, with the engine closed: Unity (Assets/), Unreal (Content/; each package's class read from its header, e.g. Blueprint, StaticMesh, Material) or Godot (the whole folder). Give the project folder's full path; `filter` keeps paths or kinds that contain it.",
      inputSchema: { type: "object", properties: { project: { type: "string", description: "Full path of the project folder." }, filter: { type: "string" } }, required: ["project"] },
      annotations: { readOnlyHint: true },
      async run(args) {
        const root = absPath(args.project, "project folder");
        if (!(await stat(root).catch(() => undefined))?.isDirectory()) throw new Error("No such folder.");
        const listed = await listAssets(root);
        const unreal = existsSync(join(root, "Content"));
        const { assets, complete, cloudOnly }: { assets: IndexedAsset[]; complete: boolean; cloudOnly: number } = unreal ? await withUnrealKinds(root, listed) : { assets: listed, complete: true, cloudOnly: 0 };
        const f = typeof args.filter === "string" ? args.filter.trim().toLowerCase() : "";
        const shown = f ? assets.filter((a) => a.path.toLowerCase().includes(f) || a.kind.toLowerCase().includes(f)) : assets;
        const kinds = new Map<string, number>();
        for (const a of shown) kinds.set(a.kind, (kinds.get(a.kind) ?? 0) + 1);
        const byKind = [...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
        const notes = [complete ? "" : "Some Unreal headers were not read yet (call again for their kinds).", cloudOnly ? `${cloudOnly} file(s) only in OneDrive were skipped.` : ""].filter(Boolean).join(" ");
        const lines = shown.map((a) => `${a.path} — ${a.kind}${a.className ?` (${a.className}${a.parent ? ` : ${a.parent}` : ""})` : ""}`);
        return text(`${shown.length} assets${f ? ` matching "${f}"` : ""} in ${root}${byKind ? ` (${byKind})` : ""}.${notes ? ` ${notes}` : ""}\n${capped(lines)}`);
      },
    },
  ];
}
