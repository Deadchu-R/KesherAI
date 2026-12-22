import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { scenePreview } from "@kesher/shared";
import type { GodotBridge } from "./godot-bridge.js";
import { classDbLineage, loadClassDbCache, refreshClassDbCache } from "./godot-classdb.js";
import { captureGodotFrame, createGodotProject, formatGodotRun, runGodotScript } from "./godot-fast.js";
import { godotEditDiff } from "./scene-diff-build.js";

/** One short line while no Godot editor is connected (few tokens). */
export const GODOT_IDLE_NOTE = "Godot: godot_status says whether the editor is connected; godot_connect adds KesherAI's addon to a Godot project and opens it; godot_project_check finds broken res:// links with the editor closed.";

/** The guide while the editor is connected. */
export const GODOT_NOTE =
  "Godot (connected, KesherAI Bridge): work in the open editor. godot_tree shows the scene; godot_get reads a node's properties; godot_edit adds, sets, removes nodes and attaches scripts (each change is one Ctrl+Z in Godot; values in Godot's own form, e.g. \"Vector2(10, 20)\", \"Color(1, 0, 0, 1)\", \"res://icon.svg\"); godot_scene makes, opens or saves a scene; godot_file reads and writes project files (GDScript .gd or C# .cs, shaders, only under res://). After changes: godot_run, then godot_log for errors, godot_stop; godot_screenshot to see the editor view (godot_capture draws a scene when no editor is open). Never say something was made or works unless a tool result here shows it. C# projects: write .cs files, then the user builds with Godot's Build button (or run, which builds first).";

const MAX = 9000;
/** The ops godot_edit sends to the bridge (each is one undo step in the editor). */
/** What the bridge's `class_info` command answers (kesher_bridge.gd). */
export interface GodotClassInfo {
  class: string;
  inherits: string[];
  properties: Array<{ name: string; type: string }>;
  methods: Array<{ name: string; args: Array<{ name: string; type: string }>; returns: string }>;
  signals: string[];
}

/** Input shape for godot_node_synthesize: a node tree with validated types and property overrides. */
export interface GodotSynthesizeNode {
  /** Node name inside the scene (no slashes, no leading dots). */
  name: string;
  /** Godot class name (must be instantiable per ClassDB cache or live bridge). */
  type: string;
  /** Optional property overrides applied after creation (values in Godot's own text form). */
  properties?: Record<string, unknown>;
  /** Child nodes, recursively. */
  children?: GodotSynthesizeNode[];
}

const NODE_NAME_RE = /^[A-Za-z_][\w-]{0,63}$/;
const CLASS_NAME_RE = /^[A-Za-z_][\w]{0,63}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const godotText = (message?: string) => (he: string, en: string) => /[\u0590-\u05ff]/.test(message ?? "") ? he : en;
const TUPLE_SIZE = new Map(Object.entries({
  Vector2: 2, Vector2i: 2, Vector3: 3, Vector3i: 3, Vector4: 4, Vector4i: 4,
  Color: 4, Quaternion: 4, Transform2D: 6, Transform3D: 12,
}));
const NUMBER_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function matchesPropertyType(value: unknown, type: string): boolean {
  switch (type) {
    case "bool": return typeof value === "boolean";
    case "int": return Number.isInteger(value);
    case "float": return typeof value === "number" && Number.isFinite(value);
    case "String":
    case "StringName":
    case "NodePath": return typeof value === "string";
    case "Object": return value === null || (typeof value === "string" && value.startsWith("res://"));
    case "Dictionary": return isRecord(value);
    case "Array": return Array.isArray(value);
    case "Nil": return true;
    default: {
      if (typeof value !== "string" || !value.startsWith(`${type}(`) || !value.endsWith(")")) return false;
      const size = TUPLE_SIZE.get(type);
      if (size === undefined) return true;
      const args = value.slice(type.length + 1, -1).split(",").map((arg) => arg.trim());
      return args.length === size && args.every((arg) => NUMBER_TEXT.test(arg) && Number.isFinite(Number(arg)));
    }
  }
}

