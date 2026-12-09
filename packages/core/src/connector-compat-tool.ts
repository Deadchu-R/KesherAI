/**
 * The chat's `connector_compat` tool: for everything that came from Claude (online connectors, `.mcpb` extensions, Claude
 * Code plugins) whether it works here, partly or not, and why (connector-compat.ts). Read-only. Its result opens the
 * "connector-compat" surface (apps/web/src/ConnectorCompat.tsx): a card in the message and a panel that reads the live
 * report from `GET /api/connector-compat` and acts through the existing connector, extension and plugin routes.
 */
import type { AgentTool } from "@kesher/agent";
import { checkCompat, compatText, type CompatInput, type CompatReport } from "./connector-compat.js";

/** Where the tool reads from. */
export interface ConnectorCompatDeps {
  /** The states of the stores (the same input as the route). */
  input: () => Promise<CompatInput>;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The input from the stores (the same for the route and the tool).
 *
 * @param stores - The plugin store, the extension store and the MCP manager.
 */
export function compatInputFrom(stores: { plugins: { list(): Promise<CompatInput["plugins"]> }; extensions: { list(): Promise<CompatInput["extensions"]> }; mcp: { list(): CompatInput["connectors"] } }): () => Promise<CompatInput> {
  return async () => {
    const [plugins, extensions] = await Promise.all([stores.plugins.list().catch(() => []), stores.extensions.list().catch(() => [])]);
    return { plugins, extensions, connectors: stores.mcp.list() };
  };
}

/**
 * The report for the route and the tool.
 *
 * @param d - Where the states come from.
 */
export async function compatReport(d: Pick<ConnectorCompatDeps, "input">): Promise<CompatReport> {
  return checkCompat(await d.input());
}

/**
 * The tool.
 *
 * @param d - Where the states come from.
 * @returns `connector_compat` (read only).
 */
export function connectorCompatTools(d: ConnectorCompatDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "connector_compat",
        description: "Checks every online connector, Claude Desktop extension (.mcpb) and Claude Code plugin installed here and says for each whether it works, works partly or does not work in KesherAI, why, and what the owner still has to do (sign in, approve, fill a setting, install a needed plugin). The card shows the same list live.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const report = await compatReport(d);
        return { output: compatText(report), surface: { kind: "connector-compat", data: { at: (d.now ?? Date.now)() } } };
      },
    },
  ];
}
