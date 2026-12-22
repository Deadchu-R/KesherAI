import type { AgentEvent } from "@kesher/shared";

/** The note a chat gets when its turn stops at the session's step cap (packages/agent session.ts). */
const STEP_STOP = /^Stopped after \d+ steps\./;

/** Sent once when a task's run stops at the step cap: finish with what it has. */
export const FINISH_NOW = "[KesherAI] You reached the step cap. Stop exploring: write the result files now from what you already read, then report. An unattended run that ends without its files is lost.";

/** Sent once to a run that has read for a long time and written nothing. */
export const WRITE_SOON = "[KesherAI] You have made many tool calls and changed no file yet. Write a first version of the result now, then improve it. The run stops at a step cap.";

/** Tool calls without any file written after which {@link WRITE_SOON} is sent. */
export const WRITE_SOON_AFTER = 30;

/**
 * Where a task run's last turn stands: still starting, stopped at the step cap, or ended.
 *
 * @param events - The run chat's events.
 * @returns "starting" when nothing followed the last message yet.
 */
export function turnEnd(events: readonly AgentEvent[]): "starting" | "step-cap" | "ended" {
  let last = -1;
  for (let i = events.length - 1; i >= 0; i--)
    if (events[i]!.type === "user") {
      last = i;
      break;
    }
  const after = events.slice(last + 1);
  if (after.some((e) => e.type === "note" && STEP_STOP.test(e.text))) return "step-cap";
  return after.some((e) => e.type === "assistant" || e.type === "tool_call" || e.type === "note") ? "ended" : "starting";
}
