/**
 * TO-01 (docs/RUST_SPLIT.md): the tool specs and prompt lines no setting of `tool-lists.jsonl` offers: the image
 * engine and the picture editor's tools, the 3D editor's tools, textures, the video-off line, UEFN, a group's
 * `ask_member`, Unreal project and installed-engine tools, the long Unity guide, an idle Godot, the target phones and
 * a connector with toolsets. Same stand-ins as `tool-lists.ts`; no tool is run and no model or service is called.
 *
 * Writes `tool-specs-rest.jsonl`; `packages/core/src/tool-specs-rest.scenarios.test.ts` holds it to the TypeScript.
 * The first line (`specs`) holds each distinct tool once; then one line per setting: `set` says what is there (what a
 * port must be given), then the tool names in order and the lines.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/tool-specs-rest.ts`.
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeGolden } from "../golden.mjs";
import { home, keyOf, manager, specs, tool, type Chat, type Obj } from "./tool-manager.js";

const { chosenPhones, phoneNote } = await import("../../../packages/core/src/phones.js");

interface Set {
  /** "builtin": the built-in image engine with no active model; otherwise the active image model. */
  imageEngine?: string;
  /** The picture editor plugin's modules that are there. */
  pictureEditor?: string[];
  /** The 3D editor plugin's modules that are there. */
  editor3d?: string[];
  videoEngine?: boolean;
  flows?: boolean;
  comfyGraph?: boolean;
  partsOff?: string[];
  uefn?: boolean;
  members?: { name: string; instructions?: string }[];
  unityProject?: boolean;
  /** The Unity project is this chat's folder. */
  unityInChat?: boolean;
  unrealProject?: boolean;
  unrealEngines?: boolean;
  /** The Unreal bridge: whether its editor is connected. */
  unrealBridge?: boolean;
  godotInstalled?: boolean;
  godotConnected?: boolean;
  phones?: string[];
  /** A connector's tool, by name. */
  mcpTool?: string;
}

const UNITY = "/example/MadeUpGame";
const PICTURE = ["texture-denoise", "layer-styles", "retouch", "liquify", "export-presets", "refine", "effects"];
const MODEL = ["material-doc", "skin", "subdivide", "origin", "uv-project", "uv-unwrap", "mesh-clean", "lod", "solidify", "collision"];

const cases: Obj[] = [];
async function list(why: string, set: Set, o: { kind?: "chat" | "code"; noId?: boolean; chat?: Partial<Chat> } = {}): Promise<void> {
  const chat: Chat | undefined = o.noId ? undefined : { kind: o.kind ?? "chat", ...(set.unityInChat ? { workspace: UNITY } : {}), ...o.chat };
  const has = (plugin: string, file: string) => (plugin === "image-editor" ? set.pictureEditor : set.editor3d)?.includes(file.replace(/^ui\/|\.js$/g, ""));
  const parts: Obj = {
    registry: {
      list: () => [],
      permitted: () => true,
      listAllModels: async () => ({ models: [], errors: [] }),
      resolve: (id: string) => {
        if (id !== set.imageEngine) throw new Error("no model");
        return { provider: { location: "local", generateImage: async () => [] }, providerModelId: "image" };
      },
      awayReason: () => undefined,
    },
    plugins: { tools: new Map(), hooks: {}, fileOf: (plugin: string, file: string) => (has(plugin, file) ? `/made-up/${plugin}/${file}` : undefined), agents: () => [] },
    ...(set.imageEngine === "builtin" ? { ensureImageModel: async () => ({}) } : {}),
    ...(set.videoEngine ? { video: { ensure: async () => ({}), generate: async () => undefined } } : {}),
    ...(set.flows ? { flows: { state: () => ({ ready: true, downloading: false, missingGb: 0, installed: true, allowed: true }) } } : {}),
    ...(set.comfyGraph ? { comfyGraph: {} } : {}),
    ...(set.unityProject ? { unity: { cliKnown: () => true, activeProject: UNITY, hasProject: () => false } } : {}),
    ...(set.unrealBridge === undefined ? {} : { unreal: { available: true, connected: set.unrealBridge, knownProjectFile: undefined } }),
    ...(set.godotInstalled || set.godotConnected ? { godot: { installed: !!set.godotInstalled, connected: !!set.godotConnected, status: () => ({ connected: !!set.godotConnected }) } } : {}),
    ...(set.mcpTool ? { mcpTools: () => [tool(set.mcpTool!)] } : {}),
    ...(set.members ? { personas: { get: (id: string) => set.members![Number(id)], now: () => [] } } : {}),
  };
  const config: Obj = {
    ...(set.imageEngine && set.imageEngine !== "builtin" ? { activeModels: { image: set.imageEngine } } : {}),
    ...(set.partsOff ? { parts: Object.fromEntries(set.partsOff.map((p) => [p, false])) } : {}),
    ...(set.phones ? { phones: { targets: set.phones, custom: [] } } : {}),
  };
  const m = manager(parts, config, chat);
  const inside = m as unknown as { unrealState: { project?: string }; unrealEngines: boolean; groupCache: Map<string, string[]> };
  if (set.unrealProject) inside.unrealState.project = "/example/MadeUpUnreal";
  inside.unrealEngines = !!set.unrealEngines;
  if (set.members) inside.groupCache.set("chat-1", set.members.map((_, i) => String(i)));
  const uefn = join(home, "Documents", "Fortnite Projects");
  if (set.uefn) await mkdir(uefn, { recursive: true });
  const r = m.toolsFor(chat?.kind ?? o.kind ?? "chat", chat ? "chat-1" : undefined);
  if (set.uefn) await rm(uefn, { recursive: true, force: true });
  const line = set.phones ? phoneNote(chosenPhones(set.phones, [])) : "";
  cases.push({ why, ...(chat ? { chat } : {}), set: { ...set, ...(line ? { phonesLine: line } : {}) }, tools: r.tools.map(keyOf), notes: r.notes });
}

