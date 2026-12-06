/**
 * The chat's `plugin_update_status` tool: whether plugins from marketplaces update by themselves, when the last pass ran,
 * and which installed plugins have a newer version. Read-only. Its result opens the "plugin-updates" surface
 * (apps/web/src/PluginUpdates.tsx): a card in the message and a panel with the switch, the interval and "Check now",
 * which act directly through `/api/claude-plugins/auto-update*` without a model turn.
 */
import type { AgentTool } from "@kesher/agent";
import type { AutoUpdateResult } from "./plugin-auto-update.js";

/** Where the tool reads from. */
export interface PluginUpdateDeps {
  settings: () => { autoUpdate: boolean; autoUpdateHours: number };
  last: () => AutoUpdateResult | undefined;
  /** The marketplaces with their plugins (`ClaudePluginStore.marketplaces`; only the fields used here). */
  marketplaces: () => Promise<Array<{ plugins: Array<{ name: string; installed: boolean; update: boolean }> }>>;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The state as short English text for the model (the card shows the owner's language).
 *
 * @param s - The setting.
 * @param last - The last pass.
 * @param waiting - Names of installed plugins with a newer version.
 */
export function pluginUpdateText(s: { autoUpdate: boolean; autoUpdateHours: number }, last: AutoUpdateResult | undefined, waiting: string[]): string {
  const head = s.autoUpdate ? `Plugins from marketplaces update by themselves every ${s.autoUpdateHours} h.` : "Automatic plugin updates are off.";
  const ran = last ? `Last pass: ${last.updated.length} updated, ${last.failed.length} failed.` : "No pass has run since KesherAI started.";
  return [head, ran, waiting.length ? `Newer version waiting: ${waiting.join(", ")}.` : "No installed plugin has a newer version."].join("\n");
}

/**
 * The tool.
 *
 * @param d - Where the state comes from.
 * @returns `plugin_update_status` (read only).
 */
export function pluginUpdateTools(d: PluginUpdateDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "plugin_update_status",
        description: "Shows whether Claude Code plugins from marketplaces update by themselves, when the last check ran, and which installed plugins have a newer version. The card has the switch, the interval and a Check now button.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const markets = await d.marketplaces().catch(() => []);
        const waiting = [...new Set(markets.flatMap((m) => m.plugins.filter((p) => p.installed && p.update).map((p) => p.name)))];
        return { output: pluginUpdateText(d.settings(), d.last(), waiting), surface: { kind: "plugin-updates", data: { at } } };
      },
    },
  ];
}
