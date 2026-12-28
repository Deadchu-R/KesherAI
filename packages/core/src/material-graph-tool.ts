/**
 * The chat's `material_graph` tool: builds and changes a node material graph with node operations (the same MaterialDoc
 * and ops as the 3D editor's Material tab, plugins/model-editor/ui/material-doc.js, which this loads when that plugin is
 * active), keeps each graph as a JSON file, checks it, and exports it as a Unity Shader Graph (URP Lit) into the Unity
 * project in use, or as the command Unreal will take. Before this the graph lived only in the 3D editor's page.
 *
 * The graph file lives in the chat's outputs folder, so a later call with the same name continues the same graph. The
 * only file written into a game project is `Assets/KesherAI/Shaders/<name>.shadergraph` (name cleaned to letters,
 * digits, `-`, `_`), and only after the user approves the tool call.
 */
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { writeFileSafe } from "./replace-file.js";

/** The part of the plugin's module this tool uses (a plain browser module, so it has no types of its own). */
export interface MaterialDocApi {
  starterDoc(m?: Record<string, unknown>): MaterialGraph;
  applyMaterialOps(doc: MaterialGraph, ops: unknown[]): { doc: MaterialGraph; results: Array<{ ok?: boolean; op?: string; error?: string; node?: string }> };
  validateMaterialDoc(doc: MaterialGraph): { ok: boolean; issues: Array<{ en: string; node?: string; pin?: string }> };
  exportShaderGraph(doc: MaterialGraph, o?: { name?: string }): { ok: boolean; text?: string; issues?: Array<{ en: string }>; unsupported?: Array<{ id: string; cls: string; en: string }> };
  unrealMaterialCommand(doc: MaterialGraph, path?: string): { ok: boolean; command?: string; args?: unknown; issues?: Array<{ en: string }>; unsupported?: Array<{ id: string; cls: string; en: string }> };
}

/** A material graph as the editor keeps it. */
export interface MaterialGraph { version: number; name: string; nodes: unknown[]; links: unknown[] }

/** The one line the model gets when the tool is offered. */
export const MATERIAL_GRAPH_NOTE = "material_graph builds a node material graph from node operations (add, connect, set, delete, move, disconnect), checks it, and can export it as a Unity Shader Graph or an Unreal material command. A new graph starts with an Output node (Color -> BaseColor); call it again with the same name to change that graph.";

/** At most this many operations in one call (the editor's own limit). */
const MAX_OPS = 200;

/**
 * A name made safe for a file: letters, digits, `-` and `_` only.
 *
 * @param s - What the model gave.
 * @returns The name (never empty).
 */
export function graphName(s: unknown): string {
  const n = String(s ?? "").replace(/[^\w-]+/g, "").slice(0, 60) || "Material";
  // Windows device names (CON, NUL, COM1…) stay devices even with an extension: a graph is never written to one.
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? `${n}_` : n;
}

/**
 * Loads the plugin's material module.
 *
 * @param file - The module's absolute path (`PluginHost.fileOf("model-editor", "ui/material-doc.js")`).
 */
export async function loadMaterialDoc(file: string): Promise<MaterialDocApi> {
  const { pathToFileURL } = await import("node:url");
  return (await import(pathToFileURL(file).href)) as MaterialDocApi;
}

/** What the tool needs. */
export interface MaterialGraphDeps {
  /** Loads the plugin's module (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<MaterialDocApi>;
  /** Where graphs are kept (the chat's outputs folder). */
  dir: string;
  /** The Unity project in use (its folder), if any. */
  unityProject: () => string | undefined;
}

/**
 * The tool.
 *
 * @param d - How to load the module, the folder for graphs, and the Unity project in use.
 * @returns `material_graph`.
 */
