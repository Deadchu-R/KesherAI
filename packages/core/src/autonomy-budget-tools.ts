/**
 * The chat tool for the autonomy budget (Settings > Browser and computer; WORK_LIST 0a; every page also works in the
 * chat): `autonomy_budget_status` says how many steps one autonomous computer task may take and opens the card
 * (settings/AutonomyBudgetSurface.tsx), which changes it through the settings route (`PUT /api/control/settings`).
 * Read only: only the owner changes the budget, never the model.
 */
import type { AgentTool } from "@kesher/agent";

/** What the tool needs. */
export interface AutonomyBudgetToolDeps {
  /** The owner's step budget now. */
  budget: () => number;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The budget as text for the model.
 *
 * @param budget - Steps per autonomous run.
 */
export function autonomyBudgetText(budget: number): string {
  return [
    `Autonomy budget: ${budget} steps per autonomous computer task (the owner's setting, 5 to 120).`,
    "It is the default for a task and its ceiling: a task that asks for more is lowered to it, and a task that uses all its steps stops and says so.",
    "Only the owner changes it (Settings > Browser and computer, or the card).",
  ].join("\n");
}

/**
 * The chat tool.
 *
 * @param d - The budget reader.
 */
export function autonomyBudgetTools(d: AutonomyBudgetToolDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: { name: "autonomy_budget_status", description: "Shows the autonomy budget: the most steps one autonomous computer task may take. The card changes it. Read only: only the owner changes it.", inputSchema: { type: "object", properties: {} } },
      async run() {
        return { output: autonomyBudgetText(d.budget()), surface: { kind: "autonomy-budget", data: { at: d.now?.() ?? Date.now() } } };
      },
    },
  ];
}
