import type { ToolCall, ToolSpec } from "@kesher/shared";
import type { AgentTool } from "./tools.js";

const toolset = { type: "string", description: "Toolset ID from list_toolsets." };
const tool = { type: "string", description: "Exact tool name from describe_toolsets." };

export const TOOLSET_SPECS: ToolSpec[] = [
  { name: "list_toolsets", description: "List connected toolsets, including large MCP servers. Start here to discover their tools.", inputSchema: { type: "object", properties: {} } },
  { name: "describe_toolsets", description: "Browse tool names and short descriptions in one toolset. Use describe_tools for the exact arguments.", inputSchema: { type: "object", properties: { toolset, query: { type: "string", description: "Optional substring of the tool name or description." }, offset: { type: "integer", minimum: 0 } }, required: ["toolset"] } },
  { name: "describe_tools", description: "Read one tool's full input schema before calling it.", inputSchema: { type: "object", properties: { toolset, tool }, required: ["toolset", "tool"] } },
  { name: "call_tool", description: "Call a toolset member after describe_tools. Pass its exact arguments inside arguments.", inputSchema: { type: "object", properties: { toolset, tool, arguments: { type: "object", additionalProperties: true } }, required: ["toolset", "tool", "arguments"] } },
];

type Navigation = { output: string; ok: boolean } | { call: ToolCall };

/**
 * Answers discovery calls from the current registry or resolves an invocation for the session to run.
 *
 * @param call - A navigator call from the model.
 * @param visible - Current members allowed by the chat and turn.
 * @param described - Member names whose schemas have been returned since the last registry refresh.
 */
export function navigateToolsets(call: ToolCall, visible: readonly AgentTool[], described: Set<string>): Navigation {
  const { toolset: id, tool: name, arguments: args, query, offset } = call.arguments;
  const result = (value: unknown): Navigation => ({ output: JSON.stringify(value), ok: true });
  const error = (en: string, he: string): Navigation => ({ output: `${en} / ${he}`, ok: false });
  if (call.name === "list_toolsets") {
    const groups = new Map<string, { id: string; name: string; tools: number }>();
    for (const member of visible) {
      const group = member.toolset!;
      const entry = groups.get(group.id) ?? { ...group, tools: 0 };
      entry.tools++;
      groups.set(group.id, entry);
    }
    return result([...groups.values()].sort((a, b) => a.id.localeCompare(b.id)));
  }
  const members = visible.filter((member) => member.toolset?.id === id);
  if (!members.length) return error("Choose a toolset ID from list_toolsets.", "יש לבחור מזהה ערכה מתוך list_toolsets.");
  if (call.name === "describe_toolsets") {
    const filter = typeof query === "string" ? query.trim().toLowerCase() : "";
    const start = typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0;
    const matches = members.map(({ spec }) => ({ name: spec.name, description: spec.description.slice(0, 100) }))
      .filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(filter))
      .sort((a, b) => a.name.localeCompare(b.name));
    const end = start + 25;
    return result({ tools: matches.slice(start, end), ...(end < matches.length ? { next_offset: end } : {}) });
  }
  const member = members.find((item) => item.spec.name === name);
  if (!member) return error("Choose an exact tool name from describe_toolsets.", "יש לבחור שם כלי מדויק מתוך describe_toolsets.");
  if (call.name === "describe_tools") {
    described.add(member.spec.name);
    return result(member.spec);
  }
  if (!described.has(member.spec.name)) return error("Run describe_tools for this tool first.", "יש להפעיל תחילה את describe_tools עבור הכלי הזה.");
  if (!args || typeof args !== "object" || Array.isArray(args)) return error("Send arguments as a JSON object.", "יש לשלוח ארגומנטים כאובייקט JSON.");
  return { call: { id: call.id, name: member.spec.name, arguments: args as Record<string, unknown> } };
}
