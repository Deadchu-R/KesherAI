/**
 * "Claude Code tasks at once" through the connector (Roee 19.12): `kesher_task_action` run with `lanes` sets the
 * setting (1–3), and with `until` ("HH:MM" on the PC) a one-off override that ends by itself, like kesher_quick_large.
 */
import { claudeLanes, type ClaudeSettings } from "@kesher/shared";
import { hhmm, quickLargeEnd } from "./quick-ask.js";

/**
 * Changes how many Claude Code tasks may run at once and saves it.
 *
 * @param settings - The live `taskInbox.claude` settings (changed in place).
 * @param save - Writes the config.
 * @param lanes - 1–3.
 * @param until - "HH:MM" on the PC: a one-off until then (at most 12 hours ahead); none: the setting itself.
 * @param now - The clock (ms).
 * @returns Whether it changed, and a line that says how it stands.
 */
export async function changeClaudeLanes(settings: Pick<ClaudeSettings, "parallel" | "parallelOverride">, save: () => Promise<void>, lanes: number, until?: string, now = Date.now()): Promise<{ ok: boolean; text: string }> {
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > 3) return { ok: false, text: "Claude Code tasks at once must be 1–3." };
  if (until === undefined) {
    settings.parallel = lanes;
    delete settings.parallelOverride;
    await save();
    return { ok: true, text: `Claude Code runs up to ${lanes} task${lanes > 1 ? "s" : ""} at once (the setting).` };
  }
  const end = quickLargeEnd(new Date(now), { until });
  if (typeof end !== "number") return { ok: false, text: end.error };
  settings.parallelOverride = { lanes, until: end };
  await save();
  return { ok: true, text: `Claude Code runs up to ${lanes} task${lanes > 1 ? "s" : ""} at once until ${hhmm(end)} (PC time), then ${claudeLanes({ parallel: settings.parallel }, now)} again (the setting).` };
}