export function materialGraphTool(d: MaterialGraphDeps): AgentTool {
  const file = (name: string) => join(d.dir, `${name}.material-graph.json`);
  return {
    risk: "write",
    spec: {
      name: "material_graph",
      description: "Build or change a node material graph (PBR, like Unity Shader Graph) with node operations, check it, and optionally export it. The graph is kept under its name, so a later call with the same name continues it. Ops run in order; an added node's id (yours) can be used by later ops: add {cls, id, x, y, values, props}, connect {from, out, to, in}, set {node, pin|prop, value}, disconnect {to, in}, move {node, x, y}, delete {node}. Export \"unity\" writes Assets/KesherAI/Shaders/<name>.shadergraph into the Unity project in use; \"unreal\" returns the material command.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The graph's name (letters, digits, - and _)." },
          ops: { type: "array", items: { type: "object", properties: { op: { type: "string", enum: ["add", "delete", "move", "connect", "disconnect", "set"] } }, required: ["op"] } },
          reset: { type: "boolean", description: "Start the graph again from the starter (Output + Color)." },
          export: { type: "string", enum: ["none", "unity", "unreal"] },
        },
        required: ["name"],
      },
    },
    preview: async (input) => (input.export === "unity" ? `Write Assets/KesherAI/Shaders/${graphName(input.name)}.shadergraph into the Unity project in use.` : `Change the material graph "${graphName(input.name)}" (kept in this chat's outputs).`),
    async run(input) {
      const api = await d.load();
      const name = graphName(input.name);
      let doc: MaterialGraph | undefined;
      if (input.reset !== true) doc = await readFile(file(name), "utf8").then((t) => JSON.parse(t) as MaterialGraph, () => undefined);
      doc ??= api.starterDoc({ name });
      const ops = Array.isArray(input.ops) ? input.ops.slice(0, MAX_OPS) : [];
      const lines: string[] = [];
      if (ops.length) {
        const r = api.applyMaterialOps(doc, ops);
        doc = r.doc;
        const failed = r.results.filter((x) => x.ok === false);
        lines.push(`${r.results.length - failed.length} of ${r.results.length} operations applied.${failed.length ? ` Skipped: ${failed.slice(0, 8).map((x) => `${x.op}: ${x.error}`).join("; ")}` : ""}`);
      }
      await mkdir(d.dir, { recursive: true });
      await writeFileSafe(file(name), JSON.stringify(doc));
      const v = api.validateMaterialDoc(doc);
      lines.push(`Graph ${name}: ${doc.nodes.length} nodes, ${doc.links.length} links. ${v.ok ? "No problems." : `Problems: ${v.issues.slice(0, 8).map((i) => i.en).join("; ")}`}`);
      if (input.export === "unreal") {
        const c = api.unrealMaterialCommand(doc);
        lines.push(c.ok ? `Unreal command (the plugin applies it): ${JSON.stringify({ command: c.command, args: c.args }).slice(0, 6000)}` : `Not exportable to Unreal: ${[...(c.issues ?? []).map((i) => i.en), ...(c.unsupported ?? []).map((u) => `${u.cls} ${u.id}: ${u.en}`)].slice(0, 8).join("; ")}`);
      } else if (input.export === "unity") {
        const project = d.unityProject();
        const x = api.exportShaderGraph(doc, { name });
        if (!project) lines.push("No Unity project is in use, so nothing was written.");
        else if (!x.ok || !x.text) lines.push(`Not exportable to Unity: ${[...(x.issues ?? []).map((i) => i.en), ...(x.unsupported ?? []).map((u) => `${u.cls} ${u.id}: ${u.en}`)].slice(0, 8).join("; ")}`);
        else {
          const root = resolve(project);
          const out = resolve(root, "Assets", "KesherAI", "Shaders", `${name}.shadergraph`);
          if (!out.startsWith(root + sep)) return { output: "The export path leaves the project; nothing was written.", isError: true };
          await mkdir(join(out, ".."), { recursive: true });
          // A link in the project (Assets/KesherAI pointing elsewhere) must not carry the write outside it.
          const real = await realpath(join(out, ".."));
          if (!(real + sep).startsWith((await realpath(root)) + sep)) return { output: "The export folder is a link that leaves the project; nothing was written.", isError: true };
          await writeFile(out, x.text, "utf8");
          lines.push(`Wrote Assets/KesherAI/Shaders/${name}.shadergraph (Unity imports it on focus).`);
        }
      }
      return { output: lines.join("\n") };
    },
  };
}
