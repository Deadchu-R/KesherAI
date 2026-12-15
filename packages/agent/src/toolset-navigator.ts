import { createHash } from "node:crypto";
import type { AgentTool } from "./tools.js";

const pageSize = 25;
const minToolsetSize = 10;

/**
 * Collapses each large connector into one discoverable toolset after chat permissions have filtered its tools.
 * @param tools - Tools available to this session.
 */
export function navigateToolsets(tools: readonly AgentTool[]): Map<string, AgentTool> {
  const groups = new Map<string, { set: NonNullable<AgentTool["toolset"]>; entries: Map<string, AgentTool> }>();
  const out = new Map(tools.map((tool) => [tool.spec.name, tool]));
  for (const tool of tools) {
    const set = tool.toolset;
    if (!set) continue;
    const group = groups.get(set.id) ?? { set, entries: new Map<string, AgentTool>() };
    group.entries.set(set.name, tool);
    groups.set(set.id, group);
  }
  for (const { set, entries } of groups.values()) {
    if (entries.size < minToolsetSize) continue;
    const suffix = createHash("sha256").update(set.id).digest("hex").slice(0, 8);
    const prefix = `mcp_${set.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 28)}_${suffix}_`;
    for (const entry of entries.values()) out.delete(entry.spec.name);
    for (const entry of toolsetNavigator(set, entries, (verb) => `${prefix}${verb}_nav`)) out.set(entry.spec.name, entry);
  }
  return out;
}

/**
 * Represents a toolset by four small tools. The original tools keep their execution policy and stay out of
 * the model's tool catalogue.
 * @param set - The name and optional approval gate for discovery.
 * @param entries - Original tools indexed by their public names within the toolset.
 * @param nameOf - Creates a model tool name in the connector's namespace.
 */
function toolsetNavigator(
  { label, discoveryGate }: NonNullable<AgentTool["toolset"]>,
  entries: ReadonlyMap<string, AgentTool>,
  nameOf: (verb: string) => string,
): AgentTool[] {
  const list = nameOf("list_toolsets");
  const describeSet = nameOf("describe_toolsets");
  const describe = nameOf("describe_tools");
  const call = nameOf("call_tool");
  const names = [...entries.keys()].sort();
  const make = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    resolveTool?: AgentTool["resolveTool"],
  ) => ({
    spec: { name, description: `[${label}] ${description}`, inputSchema: { type: "object" as const, properties, required } },
    risk: resolveTool ? "exec" as const : "read" as const,
    navigator: true as const,
    ...(resolveTool ? { resolveTool } : discoveryGate ? { gate: discoveryGate } : {}),
  });
  const tool = { type: "string" as const };
  return [
    {
      ...make(list, `List the toolset and its size. Use ${describeSet} to find tools.`, {}, []),
      run: async () => ({ output: JSON.stringify({ toolset: label, count: names.length }) }),
    },
    {
      ...make(describeSet, `Search or list the tools in this toolset. Use ${describe} for their exact arguments.`, {
        query: { type: "string", description: "Optional text to find in tool names or descriptions." },
        offset: { type: "integer", description: "Next offset from a previous page." },
      }, []),
      run: async ({ query, offset }) => {
        const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
        const matches = needle ? names.filter((name) => name.toLowerCase().includes(needle) || entries.get(name)!.spec.description.toLowerCase().includes(needle)) : names;
        const start = typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
        const end = start + pageSize;
        const tools = matches.slice(start, end).map((name) => ({ name, description: entries.get(name)!.spec.description.slice(0, 100) }));
        return { output: JSON.stringify({ tools, ...(end < matches.length ? { nextOffset: end } : {}) }) };
      },
    },
    {
      ...make(describe, `Read the exact schema and instructions for a tool before using ${call}.`, { tool }, ["tool"]),
      run: async ({ tool: name }) => {
        const target = typeof name === "string" ? entries.get(name) : undefined;
        if (!target) throw new Error("Choose a tool from this toolset. / יש לבחור כלי מתוך ערכת הכלים הזאת.");
        return { output: JSON.stringify({ ...target.spec, name }) };
      },
    },
    {
      ...make(call, `Call a tool from this toolset with the arguments shown by ${describe}.`, {
        tool, arguments: { type: "object", properties: {}, additionalProperties: true },
      }, ["tool", "arguments"], ({ tool: name, arguments: args }) => {
        const target = typeof name === "string" ? entries.get(name) : undefined;
        if (!target || !args || typeof args !== "object" || Array.isArray(args)) {
          throw new Error("Choose a tool from this toolset and supply its arguments as an object. / יש לבחור כלי מתוך הערכה ולספק את הארגומנטים שלו כאובייקט.");
        }
        return { tool: target, input: args as Record<string, unknown> };
      }),
      run: async () => { throw new Error("This call requires an agent session. / הפעלת הכלי דורשת סשן של הסוכן."); },
    },
  ];
}
