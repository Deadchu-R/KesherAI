/** The pure words of "who waits on whom" and of the `@agent` menu (tested in who-waits-view.test.ts). */
import type { InboxMember, InboxTaskView, WaitItem } from "@kesher/shared";

/** An agent's state in the user's words. */
export function memberStateWords(m: Pick<InboxMember, "state">, he: boolean): string {
  const words = { "waits-on-you": ["מחכה לך", "waits on you"], busy: ["עסוק", "busy"], "out-of-quota": ["נגמרה המכסה", "out of quota"], free: ["פנוי", "free"] }[m.state];
  return words[he ? 0 : 1]!;
}

/** What a waiting item is. */
export function waitKindWords(what: WaitItem["what"], he: boolean): string {
  const words = { approval: ["אישור", "Approval"], question: ["שאלה", "Question"], review: ["סקירה", "Review"], task: ["משימה", "Task"] }[what];
  return words[he ? 0 : 1]!;
}

/** How long something has waited, short. */
export function waitedWords(since: number, now: number, he: boolean): string {
  if (!since) return "";
  const min = Math.max(0, Math.round((now - since) / 60_000));
  if (min < 60) return he ? `מחכה ${min} דק׳` : `waiting ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return he ? `מחכה ${h} שע׳` : `waiting ${h} h`;
  return he ? `מחכה ${Math.round(h / 24)} ימים` : `waiting ${Math.round(h / 24)} days`;
}

/** The steps the follow card draws. */
export const FOLLOW_STEPS = ["queued", "running", "review", "done"] as const;

/**
 * Where a task stands on the follow card.
 *
 * @param status - The task's status.
 * @returns The step (index into {@link FOLLOW_STEPS}) and whether it ended badly.
 */
export function followStep(status: InboxTaskView["status"]): { step: number; failed: boolean } {
  // A task that asks for an approval is still in the middle of its run.
  if (status === "running" || status === "needs-approval") return { step: 1, failed: false };
  if (status === "partial") return { step: 2, failed: false };
  if (status === "done") return { step: 3, failed: false };
  if (status === "failed" || status === "declined" || status === "skipped") return { step: 3, failed: true };
  return { step: 0, failed: false };
}

/**
 * Whether a listed task carries a message's goal. The list cuts a long goal (to {@link LISTED_GOAL_CHARS}), so a cut
 * one matches by its start.
 *
 * @param listed - The goal as the task list carries it.
 * @param goal - The goal the message would have queued.
 */
export function sameGoal(listed: string, goal: string): boolean {
  return listed === goal || (listed.length === LISTED_GOAL_CHARS && goal.startsWith(listed));
}

/** How much of a goal `GET /api/task-inbox` carries (core inbox-light.ts `LIGHT_GOAL_CHARS`; the test holds them equal). */
export const LISTED_GOAL_CHARS = 600;
