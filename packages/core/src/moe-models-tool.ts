/**
 * The chat's `moe_models_status` tool: the big MoE models KesherAI lists, with a card that has the Download buttons
 * (apps/web MoeCatalog.tsx). Read only: a download starts only when the user presses the card's button.
 */
import type { AgentTool } from "@kesher/agent";
import { MOE_CATALOG } from "@kesher/shared";

/**
 * @param d - `now` for tests.
 * @returns `moe_models_status` (read only).
 */
export function moeModelsTools(d: { now?: () => number } = {}): AgentTool[] {
  return [
    {
      risk: "read",
      spec: { name: "moe_models_status", description: "Shows the big mixture-of-experts models with their size and licence, and a card with a Download button per model. Read only: the user presses Download.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const list = MOE_CATALOG.map((m) => `${m.name}: ${m.sizeGb} GB (${m.quant}), ${m.license}`).join("\n");
        return { output: list, surface: { kind: "moe-models", data: { at: d.now?.() ?? Date.now() } } };
      },
    },
  ];
}
