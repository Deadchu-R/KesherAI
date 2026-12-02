/**
 * Unified in-process MCP server/client bus.
 *
 * Lets internal KesherAI modules (Browser, PC Health, Research Library, …) be
 * exposed through the same MCP tool schema that external MCP servers use.
 * Adapters here convert an {@link AgentTool} into the plain {@link McpBusTool}
 * shape the `/mcp` route serves, so callers never need to know whether a tool
 * lives inside this process or across stdio/HTTP.
 */

/** The MCP tool shape served on the wire (no runtime callbacks). */
export interface McpBusTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<McpBusContent[]>;
}

/** One piece of content returned by an MCP tool call. */
export type McpBusContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** Minimal context an in-process tool needs to run. */
export interface McpBusContext {
  signal: AbortSignal;
  recordChange(absolutePath: string, before: string | null): void;
}

/**
 * An agent tool as defined in `@kesher/agent`. We only depend on the shape,
 * not the package itself, so this module stays dependency-free.
 */
export interface AgentToolLike {
  spec: {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
  };
  run(input: Record<string, unknown>, ctx: McpBusContext): Promise<unknown>;
}

const textContent = (t: string): McpBusContent => ({ type: "text", text: t });

/**
 * Extracts a displayable string from an agent tool's result. Agent tools may
 * return a plain string, `{ output: string }`, or something else we stringify.
 */
function outputOf(result: unknown): string {
  if (typeof result === "string") return result;
  if (result && typeof result === "object" && "output" in result) {
    const out = (result as { output?: unknown }).output;
    if (typeof out === "string") return out;
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

/**
 * Wraps an {@link AgentToolLike} as an {@link McpBusTool}. The wrapper builds
 * the tiny {@link McpBusContext} the agent tool expects and normalises its
 * result into MCP content blocks.
 *
 * @param tool - The internal agent tool to expose.
 * @returns A bus-ready MCP tool with the same name and schema.
 */
export function adaptAgentTool(tool: AgentToolLike): McpBusTool {
  return {
    name: tool.spec.name,
    description: tool.spec.description ?? "",
    inputSchema: tool.spec.inputSchema ?? { type: "object", properties: {} },
    async run(args, signal) {
      const ctx: McpBusContext = { signal, recordChange: () => {} };
      const result = await tool.run(args, ctx);
      return [textContent(outputOf(result))];
    },
  };
}

/**
 * Converts a list of agent tools into bus tools, skipping any that have no
 * name (defensive; specs should always be valid).
 */
export function adaptAgentTools(tools: AgentToolLike[]): McpBusTool[] {
  return tools.filter((t) => t.spec?.name).map(adaptAgentTool);
}