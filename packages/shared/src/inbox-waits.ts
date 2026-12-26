/**
 * "Who waits on whom" (WORK_LIST 15 W1): one list of what waits for the user and what is in each agent's line,
 * built from what already exists. The same {@link agentAttentionOf} that writes the waiting alert decides what
 * waits for the user, so the two never disagree.
 */
import { agentAttentionOf } from "./agent-board.js";
import type { MemberTaskLike } from "./inbox-members.js";
import { EXECUTOR_NAMES } from "./quota-failover.js";
import { activeDecision, type OwnerReview } from "./task-review.js";

/** What kind of wait it is. */
export type WaitKind = "approval" | "question" | "review" | "task";

/** One line of the list. */
export interface WaitItem {
  /** `roee` (the user) or an executor's id. */
  who: string;
  what: WaitKind;
  title: string;
  /** Since when (ms since epoch; 0 when unknown). */
  since: number;
  /** Where it is answered or read, as an app path (`#/…`). */
  link: string;
  /** A plain waiting question: its words and choices, so a screen can answer it where it is listed. */
  ask?: WaitAsk;
}

/** What answers a waiting question: `POST /api/conversations/:conversationId/answers/:questionId`. */
export interface WaitAsk {
  conversationId: string;
  questionId: string;
  question: string;
  options?: string[];
}

/** A waiting approval or question of a conversation. */
export interface WaitingCard {
  conversationId: string;
  title: string;
  /** ISO time it was asked. */
  at: string;
  /** "self-work": it runs in the worker, so it is answered from the inbox page. */
  kind?: "chat" | "self-work";
  /** A question that one answer closes (not a folder, sign-in or several-questions card). */
  ask?: Omit<WaitAsk, "conversationId">;
}

/** A task with its times, and what says who looks at its partial work. */
export type WaitTaskLike = MemberTaskLike & { addedAt?: number; updatedAt?: number; from?: string; note?: string; endedAt?: number; ownerReview?: OwnerReview };

/** A run's note that a safety rule, or the owner's own stop, ended it: it is not retried by itself. */
export const RULE_STOP = /stopped by you|privacy guard|may not use|outside the allowed paths|personal path|user name|declined|security|forbidden|sign in again/i;

/** Notes of partial work only the owner can move on: held for them, stopped by a rule, or kept on this computer only. */
const OWNER_NOTE = /held for you|not committed or pushed/i;

/**
 * Who has to look at a task's partial work (Roee, 26.12): nobody once it was merged or the owner answered; Claude for a
 * task it ordered or ran; the owner for the rest, and for anything held for them or stopped by a safety rule.
 *
 * @param t - The task.
 */
export function partialReviewer(t: WaitTaskLike): "roee" | "claude" | undefined {
  if (t.merged || activeDecision(t)) return undefined;
  const note = t.note ?? "";
  if (OWNER_NOTE.test(note) || RULE_STOP.test(note)) return "roee";
  return t.from === "claude" || t.runBy === "claude" ? "claude" : "roee";
}

/**
 * Groups everything that waits: the user's items first, then each agent's, each group oldest first.
 *
 * @param src - The approvals, the open questions and the inbox's tasks.
 * @param now - The time (ms).
 */
export function groupWaits(src: { approvals?: readonly WaitingCard[]; questions?: readonly WaitingCard[]; tasks?: readonly WaitTaskLike[] }, now = Date.now()): WaitItem[] {
  const card = (what: WaitKind) => (c: WaitingCard): WaitItem => ({
    who: "roee",
    what,
    title: c.title,
    since: Date.parse(c.at) || 0,
    link: c.kind === "self-work" ? "#/inbox" : `#/c/${c.conversationId}`,
    ...(c.ask ? { ask: { conversationId: c.conversationId, ...c.ask } } : {}),
  });
  const items = [...(src.approvals ?? []).map(card("approval")), ...(src.questions ?? []).map(card("question"))];
  for (const t of src.tasks ?? []) {
    const state = agentAttentionOf(t, now);
    // A partial task whose branch was merged, or that the owner answered, has been looked at.
    const reviewer = t.status === "partial" ? partialReviewer(t) : undefined;
    if (t.status === "partial" && !reviewer) continue;
    const who = reviewer ?? (state.state === "needs-you" ? "roee" : state.state === "working" || state.state === "queued" ? t.runBy : undefined);
    if (!who) continue;
    const what: WaitKind = state.reason === "approval" ? "approval" : state.reason === "partial" ? "review" : "task";
    const since = who === "roee" ? (t.updatedAt ?? t.addedAt) : (t.addedAt ?? t.updatedAt);
    items.push({ who, what, title: t.title, since: since ?? 0, link: `#/task-inbox/${t.id}` });
  }
  const rank = (w: string) => (w === "roee" ? "" : w);
  return items.sort((a, b) => rank(a.who).localeCompare(rank(b.who)) || a.since - b.since);
}

/**
 * The list in one line, e.g. "3 wait on you, Claude Code has 2 in line".
 *
 * @param items - From {@link groupWaits}.
 */
export function waitsSummary(items: readonly WaitItem[]): string {
  const count = new Map<string, number>();
  for (const i of items) count.set(i.who, (count.get(i.who) ?? 0) + 1);
  const mine = count.get("roee") ?? 0;
  count.delete("roee");
  const names: Readonly<Record<string, string>> = EXECUTOR_NAMES;
  return [mine ? `${mine} wait${mine === 1 ? "s" : ""} on you` : "Nothing waits on you", ...[...count].map(([who, n]) => `${names[who] ?? who} has ${n} in line`)].join(", ");
}
