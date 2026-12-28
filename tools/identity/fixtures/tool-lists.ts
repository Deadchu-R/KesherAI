/**
 * TO1.1 (docs/RUST_TASKS.md): a recording of the tools a chat gets (names, order, risk, descriptions and argument
 * schemas) and of the lines the system prompt gets with them, per setting, as the TypeScript does it today. The
 * conversation manager is built with made-up stand-ins for every part, in a throwaway home folder and as if on Linux;
 * no tool is run and no model or service is called.
 *
 * Writes `tool-lists.jsonl`; `packages/core/src/tool-lists.scenarios.test.ts` holds it to the TypeScript. The first
 * line (`specs`) holds each distinct tool once; then one line per setting with the names in order (a tool whose
 * description or schema differs there is named `name#2`…). After a tool is added or changed on purpose, regenerate.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/tool-lists.ts`.
 *
 * Host calls (what a port of this part must be given; `ConversationDeps` and the chat's summary):
 * - Config: active models, parts switched off, engine agents, saving settings.
 * - The chat: kind, source (guest, telegram), project folder, tools switched off, incognito.
 * - Per part, whether it is there and its own tools: computer, browser pane, connectors (MCP), plugins, skills, memory,
 *   past chats, travel, reader, usage, disk, timers, canvas, background commands, task board, task chat, quick ask,
 *   unity, unreal, godot, comfy flows, video, the other computers (devices), faults and doctor state, reports.
 * - The platform and the home folder (Fortnite projects).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "../../../packages/agent/src/index.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const home = await mkdtemp(join(tmpdir(), "tool-lists-"));
Object.assign(process.env, { HOME: home, USERPROFILE: home });
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
// The same answers on every computer: set before the modules read it.
Object.defineProperty(process, "platform", { get: () => "linux", configurable: true });
const { ConversationManager } = await import("../../../packages/core/src/conversations.js");
const { KesherConfigSchema } = await import("../../../packages/core/src/config.js");

const tool = (name: string, risk: AgentTool["risk"] = "read"): AgentTool => ({ risk, spec: { name, description: `made-up ${name}`, inputSchema: { type: "object", properties: {} } }, run: async () => ({ output: "" }) });

interface Chat {
  kind: "chat" | "code";
  source?: string;
  projectId?: string;
  workspace?: string;
  toolsOff?: string[];
  incognito?: boolean;
  modelId?: string;
}

/** One manager over stand-ins; `parts` are the optional dependencies, `config` the settings changed from the defaults. */
function manager(parts: Obj = {}, config: Obj = {}, chat?: Chat) {
  const devices = (parts.devices as boolean) ? [{ provider: { id: "device-example", name: "Example PC (your computer)" } }] : [];
  const deps = {
    registry: {
      list: () => devices,
      permitted: () => true,
      listAllModels: async () => ({ models: [], errors: [] }),
      resolve: () => {
        throw new Error("no model");
      },
      awayReason: () => undefined,
    },
    library: { summary: () => (chat ? { id: "chat-1", title: "Example", ...chat } : undefined), getProject: () => ({ workspace: chat?.workspace }) },
    assets: { save: async () => ({ id: "asset-1" }), get: async () => undefined },
    plugins: { tools: new Map(), hooks: {}, fileOf: () => undefined, agents: () => [] },
    config: { ...KesherConfigSchema.parse({}), ...config },
    outputsDir: join(home, "outputs"),
    ...parts,
  };
  const m = new ConversationManager(deps as never) as unknown as { toolsFor(kind: string, id?: string): { tools: AgentTool[]; notes: string[] }; guestTurns: Map<string, { name: string; tools: boolean }> };
  return m;
}

const specs = new Map<string, Obj>();
const variants = new Map<string, string[]>();
/** The tool's entry in `specs`: its name, or `name#n` when the same name reads differently elsewhere. */
function keyOf(t: AgentTool): string {
  const spec = { risk: t.risk, description: t.spec.description, inputSchema: t.spec.inputSchema };
  const text = JSON.stringify(spec);
  const seen = variants.get(t.spec.name) ?? [];
  let n = seen.indexOf(text);
  if (n < 0) {
    n = seen.push(text) - 1;
    variants.set(t.spec.name, seen);
    specs.set(n ? `${t.spec.name}#${n + 1}` : t.spec.name, spec);
  }
  return n ? `${t.spec.name}#${n + 1}` : t.spec.name;
}

const cases: Obj[] = [];
function list(why: string, o: { parts?: Obj; config?: Obj; chat?: Chat; kind?: "chat" | "code"; noId?: boolean; guest?: { name: string; tools: boolean } } = {}): void {
  const chat = o.noId ? undefined : (o.chat ?? { kind: o.kind ?? "chat" });
  const m = manager(o.parts, o.config, chat);
  if (o.guest) m.guestTurns.set("chat-1", o.guest);
  const r = m.toolsFor(chat?.kind ?? o.kind ?? "chat", chat ? "chat-1" : undefined);
  const flags = Object.fromEntries(Object.entries(o.parts ?? {}).map(([k, v]) => [k, typeof v === "boolean" ? v : true]));
  cases.push({ why, ...(chat ? { chat } : {}), parts: flags, ...(o.config ? { config: o.config } : {}), ...(o.guest ? { guest: o.guest } : {}), tools: r.tools.map(keyOf), notes: r.notes });
}

