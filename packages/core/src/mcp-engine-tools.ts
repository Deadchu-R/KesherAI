/**
 * KesherAI's engine readers on its own MCP server (`/mcp`), so Claude Code, Cursor or VS Code on this computer can read a
 * game project while its engine is closed (research GE-8): a Unity scene (`.unity`) or Godot scene (`.tscn`) as an
 * object tree, a project's asset index (Unreal packages' kinds from their headers), and a node material graph checked
 * and translated to a Unity Shader Graph or an Unreal material command (the 3D editor's material-doc.js).
 *
 * Everything here only reads: nothing is written into a project. The route offers these tools only to requests from
 * this computer (the owner), never to other devices, because they read any path they are given.
 */
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { listAssets } from "@kesher/agent";
import { readTscn } from "./tscn.js";
import { readUnityScene } from "./unity-scene.js";
import { withUnrealKinds } from "./unreal-assets.js";
import type { MaterialDocApi, MaterialGraph } from "./material-graph-tool.js";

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
  /** Loads the 3D editor's material module; undefined when that plugin is not active (no material tool then). */
  materialDoc?: () => Promise<MaterialDocApi>;
}

/** The biggest scene file read (a bigger one is refused, so one call stays cheap). */
const MAX_SCENE_BYTES = 32 * 1024 * 1024;
/** At most this many lines in one answer. */
const MAX_LINES = 2000;

const text = (t: string) => [{ type: "text" as const, text: t }];
const num = (n: number) => String(Math.round(n * 1000) / 1000);

/** A full path from the client, or an error that says so. */
function fullPath(v: unknown, what: string): string {
  const p = String(v ?? "").trim();
  if (!p || !isAbsolute(p)) throw new Error(`Give the ${what}'s full path.`);
  return p;
}

/** Keeps an answer short: the first lines and how many were left out. */
function capped(lines: string[], max = MAX_LINES): string {
  return lines.length > max ? `${lines.slice(0, max).join("\n")}\n… and ${lines.length - max} more lines.` : lines.join("\n");
}

/**
 * A Unity scene as an indented tree: name, position, and what is attached.
 *
 * @param sceneText - The .unity file (text serialization).
 * @returns The lines.
 */
export function unitySceneLines(sceneText: string): string[] {
  const objects = readUnityScene(sceneText);
  const kids = new Map<string, typeof objects>();
  for (const o of objects) kids.set(o.parent, [...(kids.get(o.parent) ?? []), o]);
  const ids = new Set(objects.map((o) => o.id));
  const lines = [`Unity scene: ${objects.length} objects.`];
  const seen = new Set<string>();
  const walk = (parent: string, depth: number) => {
    for (const o of kids.get(parent) ?? []) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      const extra = [o.prefab ? "prefab" : "", o.active === false ? "inactive" : "", o.components?.length ? `[${o.components.join(", ")}]` : ""].filter(Boolean).join(" ");
      lines.push(`${"  ".repeat(depth)}- ${o.name} @ (${o.position.map(num).join(", ")})${extra ? ` ${extra}` : ""}`);
      walk(o.id, depth + 1);
    }
  };
  walk("0", 0);
  // Objects whose parent is not in the file (a prefab's inner parent): listed at the top.
  for (const o of objects) if (!seen.has(o.id) && !ids.has(o.parent)) walk(o.parent, 0);
  return lines;
}

/**
 * A Godot scene as an indented tree: path depth, name, type, and its script or instanced scene.
 *
 * @param sceneText - The .tscn file.
 * @returns The lines.
 */
export function tscnLines(sceneText: string): string[] {
  const nodes = readTscn(sceneText);
  const lines = [`Godot scene: ${nodes.length} nodes.`];
  for (const n of nodes) {
    const depth = n.path === "." ? 0 : n.path.split("/").length;
    const at = n.transform ? ` @ (${n.transform.origin.map(num).join(", ")})` : n.position2d ? ` @ (${n.position2d.map(num).join(", ")})` : "";
    const extra = [n.script ? `script ${n.script}` : "", n.scene ? `instance ${n.scene}` : "", n.model ? `model ${n.model}` : ""].filter(Boolean).join(", ");
    lines.push(`${"  ".repeat(depth)}- ${n.name}${n.type ? ` (${n.type})` : ""}${at}${extra ? ` ${extra}` : ""}`);
  }
  return lines;
}

/**
 * The engine tools offered over MCP.
 *
 * @param d - How to load the material module (left out: no material tool).
 * @returns Read-only tools: kesher_read_scene, kesher_index_assets and, with the material module, kesher_translate_material.
 */
