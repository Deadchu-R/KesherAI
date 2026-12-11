/**
 * KesherAI's travel searches on its own MCP server (`/mcp`), so Claude, Gemini and other MCP clients can ask for flight
 * prices, flights on set dates, stays and tours through the same tools the chat uses: the same keys, private browser,
 * cache and budget. Search only: nothing here books, pays, saves or sets a price watch (those stay in KesherAI's chat and
 * Travel page), so every tool is marked read-only.
 */
import type { AgentTool } from "@kesher/agent";

/** The chat's travel tools offered over MCP: searches only. */
export const MCP_TRAVEL_TOOLS = ["flight_prices", "travel_search_flights", "travel_best_option", "travel_search_stays", "stay_search", "tour_search"] as const;

/** One MCP tool (the shape routes/mcp-server.ts lists and calls). */
export interface TravelMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<Array<{ type: "text"; text: string }>>;
}

/**
 * Wraps the chat's travel search tools as MCP tools.
 *
 * @param tools - The chat's travel tools (empty when travel is not set up); anything outside {@link MCP_TRAVEL_TOOLS} is left out.
 * @returns Read-only MCP tools whose answer is the tool's text; a failure is thrown, so the client sees an error result.
 */
export function travelMcpTools(tools: readonly AgentTool[]): TravelMcpTool[] {
  const allowed = new Set<string>(MCP_TRAVEL_TOOLS);
  return tools
    .filter((t) => allowed.has(t.spec.name))
    .map((t) => ({
      name: t.spec.name,
      description: `${t.spec.description} (Over MCP: search only, no booking, saving or price watch.)`,
      inputSchema: t.spec.inputSchema as Record<string, unknown>,
      annotations: { readOnlyHint: true, openWorldHint: true },
      async run(args, signal) {
        const r = await t.run(args, { signal, recordChange: () => undefined });
        if (/^Error:/.test(r.output)) throw new Error(r.output);
        return [{ type: "text" as const, text: r.output }];
      },
    }));
}
