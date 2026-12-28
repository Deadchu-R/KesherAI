/** Golden cases for engine_specialists.rs (MD2.4): engine-specialists.ts. Made-up data only. */
import type { AgentTool } from "../../../packages/agent/src/index.js";
import { guardDirect, MCP_DENY, scopeMcpCall, specialistAgents, specialistInstructions, specialistReady, SPECIALIST_TOOLS, specialistTools } from "../../../packages/core/src/engine-specialists.js";
import { SPECIALIST_IDS } from "../../../packages/shared/src/engine-specialists.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const tool = (name: string): AgentTool => ({ spec: { name, description: "", parameters: {} }, risk: "exec", run: async () => "ran" }) as unknown as AgentTool;
const words = (re: RegExp) => re.source.slice(2, -2).split("|").filter((w) => /^\w+$/.test(w));
const names = [
  ...new Set([
    "list_files", "read_file", "search", "view_image", "game_find", "unity_status", "unity_wait_ready", "unity_console", "unity_inspect_object", "unity_screenshot", "unity_performance", "unreal_status", "unreal_inspect_level", "level_describe", "level_check", "godot_status", "godot_tree", "godot_get", "godot_screenshot", "godot_log",
    ...SPECIALIST_IDS.flatMap((id) => words(SPECIALIST_TOOLS[id])),
    "web_fetch", "run_command", "write_file", "unity_", "read_files", "xread_file", "godot_edit\n", "READ_FILE",
  ]),
];
const mcp = ["call_tool", "ue_call_tool", "uecall_tool", "call_tool_x", "a__call_tool", "list_toolsets", "ue_describe_toolset", "xlist_toolsets", "describe_toolsets"];
for (const name of [...names, ...mcp]) add("guard", name, await guarded(name));
async function guarded(name: string): Promise<string | null> {
  const tools = [tool(name)];
  if (!guardDirect(tools)) return null;
  if (tools[0]!.risk !== "read" || guardDirect(tools)) throw new Error("guard changed");
  return tools[0]!.run({}, {} as never).then(() => null, (e: Error) => e.message);
}
const sets = [[], names, [...names, ...mcp], [...mcp.slice(0, 5), "read_file"], ["list_toolsets", ...mcp.slice(0, 5)], ["material_graph"], ["read_file", "godot_edit"], ["unity_vfx", "unity_vfx"], ["xlist_toolsets", "call_tool"]];
for (const id of SPECIALIST_IDS)
  for (const set of sets) {
    const tools = set.map(tool);
    guardDirect(tools);
    const chosen = specialistTools(id, tools).map((t) => [set.indexOf(t.spec.name), t.spec.name]);
    add("tools", { id, names: set }, { chosen, ready: specialistReady(id, tools) });
  }
const targets: Array<[unknown, unknown]> = [
  [undefined, undefined], [null, null], ["NiagaraToolset", "add_emitter"], ["editor", "Build_NavMesh"], ["LANDSCAPE", ""], ["  ", "foliage  "], ["actors", "spawn"], [["niagara", null], 3], [{ a: 1 }, true], [1e21, "navigation"], ["materials", "nia\u017Fgara"], ["\u00a0x", "naviGation\u3000"],
];
for (const id of SPECIALIST_IDS)
  for (const [toolset_name, tool_name] of targets) {
    const scoped = scopeMcpCall(id, tool("call_tool"));
    const out = await scoped.run({ toolset_name, tool_name } as never, {} as never).then(() => null, (e: Error) => e.message);
    add("mcp", { id, ...(toolset_name === undefined ? {} : { toolset: toolset_name }), ...(tool_name === undefined ? {} : { tool: tool_name }) }, out);
  }
add("deny", null, SPECIALIST_IDS.map((id) => MCP_DENY[id].source));
for (const id of SPECIALIST_IDS) for (const unreal of [false, true]) add("prompt", { id, unreal }, specialistInstructions(id, unreal));
for (const steps of [null, 7])
  for (const unreal of [false, true])
    add("agents", { steps, unreal }, specialistAgents(steps === null ? {} : { operate: steps }, unreal).map((a) => [a.name, a.kind, a.source, a.specialist, a.tier, a.maxTurns, a.description, a.instructions]));
writeGolden("engine-specialists", cases);
