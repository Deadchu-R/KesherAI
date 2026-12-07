/**
 * The chat's `plugin_sandbox_status` tool: how the programs of Claude Code plugins run (in the OS sandbox or not, and with
 * or without network), as one read-only answer. Its result opens the "plugin-sandbox" surface
 * (apps/web/src/PluginSandbox.tsx): a card in the message and a panel with the setting and each plugin's network
 * switch, which act directly through `/api/claude-plugins/*` without a model turn. Offered with `companion_status`.
 */
import type { AgentTool } from "@kesher/agent";
import type { PluginInfo } from "./claude-plugin-store.js";
import type { ExtensionInfo } from "./mcpb.js";
import type { SandboxStatus } from "./sandbox-runtime.js";

/** Where the tool reads from. */
export interface PluginSandboxDeps {
  plugins: () => Promise<PluginInfo[]>;
  /** The installed `.mcpb` extensions (their servers use the same sandbox). */
  extensions?: () => Promise<ExtensionInfo[]>;
  status: () => Promise<SandboxStatus | undefined>;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The state as short English text for the model (the card shows the owner's language).
 *
 * @param status - What this computer can do (undefined: unknown).
 * @param plugins - The installed plugins.
 * @param extensions - The installed `.mcpb` extensions (each brings a server).
 */
export function pluginSandboxText(status: SandboxStatus | undefined, plugins: PluginInfo[], extensions: ExtensionInfo[] = []): string {
  const head = !status ? "The sandbox state is unknown." : status.active ? `Plugin and extension programs run in the OS sandbox (${status.tool}).` : `Plugin and extension programs are NOT sandboxed (${status.reason}).`;
  const line = (who: string, sb: { state: string; network: boolean }) => `- ${who}: ${sb.state === "on" ? "sandboxed" : `not sandboxed (${sb.state})`}, network ${sb.network ? "allowed" : "blocked"}`;
  const rows = plugins.filter((p) => p.sandbox.state !== "none").map((p) => line(p.name, p.sandbox));
  const extRows = extensions.map((x) => line(`extension ${x.displayName}`, x.sandbox));
  return [head, ...(rows.length ? rows : ["No installed plugin brings a program."]), ...extRows].join("\n");
}

/**
 * The tool.
 *
 * @param d - Where the state comes from.
 * @returns `plugin_sandbox_status` (read only).
 */
export function pluginSandboxTools(d: PluginSandboxDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "plugin_sandbox_status",
        description: "Shows whether the programs that Claude Code plugins bring (their MCP servers and hooks) and the servers of .mcpb extensions run in the operating system's sandbox, which are not sandboxed and why, and which may use the network. The card has the setting and a network switch per plugin and extension.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const [status, plugins, extensions] = await Promise.all([d.status().catch(() => undefined), d.plugins().catch(() => []), d.extensions?.().catch(() => []) ?? []]);
        return { output: pluginSandboxText(status, plugins, extensions), surface: { kind: "plugin-sandbox", data: { at } } };
      },
    },
  ];
}
