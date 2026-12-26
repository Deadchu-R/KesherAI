/**
 * The chats' "keep going until done" goals (slice 3.8 of docs/KESHERD.md, "Step 3: the slices"). A goal is saved inside
 * its chat, so a restart keeps it: it is read back when the chat's session is built, and sends nothing by itself.
 * `Goals` in apps/kesherd's `port/library_history_ops.rs` is the Rust copy: change both sides together.
 */
import type { ChatGoal, Conversation } from "@kesher/shared";

/** A goal of an open chat; `checking` while its check runs. */
export type OpenGoal = ChatGoal & { checking?: boolean };

/** The goals of the chats that have a session. */
export class ChatGoals {
  private readonly goals = new Map<string, OpenGoal>();

  /** Takes the goal a chat's file holds, when its session is built. */
  restore(chat: Pick<Conversation, "id" | "goal">): void {
    if (chat.goal && !this.goals.has(chat.id)) this.goals.set(chat.id, { goal: chat.goal.goal, rounds: chat.goal.rounds });
  }

  /** @returns The goal of an open chat. */
  get(id: string): OpenGoal | undefined {
    return this.goals.get(id);
  }

  /** @returns Whether an open chat has a goal. */
  has(id: string): boolean {
    return this.goals.has(id);
  }

  /** Sets a new goal. */
  set(id: string, goal: string): void {
    this.goals.set(id, { goal, rounds: 0 });
  }

  /** @returns Whether there was a goal to remove. */
  delete(id: string): boolean {
    return this.goals.delete(id);
  }

  /** The record of an open chat as it is saved: with its goal, or without one. */
  mark(chat: Conversation): Conversation {
    const { goal: _old, ...without } = chat;
    const goal = this.goals.get(chat.id);
    return goal ? { ...chat, goal: { goal: goal.goal, rounds: goal.rounds } } : without;
  }
}
