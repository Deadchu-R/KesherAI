/**
 * The chat tool for the Task Inbox's approval cards and permission tiers (WORK_LIST 0b; every page also works in the
 * chat): `step_permissions_status` says what waits for an answer and which kinds of steps are remembered as Always-allow
 * or Blocked, and opens the card (settings/StepPermissionsSurface.tsx), which answers and removes through the Tasks
 * page's own routes. Read only: only the owner answers, never the model.
 */
import type { AgentTool } from "@kesher/agent";
import type { StepRule } from "@kesher/shared";

/** What the tool needs. */
export interface StepTiersToolDeps {
  /** The remembered tiers. */
  rules: () => Promise<StepRule[]>;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The tiers as text for the model.
 *
 * @param rules - The remembered tiers.
 */
export function stepTiersText(rules: readonly StepRule[]): string {
  const of = (tier: StepRule["tier"]) => rules.filter((r) => r.tier === tier).map((r) => r.key);
  const a = of("always");
  const b = of("blocked");
  return [
    "Agent steps have three tiers: Always-allow, Needs-approval (the default) and Blocked. A tier only decides steps the policy is unsure about; its hard rules (payments, secret files, outside the worktree, git history, installs) always block.",
    `Always-allow (${a.length}): ${a.join(", ") || "none"}.`,
    `Blocked (${b.length}): ${b.join(", ") || "none"}.`,
    "The card shows the steps waiting for the owner's answer; only the owner answers.",
  ].join("\n");
}

/**
 * The chat tool.
 *
 * @param d - The remembered tiers.
 */
export function stepTiersTools(d: StepTiersToolDeps): AgentTool[] {
  const now = () => d.now?.() ?? Date.now();
  return [
    {
      risk: "read",
      spec: { name: "step_permissions_status", description: "Shows the task inbox's approval cards (agent steps that wait for the owner) and the three permission tiers: Always-allow, Needs-approval and Blocked kinds of steps. The card has Allow once / Deny / Edit (a command step: the owner changes the command, it is checked by the same rules and runs instead) / Always allow this kind / Block this kind and Remove. Read only: only the owner answers.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: stepTiersText(await d.rules()), surface: { kind: "step-permissions", data: { at } } };
      },
    },
  ];
}