/**
 * A class's answer as short lines for the model: `name: Type` properties, `name(arg: Type) -> Type` methods, signals.
 *
 * @param r - The bridge's answer.
 * @param message - The user's message for choosing Hebrew or English labels.
 * @returns The text.
 */
export function classInfoText(r: GodotClassInfo, message?: string): string {
  const L = godotText(message);
  const ret = (t: string) => (t && t !== "Nil" ? ` -> ${t}` : "");
  const lines = [`${r.class}${r.inherits?.length ? ` < ${r.inherits.join(" < ")}` : ""}`];
  if (r.properties?.length) lines.push(`${L("מאפיינים", "Properties")}: ${r.properties.map((p) => `${p.name}: ${p.type}`).join(", ")}`);
  if (r.methods?.length) lines.push(`${L("מתודות", "Methods")}:\n${r.methods.map((m) => `${m.name}(${(m.args ?? []).map((a) => `${a.name}: ${a.type}`).join(", ")})${ret(m.returns)}`).join("\n")}`);
  if (r.signals?.length) lines.push(`${L("אותות", "Signals")}: ${r.signals.join(", ")}`);
  if (lines.length === 1) lines.push(L("אין תוצאות מתאימות.", "No members match."));
  return lines.join("\n");
}

export const GODOT_EDIT_OPS =["add", "set", "remove", "attach_script", "set_cells", "new_resource", "bake_navmesh"];

