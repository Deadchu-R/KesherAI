/**
 * Claude Code tasks at once (Roee 19.12): the setting `taskInbox.claude.parallel` (1–3) and a one-off boost with its
 * end ("3 until 11:00", like the quick-answer large-model switch), changed from the connector's `kesher_task_action`
 * run. The inbox reads both through `claudeLanes` (shared/claude-code.ts).
 *
 * @packageDocumentation
 */
import { CLAUDE_MAX_LANES, claudeLanes, type ClaudeSettings } from "@kesher/shared";
import { hhmm, quickLargeEnd } from "./quick-ask.js";

/**
 * Sets Claude Code's lanes: with no end the setting itself (and any boost ends), with an end a one-off until then.
 *
 * @param s - The live Claude Code settings (`taskInbox.claude`).
 * @param save - Persists the settings after a change.
 * @param lanes - 1 to {@link CLAUDE_MAX_LANES}.
 * @param end - The one-off's end: a clock time on the PC ("HH:MM") or hours (12 at most).
 * @param now - The clock (ms).
 * @returns Whether it changed, and what holds now in words.
 */
export async function changeClaudeLanes(s: Pick<ClaudeSettings, "parallel" | "parallelBoost">, save: () => Promise<void>, lanes: number, end?: { until?: string; hours?: number }, now = Date.now()): Promise<{ ok: boolean; text: string }> {
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > CLAUDE_MAX_LANES) return { ok: false, text: `lanes must be a whole number from 1 to ${CLAUDE_MAX_LANES}.` };
  if (end?.until === undefined && end?.hours === undefined) {
    s.parallel = lanes;
    delete s.parallelBoost;
    await save();
    return { ok: true, text: `Claude Code tasks at once: ${lanes} (the setting).` };
  }
  const until = quickLargeEnd(new Date(now), end);
  if (typeof until !== "number") return { ok: false, text: until.error };
  s.parallelBoost = { lanes, until };
  await save();
  return { ok: true, text: `Claude Code tasks at once: ${lanes} until ${hhmm(until)} (PC time), then ${claudeLanes({ parallel: s.parallel }, now)} again.` };
}
