/**
 * Whether an Antigravity task may start without the user's Run tap (owner, 26.12). Strict: only a task that every check
 * calls neither security-sensitive nor private; anything else keeps the tap. The checks are words, paths and a scan for
 * personal data (they cannot know every private matter), so text typed in a chat or sent from the hub always keeps the
 * tap. The pure rule; inbox-runner.ts does the starting.
 */
import type { InboxFrom, InboxTaskView } from "@kesher/shared";

/** Where a task's text may come from to start by itself: task files of the inbox, never a chat or hub message. */
const FILE_SOURCES: ReadonlySet<InboxFrom> = new Set<InboxFrom>(["claude", "roee", "self-work"]);

/** The inbox's security and privacy checks on the task (inbox-runner.ts failoverTask): what a third party may get. */
export interface UnattendedChecks {
  sensitive: boolean;
  relayOk: boolean;
  trainOk: boolean;
}

/**
 * @param t - The Antigravity task.
 * @param checks - Its security and privacy checks.
 * @returns Whether nothing about the task asks for the user's own tap (not: whether it may start now).
 */
export function mayRunUnattended(t: Pick<InboxTaskView, "runBy" | "from" | "risk" | "sensitivity" | "standing" | "held">, checks: UnattendedChecks): boolean {
  if (t.runBy !== "antigravity" || t.standing || t.held || !FILE_SOURCES.has(t.from)) return false;
  return t.risk !== "high" && t.sensitivity?.level === "clean" && !checks.sensitive && checks.relayOk && checks.trainOk;
}
