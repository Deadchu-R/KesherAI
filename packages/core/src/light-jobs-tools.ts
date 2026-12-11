/**
 * The small model's light jobs in Settings and in the chat (task r-20261203-36, WORK_LIST 0a): the view the Settings row
 * and the chat card read (`GET /api/light-jobs`), the clean-up of a change (`PUT /api/light-jobs`), and the read-only
 * chat tool `light_jobs_status` that opens the card (settings/LightJobsSurface.tsx). Only the owner changes the
 * switches, never the model.
 */
import type { AgentTool } from "@kesher/agent";
import { LIGHT_PER_HOUR, type LightSettings, type LightSkip } from "./light-model.js";

/** What Settings and the card show. */
export interface LightJobsView {
  /** A better chat title after the first message. */
  title: boolean;
  /** Topic tags for a saved chat. */
  tags: boolean;
  /** A long knowledge question rewritten as a short search query. */
  query: boolean;
  /** Calls per hour, all jobs together. */
  perHour: number;
  /** Calls made in the last hour. */
  used: number;
  /** Why the last job did not run, if it did not. */
  lastSkip?: LightSkip;
}

/**
 * The view from the settings and the runner's counters.
 *
 * @param s - Config `light`.
 * @param used - Calls in the last hour.
 * @param lastSkip - Why the last job did not run.
 */
export function lightJobsView(s: LightSettings | undefined, used: number, lastSkip?: LightSkip): LightJobsView {
  return { title: s?.on === true, tags: s?.tags === true, query: s?.query === true, perHour: s?.perHour ?? LIGHT_PER_HOUR, used, ...(lastSkip ? { lastSkip } : {}) };
}

/**
 * Applies a change from Settings or the card: only booleans for the three switches and a whole number from 1 to 600
 * for the hourly ceiling are taken.
 *
 * @param s - Config `light` now.
 * @param body - The request body.
 * @returns The new settings, or an error message for a bad ceiling.
 */
export function applyLightChange(s: LightSettings | undefined, body: unknown): { settings: LightSettings } | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const next: LightSettings = { ...s };
  if (typeof b.title === "boolean") next.on = b.title;
  if (typeof b.tags === "boolean") next.tags = b.tags;
  if (typeof b.query === "boolean") next.query = b.query;
  if (b.perHour !== undefined) {
    const n = Number(b.perHour);
    if (!Number.isInteger(n) || n < 1 || n > 600) return { error: "The hourly limit is a whole number from 1 to 600." };
    next.perHour = n;
  }
  return { settings: next };
}

/**
 * The light jobs as text for the model.
 *
 * @param v - The view.
 */
export function lightJobsText(v: LightJobsView): string {
  const onOff = (b: boolean) => (b ? "on" : "off");
  return [
    `Small-model light jobs: chat titles ${onOff(v.title)}, chat tags ${onOff(v.tags)}, knowledge query rewrite ${onOff(v.query)}.`,
    `Limit: ${v.perHour} calls an hour (${v.used} used in the last hour). They use the shortening model of the model team, loaded only for the call; nothing runs while a game runs or with no model set up.`,
    "Only the owner changes them (Settings > Model team, or the card).",
  ].join("\n");
}

/**
 * The chat tool.
 *
 * @param d.view - The view now.
 * @param d.now - The clock (ms).
 */
export function lightJobsTools(d: { view: () => LightJobsView; now?: () => number }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: { name: "light_jobs_status", description: "Shows the small local model's light jobs (chat titles, chat tags, knowledge query rewrite), each with its switch, and the hourly limit. The card changes them. Read only: only the owner changes them.", inputSchema: { type: "object", properties: {} } },
      async run() {
        return { output: lightJobsText(d.view()), surface: { kind: "light-jobs", data: { at: d.now?.() ?? Date.now() } } };
      },
    },
  ];
}
