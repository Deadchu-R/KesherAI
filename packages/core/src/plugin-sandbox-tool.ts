/**
 * The chat's `plugin_sandbox_status` tool: how the programs of Claude Code plugins run (in the OS sandbox or not, and with
 * or without network), as one read-only answer. Its result opens the "plugin-sandbox" surface
 * (apps/web/src/PluginSandbox.tsx): a card in the message and a panel with the setting and each plugin's network
 * switch, which act directly through `/api/claude-plugins/*` without a model turn. Offered with `companion_status`.
 */
import type { AgentTool } from "@kesher/agent";
import type { PluginInfo } from "./claude-plugin-store.js";
import type { SandboxStatus } from "./sandbox-runtime.js";

/** Where the tool reads from. */
export interface PluginSandboxDeps {
  plugins: () => Promise<PluginInfo[]>;
  status: () => Promise<SandboxStatus | undefined>;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The state as short English text for the model (the card shows the owner's language).
 *
 * @param status - What this computer can do (undefined: unknown).
 * @param plugins - The installed plugins.
 */
export function pluginSandboxText(status: SandboxStatus | undefined, plugins: PluginInfo[]): string {
  const head = !status ? "The sandbox state is unknown." : status.active ? `Plugin programs run in the OS sandbox (${status.tool}).` : `Plugin programs are NOT sandboxed (${status.reason}).`;
  const rows = plugins.filter((p) => p.sandbox.state !== "none").map((p) => `- ${p.name}: ${p.sandbox.state === "on" ? "sandboxed" : `not sandboxed (${p.sandbox.state})`}, network ${p.sandbox.network ? "allowed" : "blocked"}`);
  return [head, ...(rows.length ? rows : ["No installed plugin brings a program."])].join("\n");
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
        description: "Shows whether the programs that Claude Code plugins bring (their MCP servers and hooks) run in the operating system's sandbox, which plugins are not sandboxed and why, and which may use the network. The card has the setting and a network switch per plugin.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const [status, plugins] = await Promise.all([d.status().catch(() => undefined), d.plugins().catch(() => [])]);
        return { output: pluginSandboxText(status, plugins), surface: { kind: "plugin-sandbox", data: { at } } };
      },
    },
  ];
}
