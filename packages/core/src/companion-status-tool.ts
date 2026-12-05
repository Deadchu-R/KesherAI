/**
 * The chat's `companion_status` tool (Roee 1.12, Kesher Companion entry points): what the Companion page (`#/companion`)
 * shows, as one read-only answer in any chat. Its result opens the "companion" surface (apps/web/src/pages/CompanionPage.tsx):
 * a card in the message and a panel with the same buttons as the page (open, repair, restart, stop, update), which act
 * directly through `/api/companion/*` without a model turn. Offered with `lead_status` (server.ts `usageTools`).
 */
import type { AgentTool } from "@kesher/agent";

/** What the tool reads: the Companion's status object, or undefined when it is not running. */
export interface CompanionStatusDeps {
  status: () => Promise<Record<string, unknown> | undefined>;
  /** The clock (ms). */
  now?: () => number;
}

/** Picks a nested value as text, or "?" when it is missing (the status comes from another program: never trust its shape). */
function pick(o: unknown, ...path: string[]): string {
  let v: unknown = o;
  for (const k of path) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v).slice(0, 40) : "?";
}

/**
 * The status as short English text for the model (the card shows the owner's language).
 *
 * @param s - The Companion's status, or undefined when it is not running.
 */
export function companionStatusText(s: Record<string, unknown> | undefined): string {
  if (!s) return "Kesher Companion is not running on this PC (the user can start it from the Start menu).";
  const free = Number((s.disk as { freeBytes?: unknown } | undefined)?.freeBytes);
  return [
    `Companion ${pick(s, "companion", "version")}; KesherAI running: ${pick(s, "app", "running")}, answering: ${pick(s, "app", "apiAnswering")}, version ${pick(s, "app", "version")}.`,
    `System drive ${pick(s, "disk", "drive")}: ${Number.isFinite(free) ? `${Math.round(free / 1024 ** 3)} GB free` : "free space unknown"}.`,
    `Watchdog restarts this hour: ${pick(s, "watchdog", "used")}/${pick(s, "watchdog", "max")}. Update: ${pick(s, "update", "phase")}${pick(s, "update", "available") === "true" ? `, ${pick(s, "update", "latest")} available` : ""}.`,
  ].join("\n");
}

/**
 * The tool.
 *
 * @param d - Where the Companion's status comes from.
 * @returns `companion_status` (read only).
 */
export function companionStatusTools(d: CompanionStatusDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "companion_status",
        description: "Shows Kesher Companion, the small PC program that keeps KesherAI running: whether KesherAI is up, its version, free space on the system drive, the watchdog and any update. The card has the buttons Open, Repair, Restart, Stop and Install update. Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const s = await d.status().catch(() => undefined);
        return { output: companionStatusText(s), surface: { kind: "companion", data: { at } } };
      },
    },
  ];
}