await list("the built-in image engine, no model yet", { imageEngine: "builtin" });
await list("an active image model", { imageEngine: "local/image" });
await list("an active image model in a code chat", { imageEngine: "local/image" }, { kind: "code" });
await list("an image model with pictures switched off", { imageEngine: "local/image", partsOff: ["images"] });
await list("the picture editor's tools", { imageEngine: "local/image", pictureEditor: PICTURE });
await list("the picture editor's tools without an image model", { pictureEditor: PICTURE });
await list("some picture editor modules", { pictureEditor: ["retouch", "effects"] });
await list("the 3D editor's tools", { editor3d: MODEL });
await list("the 3D editor's material graph alone", { editor3d: ["material-doc"] });
await list("3D editor modules without the skin reader", { editor3d: ["subdivide", "lod"] });
await list("video switched off", { videoEngine: true, partsOff: ["video"] });
await list("an image model, video and ComfyUI", { imageEngine: "local/image", videoEngine: true, flows: true, comfyGraph: true });
await list("an image model with ComfyUI switched off", { imageEngine: "local/image", flows: true, comfyGraph: true, partsOff: ["nodes"] });
await list("UEFN is there", { uefn: true });
await list("a group of assistants", { members: [{ name: "Example coder", instructions: "Writes code.\n  Checks it too." }, { name: "Example writer" }, { name: "כותבת לדוגמה", instructions: "כותבת תשובות ארוכות ומפורטות. ".repeat(8) }] });
await list("an Unreal project", { unrealProject: true });
await list("an Unreal project with its editor connected", { unrealProject: true, unrealBridge: true, unrealEngines: true }, { kind: "code" });
await list("an Unreal project with its editor closed", { unrealProject: true, unrealBridge: false });
await list("Unreal Engine installed, no project", { unrealEngines: true });
await list("an installed Unreal with a connected editor, no project", { unrealEngines: true, unrealBridge: true });
await list("the long Unity guide", { unityProject: true, unityInChat: true }, { kind: "code" });
await list("the long Unity guide with no chat", { unityProject: true, unityInChat: true }, { noId: true });
await list("an installed Godot that is not connected", { godotInstalled: true });
await list("an installed and connected Godot", { godotInstalled: true, godotConnected: true });
await list("target phones with a Unity project", { unityProject: true, phones: ["oneplus-13", "samsung-s24"] });
await list("target phones with an Unreal project", { unrealProject: true, phones: ["oneplus-nord-4"] });
await list("target phones with no game project", { phones: ["oneplus-13"] });
await list("a connector with toolsets", { mcpTool: "mcp_example_list_toolsets" });
await list("everything at once", { imageEngine: "local/image", pictureEditor: PICTURE, editor3d: MODEL, videoEngine: true, flows: true, comfyGraph: true, uefn: true, unityProject: true, unityInChat: true, unrealProject: true, unrealBridge: true, godotInstalled: true, phones: ["oneplus-12"], mcpTool: "mcp_example_describe_toolset" }, { kind: "code" });
await list("a Telegram chat with the image engine and Godot", { imageEngine: "local/image", godotConnected: true }, { chat: { source: "telegram" } });
await list("the 3D and material groups switched off", { editor3d: MODEL, comfyGraph: true, imageEngine: "local/image", uefn: true }, { chat: { toolsOff: ["3d", "images", "unreal"] } });

writeGolden("tool-specs-rest", [{ part: "specs", specs: Object.fromEntries(specs) }, ...cases]);
await rm(home, { recursive: true, force: true });
process.exit(0);
