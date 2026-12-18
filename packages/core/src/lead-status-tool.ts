/**
 * The chat's `lead_status` tool (Roee, 2.12; LEAD_CHAT.md "Surface registration"): what the lead chat's "מה מחכה" panel,
 * daily summary and proactive cards say, as one read-only answer in any chat. Its result opens the "lead-status"
 * surface (apps/web/src/pages/LeadSurface.tsx): a card in the message with the panel's counts and the approvals that
 * act directly, and a panel that is the lead chat's live part. The data the model reads is counts and short titles only.
 * Offered with `provider_usage` (server.ts `usageTools`); its description is its only note to the model.
 */
import type { AgentTool } from "@kesher/agent";
import { buildDaily, buildPanel, dailyText, plainShort, type InboxTaskView, type LeadTask } from "@kesher/shared";

/** What the tool reads. */
export interface LeadStatusDeps {
  /** The task board (the task inbox's list). */
  tasks: () => Promise<readonly InboxTaskView[]>;
  /** How many approvals wait in chats and self-work. */
  approvals: () => Promise<number> | number;
  /** The clock (ms). */
  now?: () => number;
  /** Who leads now and why it switched (lead-chain.ts `leaderLine`), when known. */
  leader?: () => string | undefined;
}

/** A board task as the lead's builders need it (titles cut, no goal, diff or log). */
function leadTaskOf(t: InboxTaskView): LeadTask {
  return {
    id: t.id,
    title: plainShort(t.title, 90),
    status: t.status,
    runBy: t.runBy ?? t.executor,
    ...(t.queued ? { queued: t.queued } : {}),
    ...(t.plan ? { plan: t.plan } : {}),
    ...(t.endedAt ? { endedAt: t.endedAt } : {}),
    ...(t.startedAt ? { startedAt: t.startedAt } : {}),
    ...(t.runAsk ? { runAsk: true } : {}),
  };
}

/**
 * The status text for the model (English; the card shows the owner's language).
 *
 * @param tasks - The board.
 * @param approvals - How many approvals wait.
 * @param now - The time now (ms).
 */
export function leadStatusText(tasks: readonly LeadTask[], approvals: number, now: number): string {
  const p = buildPanel([...tasks], approvals);
  const waiting = p.waiting.reduce((a, x) => a + x.count, 0);
  const lines = [
    `Waiting: ${waiting}${p.waiting.length ? ` (${p.waiting.map((x) => `${x.executor} ${x.count}`).join(", ")}; next: ${p.waiting[0]!.next.title})` : ""}.`,
    `Running: ${p.running.length}${p.running.map((r) => ` · ${r.title}${r.step ? ` ${r.step.n}/${r.step.m}` : ""}`).join("")}.`,
    `Need the owner: ${p.needCount} (${approvals} approvals in chats).`,
    dailyText(buildDaily([...tasks], approvals, now), false),
  ];
  return lines.join("\n");
}

/**
 * The tool.
 *
 * @param d - Where the board and the approvals come from.
 * @returns `lead_status` (read only).
 */
export function leadStatusTools(d: LeadStatusDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "lead_status",
        description: "Shows the project's task status like the lead chat: tasks waiting per agent and the next in line, running tasks with their step, tasks that failed or need approval, what finished in the last 24 hours, and the approvals waiting (the card has Approve / Deny). Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const [tasks, approvals] = await Promise.all([d.tasks().catch(() => []), Promise.resolve(d.approvals()).catch(() => 0)]);
        const list = tasks.map(leadTaskOf);
        const leader = d.leader?.();
        return { output: leader ? `${leader}\n${leadStatusText(list, approvals, at)}` : leadStatusText(list, approvals, at), surface: { kind: "lead-status", data: { at } } };
      },
    },
  ];
}
