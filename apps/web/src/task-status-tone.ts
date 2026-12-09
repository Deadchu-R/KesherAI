/**
 * The colour of a task's start-edge stripe (DESIGN_RULES section 3: a stripe that is also named in words). The word is
 * the status chip's own text; this only picks the colour, so a status is never shown by colour alone.
 */
import { agentStateTone, type AgentState } from "@kesher/shared";
import type { Tone } from "./ui/Rows";

/**
 * @param status - A task inbox status (an unknown one from a newer PC is allowed).
 * @returns The stripe's tone: good (done, running), bad (failed or declined), warn (needs the person, partial, deferred),
 *          or muted (waiting, queued, skipped).
 */
export function statusTone(status: string): Tone {
  switch (status) {
    case "done":
    case "running":
      return "good";
    case "failed":
    case "declined":
      return "bad";
    case "needs-approval":
    case "partial":
    case "deferred-quota":
      return "warn";
    default:
      return "muted";
  }
}

/** The tone of a Gemini research prompt's status (not sent / sent / scheduled / done). */
export function researchTone(status: string): Tone {
  return status === "done" ? "good" : status === "sent" || status === "scheduled" ? "warn" : "muted";
}

/**
 * The tone of an agent's one status (working / waiting for you / done / failed / queued): the same palette as
 * {@link statusTone}, so the Tasks page strip, the chat card and a task's own stripe agree.
 */
export function agentTone(state: AgentState): Tone {
  return agentStateTone(state);
}