const cut = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}\n…(${s.length - MAX} more characters)` : s);

/**
 * The Godot tools for a chat.
 *
 * @param bridge - The editor link.
 * @param saveImage - Keeps a screenshot as an asset (shown in the chat).
 */
export function godotTools(bridge: GodotBridge, saveImage: (png: Buffer) => Promise<string>): AgentTool[] {
  const req = <T>(cmd: string, args: Record<string, unknown> = {}, ms?: number) => bridge.request<T>(cmd, args, ms);
  const readCache = async () => {
    if (!bridge.classDbCachePath) return undefined;
    const cache = await loadClassDbCache(bridge.classDbCachePath);
    const editor = bridge.status().editor;
    return !editor || cache?.godotVersion === editor.engine ? cache : undefined;
  };
  return [
    {
      risk: "read",
      spec: { name: "godot_status", description: "Whether a Godot editor is connected to KesherAI (project, Godot version, C# or not), and the Godot editors installed here.", inputSchema: { type: "object", properties: {} } },
      run: async () => {
        const st = bridge.status();
        const found = await bridge.findGodot();
        return {
          output: `${st.connected && st.editor ? `Connected: ${st.editor.project} · Godot ${st.editor.engine}${st.editor.csharp ? " · C#" : ""}${st.editor.projectFile ? ` · ${st.editor.projectFile}` : ""}` : "No Godot editor is connected."}\nGodot editors here: ${found.length ? found.map((g) => `${g.path}${g.csharp ? " (C#/.NET)" : ""}`).join("; ") : "none found"}`,
        };
      },
    },
    {
      risk: "write",
      spec: {
        name: "godot_connect",
        description: "Connect a Godot project: add KesherAI's addon (addons/kesher_bridge, turned on in project.godot; the project works the same without it) and open the project in the Godot editor. Use a folder with project.godot; with csharp true, the .NET editor is used.",
        inputSchema: { type: "object", properties: { project: { type: "string", description: "The project folder (with project.godot)." }, csharp: { type: "boolean" } }, required: ["project"] },
      },
      preview: async (input, ctx) => godotText(ctx?.lastUser)(`התקנת תוסף KesherAI Bridge ופתיחת ${String(input.project)} ב-Godot.`, `Add the KesherAI Bridge addon to ${String(input.project)} and open it in Godot.`),
      run: async (input, ctx) => {
        const dir = String(input.project ?? "").replace(/[\\/]project\.godot$/i, "");
        await bridge.connectProject(dir);
        const editors = await bridge.findGodot();
        const ed = editors.find((g) => g.csharp === (input.csharp === true)) ?? editors[0];
        if (!ed) return { output: "The addon is in the project. No Godot editor was found here: tell the user to open the project in Godot (Godot 4.2 or newer)." };
        if (!existsSync(ed.path)) return { output: "The addon is in the project; the Godot editor file is missing." };
        const child = spawn(ed.path, ["--editor", "--path", dir], { cwd: dirname(ed.path), detached: true, stdio: "ignore", windowsHide: false });
        child.unref();
        const L = godotText(ctx?.lastUser);
        const version = `${ed.version}${ed.csharp ? " (.NET)" : ""}`;
        const opening = L(`התוסף הותקן ו-Godot ${version} פותח את הפרויקט. בדוק את החיבור עם godot_status.`, `The addon is in the project and Godot ${version} is opening it. Check the connection with godot_status.`);
        if (!bridge.classDbCachePath) return { output: opening };
        const cacheStatus = await refreshClassDbCache(ed.path, bridge.classDbCachePath).then(
          () => "",
          () => L(" מטמון ClassDB לא התרענן. אפשר לקרוא מהעורך אחרי שיתחבר.", " The ClassDB cache could not be refreshed. Class information is available from the editor once it connects."),
        );
        return { output: opening + cacheStatus };
      },
    },
    {
      risk: "write",
      spec: {
        name: "godot_new_project",
        description: "Make a NEW Godot 4 project (project.godot, .gitignore) in an empty folder and import it headless, no editor window, so scripts with class_name work at once. Then godot_connect to open it.",
        inputSchema: { type: "object", properties: { folder: { type: "string", description: "Absolute folder; must not hold a project yet." }, name: { type: "string" } }, required: ["folder"] },
      },
      preview: async (input) => `Make a Godot project in ${String(input.folder)} and import it headless.`,
      run: async (input) => {
        const exe = (await bridge.findGodot()).find((g) => !g.csharp)?.path;
        if (!exe) return { output: "No Godot 4 editor was found here: tell the user to install Godot 4.3 or newer. Do not install it yourself.", isError: true };
        const folder = String(input.folder ?? "");
        const r = await createGodotProject(exe, folder, String(input.name ?? "") || "KesherGame").catch((e: Error) => e);
        if (r instanceof Error) return { output: r.message, isError: true };
        return { output: `${r.ok ? `Made ${folder} and imported it.` : "The project was made but the import reported problems:"}\n${formatGodotRun(r)}`, ...(r.ok ? {} : { isError: true }) };
      },
    },
    {
      risk: "exec",
      spec: {
        name: "godot_run_script",
        description: "Run a GDScript (extends SceneTree or MainLoop) in a project headless, or only check its syntax (check_only). Returns the errors with file and line, also when Godot exits with 0. Works with the editor closed.",
        inputSchema: { type: "object", properties: { project: { type: "string" }, script: { type: "string", description: "res://….gd" }, check_only: { type: "boolean" } }, required: ["project", "script"] },
      },
      preview: async (input) => `${input.check_only ? "Check" : "Run"} ${String(input.script)} headless in ${String(input.project)}.`,
      run: async (input) => {
        const exe = (await bridge.findGodot()).find((g) => !g.csharp)?.path;
        if (!exe) return { output: "No Godot 4 editor was found here.", isError: true };
        const r = await runGodotScript(exe, String(input.project ?? "").replace(/[\\/]project\.godot$/i, ""), String(input.script ?? ""), { checkOnly: input.check_only === true }).catch((e: Error) => e);
        if (r instanceof Error) return { output: r.message, isError: true };
        return { output: cut(formatGodotRun(r)), ...(r.ok ? {} : { isError: true }) };
      },
    },
    {
      risk: "read",
      spec: { name: "godot_tree", description: "The open scene's node tree (names, types, attached scripts).", inputSchema: { type: "object", properties: { depth: { type: "number", description: "Default 6." } } } },
      run: async (input) => ({ output: cut(JSON.stringify(await req("tree", { depth: Number(input.depth ?? 6) || 6 }))) }),
    },
    {
      risk: "read",
      spec: { name: "godot_get", description: "A node's editable properties and their values (path relative to the scene root; empty for the root).", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
      run: async (input) => ({ output: cut(JSON.stringify(await req("get", { path: String(input.path ?? "") }))) }),
    },
    {
      risk: "read",
      spec: {
        name: "godot_class_info",
        description: "Look up one Godot class from the ClassDB cache or the connected editor: its parents, editor properties, methods, and signals. filter narrows by name; inherited true adds the parents' members.",
        inputSchema: { type: "object", properties: { class: { type: "string", description: "e.g. CharacterBody3D" }, filter: { type: "string" }, inherited: { type: "boolean" } }, required: ["class"] },
      },
      run: async (input, ctx) => {
        const cls = String(input.class ?? "").trim();
        const L = godotText(ctx?.lastUser);
        if (!CLASS_NAME_RE.test(cls)) return { output: L("יש להזין שם מחלקת Godot, למשל CharacterBody3D.", "A Godot class name, e.g. CharacterBody3D."), isError: true };
        const filter = String(input.filter ?? "").slice(0, 60);
        const cache = await readCache();
        const lineage = cache ? classDbLineage(cache, cls) : [];
        const cachedInfo = () => {
          const members = input.inherited === true ? lineage : lineage.slice(0, 1);
          const needle = filter.toLowerCase();
          const matches = (name: string) => name.toLowerCase().includes(needle);
          return { output: cut(classInfoText({
            class: cls,
            inherits: lineage.slice(1).map((c) => c.name),
            properties: members.flatMap((c) => c.properties).filter((p) => matches(p.name)),
            methods: members.flatMap((c) => c.methods).filter((m) => matches(m.name)),
            signals: members.flatMap((c) => c.signals).filter(matches),
          }, ctx?.lastUser)) };
        };
        if (lineage.length && !bridge.status().connected) return cachedInfo();
        try {
          const r = await req<GodotClassInfo>("class_info", { class: cls, filter, inherited: input.inherited === true });
          return { output: cut(classInfoText(r, ctx?.lastUser)) };
        } catch (e) {
          if (lineage.length) return cachedInfo();
          const msg = e instanceof Error ? e.message : String(e);
          // An addon from before 0.1.4 does not know the command: godot_connect writes the new one.
          return { output: /Unknown command/.test(msg) ? L("יש להריץ godot_connect שוב כדי לעדכן את התוסף, ואז לנסות מחדש.", "The project's KesherAI addon is older than this tool: run godot_connect on the project again to update it, then retry.") : msg, isError: true };
        }
      },
    },
    {
      risk: "write",
      spec: {
        name: "godot_edit",
        description: "Change the open scene, one undo step per change. ops: [{op:\"add\", parent, type (a node class or res://scene.tscn), name} | {op:\"set\", path, property, value} | {op:\"remove\", path} | {op:\"attach_script\", path, script:\"res://…\"} | {op:\"set_cells\", path (a GridMap), cells:[[x,y,z,item,orientation?]], item -1 clears} | {op:\"new_resource\", path, property, type (e.g. ParticleProcessMaterial), props?} | {op:\"bake_navmesh\", path (NavigationRegion2D/3D)}]. Then godot_scene save.",
        inputSchema: { type: "object", properties: { ops: { type: "array", items: { type: "object" } } }, required: ["ops"] },
      },
      preview: async (input) => {
        const ops = Array.isArray(input.ops) ? (input.ops as Array<Record<string, unknown>>).slice(0, 50) : [];
        // The values the "set" ops replace, read from the editor (at most 10 nodes; a node it cannot read shows only the new value).
        const paths = [...new Set(ops.filter((o) => o.op === "set" || o.op === "attach_script").map((o) => String(o.path ?? "")))].slice(0, 10);
        const current: Record<string, Record<string, unknown> | undefined> = {};
        for (const path of paths) current[path] = await req<{ properties?: Record<string, unknown> }>("get", { path }, 5000).then((r) => r.properties, () => undefined);
        return scenePreview(godotEditDiff(ops, current));
      },
      run: async (input) => {
        const ops = Array.isArray(input.ops) ? (input.ops as Array<Record<string, unknown>>).slice(0, 50) : [];
        const lines: string[] = [];
        for (const o of ops) {
          const op = String(o.op ?? "");
          if (!GODOT_EDIT_OPS.includes(op)) {
            lines.push(`✗ ${op}: unknown op`);
            continue;
          }
          const { op: _op, ...args } = o;
          lines.push(await req(op, args).then((r) => `✓ ${op} ${JSON.stringify(r)}`, (e: Error) => `✗ ${op}: ${e.message}`));
        }
        return { output: cut(lines.join("\n") || "No ops.") };
      },
    },
    {
      risk: "write",
      spec: { name: "godot_scene", description: "action new (scene res://….tscn, root type), open (scene) or save (the open scene).", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["new", "open", "save"] }, scene: { type: "string" }, root: { type: "string" } }, required: ["action"] } },
      run: async (input) => {
        const a = String(input.action);
        const r = a === "new" ? await req("new_scene", { scene: input.scene, root: input.root ?? "Node2D" }) : a === "open" ? await req("open", { scene: input.scene }) : await req("save");
        return { output: `${a}: ${JSON.stringify(r)}` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "godot_file",
        description: "Read, write or list project files under res:// (GDScript .gd, C# .cs, shaders, scenes). action read (file), write (file, text: the whole file), list.",
        inputSchema: { type: "object", properties: { action: { type: "string", enum: ["read", "write", "list"] }, file: { type: "string" }, text: { type: "string" } }, required: ["action"] },
      },
      preview: async (input) => (input.action === "write" ? `Write ${String(input.file)}:\n${String(input.text ?? "").slice(0, 3000)}` : `${String(input.action)} ${String(input.file ?? "")}`),
      run: async (input) => {
        const a = String(input.action);
        if (a === "list") return { output: cut(((await req<{ files: string[] }>("files")).files ?? []).join("\n")) };
        if (a === "read") return { output: cut((await req<{ text: string }>("read", { file: input.file })).text) };
        await req("write", { file: input.file, text: String(input.text ?? "") });
        return { output: `Wrote ${String(input.file)}.` };
      },
    },
    {
      risk: "write",
      spec: { name: "godot_run", description: "Run the game from the editor: the main scene, the open scene (current true) or a scene (res://…).", inputSchema: { type: "object", properties: { current: { type: "boolean" }, scene: { type: "string" } } } },
      run: async (input) => {
        await req("run", { ...(input.current ? { current: true } : {}), ...(input.scene ? { scene: input.scene } : {}) });
        return { output: "Running. Read godot_log after a few seconds, then godot_stop." };
      },
    },
    {
      risk: "safe",
      spec: { name: "godot_stop", description: "Stop the running game.", inputSchema: { type: "object", properties: {} } },
      run: async () => ({ output: `Stopped: ${JSON.stringify(await req("stop"))}` }),
    },
    {
      risk: "read",
      spec: { name: "godot_log", description: "The end of the game's log (errors and print output of the last run).", inputSchema: { type: "object", properties: {} } },
      run: async () => ({ output: cut((await req<{ text: string }>("log")).text || "(empty)") }),
    },
    {
      risk: "exec",
      spec: {
        name: "godot_capture",
        description: "A picture of a scene (res://….tscn) with NO editor open: Godot draws it in a window for a moment and quits. Use godot_screenshot instead when the editor is connected. The picture is shown in the chat (also on the phone).",
        inputSchema: { type: "object", properties: { project: { type: "string" }, scene: { type: "string", description: "res://….tscn" } }, required: ["project", "scene"] },
      },
      preview: async (input) => `Draw ${String(input.scene)} once in ${String(input.project)} (a Godot window opens briefly).`,
      run: async (input) => {
        const exe = (await bridge.findGodot()).find((g) => !g.csharp)?.path;
        if (!exe) return { output: "No Godot 4 editor was found here.", isError: true };
        const tmp = await mkdtemp(join(tmpdir(), "kesher-godot-shot-"));
        try {
          const r = await captureGodotFrame(exe, String(input.project ?? "").replace(/[\\/]project\.godot$/i, ""), String(input.scene ?? ""), join(tmp, "shot.png")).catch((e: Error) => e);
          if (r instanceof Error) return { output: r.message, isError: true };
          if (!r.png) return { output: cut(`Godot wrote no picture.\n${formatGodotRun(r.run)}`), isError: true };
          const id = await saveImage(await readFile(r.png));
          return { output: `The scene's picture is shown to the user.${r.ok ? "" : `\n${formatGodotRun(r.run)}`}`, assetIds: [id] };
        } finally {
          await rm(tmp, { recursive: true, force: true });
        }
      },
    },
    {
            risk: "read",
            spec: { name: "godot_screenshot", description: "A picture of the editor's 2D or 3D view, shown in the chat.", inputSchema: { type: "object", properties: { view: { type: "string", enum: ["2d", "3d"] } } } },
            run: async (input) => {
              const r = await req<{ png: string }>("screenshot", { view: input.view === "3d" ? "3d" : "2d" }, 20_000);
              const id = await saveImage(Buffer.from(r.png, "base64"));
              return { output: "The editor view is shown to the user.", assetIds: [id] };
            },
          },
          {
            risk: "write",
            spec: {
              name: "godot_node_synthesize",
              description: "Build a node tree in the open scene from a validated JSON plan: each node has a name, an instantiable Godot class (checked against the ClassDB cache when available, otherwise the live bridge), optional property overrides in Godot's own text form, and children. Returns the godot_edit ops that would create it so you can review before applying.",
              inputSchema: {
                type: "object",
                properties: {
                  parent: { type: "string", description: "Scene path where the root of this subtree will be added (empty for the scene root)." },
                  nodes: {
                    type: "array", minItems: 1, maxItems: 100,
                    items: {
                      type: "object", required: ["name", "type"], additionalProperties: false,
                      properties: {
                        name: { type: "string", pattern: NODE_NAME_RE.source },
                        type: { type: "string", pattern: CLASS_NAME_RE.source },
                        properties: { type: "object" },
                        children: { type: "array", items: { type: "object" } },
                      },
                    },
                    description: "Root nodes of the subtree. Children use the same shape as root nodes.",
                  },
                  apply: { type: "boolean", description: "When true, also sends the ops to godot_edit (one undo step per node). Default false (preview only)." },
                },
                required: ["nodes"],
              },
            },
            preview: async (input, ctx) => {
              const nodes = Array.isArray(input.nodes) ? (input.nodes as GodotSynthesizeNode[]) : [];
              const L = godotText(ctx?.lastUser);
              const parent = typeof input.parent === "string" && input.parent ? input.parent : L("שורש הסצנה", "scene root");
              return L(`${input.apply === true ? "יצירה בסצנה" : "תצוגה מקדימה"} של ${nodes.length} צמתים תחת ${parent}.`, `${input.apply === true ? "Create" : "Preview"} ${nodes.length} root node(s) under ${parent}.`);
            },
            run: async (input, ctx) => {
              const L = godotText(ctx?.lastUser);
              const fail = (output: string) => ({ output, isError: true as const });
              if (!Array.isArray(input.nodes) || !input.nodes.length) return fail(L("יש לספק צמתים.", "No nodes provided."));
              if ((input.parent !== undefined && typeof input.parent !== "string") || (input.apply !== undefined && typeof input.apply !== "boolean")) {
                return fail(L("נתיב ההורה חייב להיות טקסט, ו-apply חייב להיות ערך בוליאני.", "parent must be a string and apply must be a boolean."));
              }
              const parent = input.parent ?? "";
              const plan: Array<{ name: string; type: string; parent: string; path: string; properties: Record<string, unknown> }> = [];
              const walk = (nodes: unknown[], parentPath: string, depth: number): string | undefined => {
                if (depth > 16 || plan.length + nodes.length > 100) return L("המגבלה היא 100 צמתים בעומק 16.", "Use at most 100 nodes and 16 levels.");
                const names = new Set<string>();
                for (const n of nodes) {
                  if (plan.length >= 100) return L("המגבלה היא 100 צמתים.", "Use at most 100 nodes.");
                  if (!isRecord(n)) return L("כל צומת חייב להיות אובייקט.", "Each node must be an object.");
                  const { name, type, properties = {}, children = [] } = n;
                  if (typeof name !== "string" || !NODE_NAME_RE.test(name) || names.has(name)) {
                    return L("שם צומת לא תקין או כפול.", "Invalid node name or duplicate sibling.");
                  }
                  if (typeof type !== "string" || !CLASS_NAME_RE.test(type)) return L(`שם מחלקה לא תקין עבור ${name}.`, `Invalid class name for ${name}.`);
                  if (!isRecord(properties) || !Array.isArray(children) || Object.keys(n).some((k) => !["name", "type", "properties", "children"].includes(k))) {
                    return L(`${name} מצפה לאובייקט properties ולמערך children.`, `${name} expects an optional properties object and children array.`);
                  }
                  names.add(name);
                  const path = parentPath ? `${parentPath}/${name}` : name;
                  plan.push({ name, type, parent: parentPath, path, properties });
                  if (children.length) {
                    const error = walk(children, path, depth + 1);
                    if (error) return error;
                  }
                }
              };
              const error = walk(input.nodes, parent, 1);
              if (error) return fail(error);

              const cache = await readCache();
              const schemas = new Map<string, Map<string, string>>();
              for (const { type } of plan) {
                if (schemas.has(type)) continue;
                const lineage = cache ? classDbLineage(cache, type) : [];
                const entry = lineage[0];
                try {
                  if (entry) {
                    if (!entry.instantiable || !lineage.some((c) => c.name === "Node")) {
                      return fail(L(`יש להשתמש במחלקת צומת שאפשר ליצור במקום ${type}.`, `Use an instantiable Node class instead of ${type}.`));
                    }
                    schemas.set(type, new Map(lineage.reverse().flatMap((c) => c.properties.map((p) => [p.name, p.type]))));
                  } else {
                    const info = await req<GodotClassInfo>("class_info", { class: type, inherited: true });
                    if (info.class !== type || (type !== "Node" && !info.inherits.includes("Node"))) {
                      return fail(L(`${type} אינה מחלקת צומת.`, `${type} is not a Node class.`));
                    }
                    schemas.set(type, new Map(info.properties.map((p) => [p.name, p.type])));
                  }
                } catch (e) {
                  return fail(L(`לא ניתן לאמת את ${type}. בדוק את שם המחלקה ואת החיבור לעורך Godot.`, `Could not validate ${type}: ${(e as Error).message}`));
                }
              }
              for (const { type, path, properties } of plan) {
                for (const [property, value] of Object.entries(properties)) {
                  const expected = schemas.get(type)?.get(property);
                  if (!expected || !matchesPropertyType(value, expected)) {
                    return fail(L(`מאפיין או ערך לא תקין: ${path}.${property} (${expected ?? type}).`, `Invalid editor property or value: ${path}.${property} (${expected ?? type}).`));
                  }
                }
              }
              if (input.apply !== true) {
                const ops = plan.flatMap((n) => [
                  { op: "add", parent: n.parent, type: n.type, name: n.name },
                  ...Object.entries(n.properties).map(([property, value]) => ({ op: "set", path: n.path, property, value })),
                ]);
                return { output: cut(L(`תצוגה מקדימה (${ops.length} פעולות)\n${JSON.stringify(ops, null, 2)}\n\nכדי ליצור את הצמתים, העבר apply:true.`, `Preview (${ops.length} ops)\n${JSON.stringify(ops, null, 2)}\n\nPass apply:true to create them.`)) };
              }
              const actualPaths = new Map<string, string>();
              const lines: string[] = [];
              for (const n of plan) {
                try {
                  const added = await req<{ path: string }>("add", { parent: actualPaths.get(n.parent) ?? n.parent, type: n.type, name: n.name });
                  actualPaths.set(n.path, added.path);
                  lines.push(`✓ add ${added.path}`);
                  for (const [property, value] of Object.entries(n.properties)) {
                    await req("set", { path: added.path, property, value });
                    lines.push(`✓ set ${added.path}.${property}`);
                  }
                } catch (e) {
                  const message = L(`השינויים נעצרו ב-${n.path}. אפשר לבטל פעולות קודמות בעורך.`, `Stopped at ${n.path}: ${(e as Error).message}. Earlier changes are undoable in Godot.`);
                  return fail(cut([message, ...lines].join("\n")));
                }
              }
              return { output: cut(lines.join("\n")) };
            },
          },
        ];
      }