export function engineMcpTools(d: EngineMcpDeps = {}): EngineMcpTool[] {
  const tools: EngineMcpTool[] = [
    {
      name: "kesher_read_scene",
      description: "Read a game scene file without its engine (Unity or Godot may be closed): a Unity scene (.unity, saved as text) or a Godot scene (.tscn) as an object tree with names, positions, components, scripts and instanced scenes. Give the file's full path. Read only.",
      inputSchema: { type: "object", properties: { path: { type: "string", description: "Full path of the .unity or .tscn file." } }, required: ["path"] },
      annotations: { readOnlyHint: true },
      async run(args) {
        const path = fullPath(args.path, "scene file");
        const ext = extname(path).toLowerCase();
        if (ext !== ".unity" && ext !== ".tscn") throw new Error("kesher_read_scene reads .unity and .tscn files.");
        const st = await stat(path).catch(() => undefined);
        if (!st?.isFile()) throw new Error(`No file at ${path}.`);
        if (st.size > MAX_SCENE_BYTES) throw new Error(`The scene is too big to read here (${Math.round(st.size / 1048576)} MB).`);
        const body = await readFile(path, "utf8");
        return text(capped(ext === ".unity" ? unitySceneLines(body) : tscnLines(body)));
      },
    },
    {
      name: "kesher_index_assets",
      description: "List a game project's assets without its engine (Unity, Unreal or Godot may be closed): each file's path and kind; Unreal packages (.uasset/.umap) get their class and parent from their headers. Give the project folder's full path; filter with query (part of the path) or kind.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "Full path of the project folder." },
          query: { type: "string", description: "Only paths that contain this (any case)." },
          kind: { type: "string", description: "Only this kind (as listed)." },
          limit: { type: "number", description: "At most this many (default 500)." },
        },
        required: ["project"],
      },
      annotations: { readOnlyHint: true },
      async run(args) {
        const root = fullPath(args.project, "project folder");
        if (!(await stat(root).catch(() => undefined))?.isDirectory()) throw new Error(`No folder at ${root}.`);
        const { assets, complete, cloudOnly } = await withUnrealKinds(root, await listAssets(root));
        const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const kind = typeof args.kind === "string" ? args.kind.trim().toLowerCase() : "";
        const hits = assets.filter((a) => (!q || a.path.toLowerCase().includes(q)) && (!kind || a.kind.toLowerCase() === kind));
        const limit = Math.min(Math.max(Math.round(Number(args.limit) || 500), 1), MAX_LINES);
        const lines = [`${hits.length} of ${assets.length} assets.${complete ? "" : " Some Unreal headers were not read yet; call again for their kinds."}${cloudOnly ? ` ${cloudOnly} only in OneDrive (not read).` : ""}`];
        for (const a of hits.slice(0, limit)) lines.push(`${a.path} — ${a.kind}${a.className ? ` (${a.className}${a.parent ? ` < ${a.parent}` : ""})` : ""}`);
        if (hits.length > limit) lines.push(`… and ${hits.length - limit} more.`);
        return text(lines.join("\n"));
      },
    },
  ];
  const load = d.materialDoc;
  if (load) {
    tools.push({
      name: "kesher_translate_material",
      description: "Check a node material graph (KesherAI's 3D editor format: {name, nodes, links}, or node operations from its starter) and translate it to a Unity Shader Graph (.shadergraph text) or an Unreal material command. Returns the text; writes nothing.",
      inputSchema: {
        type: "object",
        properties: {
          graph: { type: "object", description: "The material graph ({version, name, nodes, links}). Left out: the starter (Output + Color)." },
          ops: { type: "array", items: { type: "object" }, description: "Node operations applied first (add, connect, set, delete, move, disconnect)." },
          target: { type: "string", enum: ["check", "unity", "unreal"], description: "What to return (default check)." },
          name: { type: "string", description: "The material's name." },
        },
      },
      annotations: { readOnlyHint: true },
      async run(args) {
        const api = await load();
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, 60) : "Material";
        const g = args.graph as MaterialGraph | undefined;
        let doc: MaterialGraph = g && Array.isArray(g.nodes) && Array.isArray(g.links) ? g : api.starterDoc({ name });
        const lines: string[] = [];
        if (Array.isArray(args.ops) && args.ops.length) {
          const r = api.applyMaterialOps(doc, args.ops.slice(0, 200));
          doc = r.doc;
          const failed = r.results.filter((x) => x.ok === false);
          lines.push(`${r.results.length - failed.length} of ${r.results.length} operations applied.${failed.length ? ` Skipped: ${failed.slice(0, 8).map((x) => `${x.op}: ${x.error}`).join("; ")}` : ""}`);
        }
        const v = api.validateMaterialDoc(doc);
        lines.push(`Graph: ${doc.nodes.length} nodes, ${doc.links.length} links. ${v.ok ? "No problems." : `Problems: ${v.issues.slice(0, 8).map((i) => i.en).join("; ")}`}`);
        const why = (x: { issues?: Array<{ en: string }>; unsupported?: Array<{ id: string; cls: string; en: string }> }) => [...(x.issues ?? []).map((i) => i.en), ...(x.unsupported ?? []).map((u) => `${u.cls} ${u.id}: ${u.en}`)].slice(0, 8).join("; ");
        if (args.target === "unity") {
          const x = api.exportShaderGraph(doc, { name });
          lines.push(x.ok && x.text ? `Unity Shader Graph (save as ${name}.shadergraph):\n${x.text}` : `Not exportable to Unity: ${why(x)}`);
        } else if (args.target === "unreal") {
          const c = api.unrealMaterialCommand(doc);
          lines.push(c.ok ? `Unreal material command (KesherAI's Unreal plugin applies it):\n${JSON.stringify({ command: c.command, args: c.args })}` : `Not exportable to Unreal: ${why(c)}`);
        } else lines.push(`Graph JSON:\n${JSON.stringify(doc)}`);
        return text(lines.join("\n"));
      },
    });
  }
  return tools;
}
