/**
 * The chat's `who_waits` tool (WORK_LIST 15 W1): what waits for the user and what each agent has in line, read from
 * `GET /api/inbox/waits` so the chat and the page never disagree. Read only.
 */
import type { AgentTool } from "@kesher/agent";
import { waitsSummary, type WaitItem } from "@kesher/shared";

/** How many lines the answer lists. */
const MAX_LINES = 20;

/**
 * The answer as text: the counts, then the first items.
 *
 * @param items - The list (the user's first).
 */
export function whoWaitsText(items: readonly WaitItem[]): string {
  const lines = items.slice(0, MAX_LINES).map((i) => `- ${i.who === "roee" ? "you" : i.who}: ${i.what}: ${i.title.slice(0, 80)} (${i.link})`);
  if (items.length > MAX_LINES) lines.push(`…and ${items.length - MAX_LINES} more.`);
  return [`${waitsSummary(items)}.`, ...lines].join("\n");
}

/**
 * The tool.
 *
 * @param d - `waits` reads the list.
 * @returns `who_waits` (read only).
 */
export function whoWaitsTools(d: { waits: () => Promise<WaitItem[]> }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "who_waits",
        description: "Shows who waits on whom: the approvals, questions, partial work to review and tasks that wait for the user, and what each coding agent has running or in line. Read only; nothing is answered or moved.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const items = await d.waits().catch(() => undefined);
        return items ? { output: whoWaitsText(items), surface: { kind: "who-waits", data: { at: Date.now() } } } : { output: "The list could not be read.", isError: true };
      },
    },
  ];
}