const models = { activeModels: { chat: "local/chat", image: "local/image", video: "local/video", music: "local/music", model3d: "local/3d", stt: "local/stt", tts: "local/tts" } };
const unreal = (connected: boolean) => ({ available: true, connected, knownProjectFile: undefined });
const unity = (activeProject?: string) => ({ cliKnown: () => true, ...(activeProject ? { activeProject } : {}), hasProject: () => false });
const provider = (...names: string[]) => () => names.map((n) => tool(n));

list("a tool list with no chat (exposure to other apps): chat", { noId: true });
list("a tool list with no chat: code", { noId: true, kind: "code" });
list("a plain chat");
list("a code chat", { kind: "code" });
list("settings can be saved", { parts: { saveConfig: () => undefined } });
list("engine agents off", { config: { engineAgents: "off" } });
list("every media model chosen", { config: models });
list("media models with pictures and video switched off", { config: { ...models, parts: { images: false, video: false } } });
list("video, flows and a picture graph", { config: models, parts: { video: { ensure: async () => ({}), generate: async () => undefined }, flows: { state: () => ({ ready: true, downloading: false, missingGb: 0, installed: true, allowed: true }) }, comfyGraph: {} } });
list("how the app looks can be changed", { parts: { look: { get: () => ({}), set: async () => undefined, undo: async () => false } } });
const connected: Obj = {
  computerTools: provider("computer_screenshot", "computer_batch"),
  mcpTools: provider("mcp_example_search"),
  memoryTools: provider("remember"),
  pastChatTools: provider("search_chats"),
  travelTools: provider("travel_search"),
  readerTools: provider("research_reader"),
  usageTools: provider("provider_usage"),
  diskTools: provider("disk_report"),
  timerTools: provider("set_timer"),
  canvasTools: provider("canvas"),
  quickChatTools: provider("quick_ask", "quick_large"),
  plugins: { tools: new Map([["example_plugin_tool", { name: "example_plugin_tool", description: "made-up", inputSchema: { type: "object" }, pluginId: "example" }]]), hooks: {}, fileOf: () => undefined, agents: () => [] },
};
list("every connected part", { parts: connected });
list("every connected part, code", { parts: connected, kind: "code" });
list("tools switched off in the + menu", { parts: connected, chat: { kind: "chat", toolsOff: ["computer", "mcp:example", "travel", "images"] }, config: models });
list("an incognito chat", { parts: connected, chat: { kind: "chat", incognito: true } });
list("a chat written from Telegram", { parts: connected, chat: { kind: "chat", source: "telegram" } });
list("a guest's chat", { parts: connected, chat: { kind: "chat", source: "guest" } });
list("a guest's chat in a shared project", { parts: connected, chat: { kind: "code", source: "guest", projectId: "p1", workspace: "/example/project" } });
list("a guest's turn without tools", { parts: connected, guest: { name: "Example guest", tools: false } });
list("a guest's turn that may ask for tools", { parts: connected, guest: { name: "Example guest", tools: true } });
list("background commands", { kind: "code", parts: { background: { tools: provider("command_output", "command_stop"), wrap: (_c: string, t: AgentTool) => (t.spec.name === "run_command" ? { ...t, spec: { ...t.spec, description: `${t.spec.description} (background)` } } : t), forget: async () => undefined } } });
list("a task board: code", { kind: "code", parts: { board: {} } });
list("a task board: chat", { parts: { board: {} } });
list("the task chat's desk", { parts: { taskChat: async () => ({}) } });
list("skills", { parts: { skills: { count: 2, tool: () => tool("use_skill"), now: () => [] } } });
list("no skills yet", { parts: { skills: { count: 0, tool: () => tool("use_skill"), now: () => [] } } });
list("other computers connected", { parts: { devices: true } });
list("faults and doctor state", { parts: { faults: {}, doctorState: () => ({}) } });
list("KesherAI's browser pane in a code chat", { kind: "code", parts: { computerTools: provider("browser_open", "browser_read"), browserPane: () => true } });
list("the browser without the pane", { kind: "code", parts: { computerTools: provider("browser_open", "browser_read"), browserPane: () => false } });
list("Unity installed", { parts: { unity: unity() } });
list("a Unity project added", { parts: { unity: unity("/example/MadeUpGame") } });
list("a Unity project added, engine agents off", { parts: { unity: unity("/example/MadeUpGame") }, config: { engineAgents: "off" } });
list("Unreal, editor closed", { parts: { unreal: unreal(false) } });
list("Unreal, editor connected", { parts: { unreal: unreal(true) } });
list("Godot linked", { parts: { godot: { connected: true, project: "/example/godot", status: () => ({ connected: true }) } } });

writeGolden("tool-lists", [{ part: "specs", specs: Object.fromEntries(specs) }, ...cases]);
await rm(home, { recursive: true, force: true });
process.exit(0);
