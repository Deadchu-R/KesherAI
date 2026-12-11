/**
 * Two chat tools for "stop what is stuck" (stuck-stop.ts; Roee 9.12: every page also works in the chat): `stuck_stop_status`
 * says whether it is on and how it works, `stuck_stop_set` changes the switch, the minutes and "on for today" through the
 * PC's own settings route (so the chat, the settings page, the phone and remote all share one setting).
 */
import type { AgentTool } from "@kesher/agent";
import { stuckMinutes, stuckStopActive, stuckStopLine, STUCK_DEFAULT_MINUTES, type InboxSettings, type StuckStopRecord } from "@kesher/shared";

/** What the tools need. */
export interface StuckStopToolDeps {
  /** The task inbox settings (config.taskInbox). */
  inbox: () => Partial<InboxSettings>;
  /** Sends a change to `PUT /api/task-inbox/settings` on this PC. */
  putInbox: (body: Record<string, unknown>) => Promise<unknown>;
  /** The clock (ms). */
  now?: () => number;
  /** The last stops for no progress, newest first (stuck-stops.ts); absent: not told. */
  recent?: () => Promise<StuckStopRecord[]>;
}

/**
 * The last stops as lines for the model (at most 5; "none yet" when empty).
 *
 * @param list - The stops, newest first.
 */
export function stuckRecentText(list: readonly StuckStopRecord[]): string {
  if (!list.length) return "No run was stopped for no progress yet.";
  return ["Last stops for no progress:", ...list.slice(0, 5).map((r) => `- ${new Date(r.at).toISOString().slice(0, 16).replace("T", " ")}: ${stuckStopLine(r, "en")}`)].join("\n");
}

/**
 * "Stop what is stuck" as text for the model.
 *
 * @param s - The task inbox settings.
 * @param nowMs - The clock (ms).
 */
export function stuckStopText(s: Partial<InboxSettings>, nowMs: number): string {
  if (s.stuckStop?.enabled === false) return "Stop what is stuck is off: a stuck run is only stopped by the older 'stop when nothing changes' limit.";
  const m = stuckMinutes(s.stuckStop);
  const now = stuckStopActive({ settings: s.stuckStop, autonomousHours: s.autonomousHours, now: nowMs });
  return `Stop what is stuck is on: a task or chat with no progress for ${m} minutes${m === STUCK_DEFAULT_MINUTES ? " (the default)" : ""} is stopped by itself in autonomous mode, goes back to the queue once and the second time is marked failed for review. It never stops a run waiting for an approval, a model load or an engine job, never counts the time a game runs, and a chat the user is using (a message, an approval answer) is never stuck. A stopped chat comes back with "Continue what was running" (or the chat's own banner). It applies ${now ? "now" : "again inside the autonomous hours, or for today if the user turns it on for the day"}.`;
}

/**
 * The chat tools.
 *
 * @param d - The settings and the way to change them.
 */
export function stuckStopTools(d: StuckStopToolDeps): AgentTool[] {
  const now = () => d.now?.() ?? Date.now();
  return [
    {
      risk: "read",
      spec: { name: "stuck_stop_status", description: "Says whether 'stop what is stuck' is on (Settings › Task inbox › Autonomous work hours): in autonomous mode a task or chat with no progress for X minutes is stopped by itself, goes back to the queue once, then is marked failed for review. Never stops a run waiting for an approval, a model load or an engine job.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        const recent = d.recent ? `\n${stuckRecentText(await d.recent().catch(() => []))}` : "";
        // `surface`: the chat shows the row as a card (settings/StuckStopSurface.tsx); it acts through the settings route.
        return { output: `${stuckStopText(d.inbox(), at)}${recent}`, surface: { kind: "stuck-stop", data: { at } } };
      },
    },
    {
      risk: "write",
      spec: {
        name: "stuck_stop_set",
        description: "Changes 'stop what is stuck': `enabled` (the switch), `minutes` (1-120 without progress; default 15) and `today` (true = also outside the autonomous hours for today only, false = back to the hours). Use only when the user asks.",
        inputSchema: { type: "object", properties: { enabled: { type: "boolean" }, minutes: { type: "integer", minimum: 1, maximum: 120 }, today: { type: "boolean" } } },
      },
      async run(input) {
        const i = input as { enabled?: unknown; minutes?: unknown; today?: unknown };
        const stuckStop: Record<string, unknown> = {};
        if (typeof i.enabled === "boolean") stuckStop.enabled = i.enabled;
        if (typeof i.today === "boolean") stuckStop.today = i.today;
        if (i.minutes !== undefined) stuckStop.minutes = i.minutes;
        if (!Object.keys(stuckStop).length) throw new Error("Nothing to change: give enabled, minutes or today.");
        await d.putInbox({ stuckStop });
        return { output: `Changed. ${stuckStopText(d.inbox(), now())}` };
      },
    },
  ];
}
