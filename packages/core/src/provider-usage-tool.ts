/**
 * The chat's `provider_usage` tool (r-20261202-43): a read-only look at each provider's quota (what is left per window,
 * when it fills again) and its failures of the last days by side. Its result opens the "provider-usage" surface (the same
 * page as the Task inbox's Providers tab, apps/web/src/ProviderUsage.tsx). No second source of truth: it reads the same
 * quota snapshot as the hub page and `kesher_quotas` (provider-quotas.ts) and the "Why tasks fail" summary.
 */
import type { AgentTool } from "@kesher/agent";
import { quotasText, type FailureSummary, type ProviderQuota } from "@kesher/shared";

/** The one line the model gets when the tool is offered. */
export const USAGE_NOTE = "Provider usage: provider_usage shows what each provider KesherAI's agents use has left per window, when it fills again, and its recent failures (provider limit, our own guard, the model). The page refreshes by itself; it only reads.";

/** What the tool reads. */
export interface UsageToolDeps {
  /** The quota snapshot (server.ts `providerQuotas`). */
  quotas: () => Promise<ProviderQuota[]>;
  /** The failures of the last `days` days (the task inbox's summary), when the PC has a task inbox. */
  failures?: (days: number) => Promise<FailureSummary>;
}

/**
 * The failures in one line for the model.
 *
 * @param f - The summary.
 * @returns "Failures (7 days): 5 — provider 2, ours 1, model 2; per agent: …".
 */
export function failuresLine(f: FailureSummary): string {
  if (!f.total) return `No failures in the last ${f.days} days.`;
  const per = f.byExecutor.slice(0, 8).map((e) => `${e.executor} ${e.total} (provider ${e.bySide.provider}, ours ${e.bySide.ours}, model ${e.bySide.model})`);
  return `Failures (${f.days} days): ${f.total} — provider ${f.bySide.provider}, ours ${f.bySide.ours}, model ${f.bySide.model}; per agent: ${per.join("; ")}.`;
}

/**
 * The tool.
 *
 * @param d - Where the quotas and failures come from.
 * @returns `provider_usage` (read only).
 */
export function usageTools(d: UsageToolDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "provider_usage",
        description: "Shows each provider KesherAI's agents use (Antigravity, OpenCode Go, GhostCLI, Gemini, Claude, the local model, free cloud helpers): what is left per window, when it fills again, and its failures of the last 7 days by side (provider limit, our own guard, the model). Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = Date.now();
        const [items, failures] = await Promise.all([d.quotas(), d.failures?.(7).catch(() => undefined)]);
        const text = [quotasText(items) || "No provider is known yet.", ...(failures ? [failuresLine(failures)] : [])].join("\n");
        return { output: text, surface: { kind: "provider-usage", data: { items, ...(failures ? { failures } : {}), at } } };
      },
    },
  ];
}
