/**
 * The app's pushed copy of a chat that kesherd's `SessionHost` owns: built from `open`, then changed only by the host's
 * items (applied in `n` order) and by what the host confirmed of the app's own appends. Readers of a live session read
 * this; nothing here writes.
 */
import type { AgentEvent, AgentMessage, AgentSessionInfo, Conversation } from "@kesher/shared";
import type { HostedQueue, HostItem, HostOpened } from "./kesherd-session-host.js";

/** What the readers of a live chat (activity, cards, step log) need, from a session or from a pushed copy. */
export interface LiveView {
  readonly events: readonly AgentEvent[];
  readonly busy: boolean;
  info(): Pick<AgentSessionInfo, "status" | "statusSince" | "modelId" | "pendingApprovals" | "pendingQuestions">;
}

/** The pushed copy of one hosted chat. */
export class HostedChat implements LiveView {
  record: Conversation;
  readonly events: AgentEvent[] = [];
  messages: AgentMessage[];
  queue: HostedQueue;
  busy: boolean;
  private since: number;
  private status: AgentSessionInfo["status"];
  private applied = 0;
  private readonly early = new Map<number, HostItem>();
  /** Cards waiting; only those that came after the chat was opened (an older unanswered one has nobody waiting on it). */
  private readonly approvals = new Set<string>();
  private readonly questions = new Set<string>();

  /**
   * @param opened - What `open` answered.
   * @param now - The clock (tests).
   */
  constructor(
    opened: HostOpened,
    private readonly now: () => number = Date.now,
  ) {
    this.record = opened.record;
    this.events.push(...(opened.record.events ?? []));
    this.messages = [...(opened.record.messages ?? [])];
    this.queue = opened.queue ?? { list: [], paused: false };
    this.busy = opened.busy;
    this.status = opened.busy ? "running" : "idle";
    this.since = now();
  }

  /** The highest item number applied: the host may forget everything up to it. */
  get seen(): number {
    return this.applied;
  }

  /** Whether an item is missing before one that came (a command's answer and `next` can arrive out of order). */
  get gap(): boolean {
    return this.early.size > 0;
  }

  /**
   * Applies items as far as their numbers are whole.
   *
   * @param items - From a command's answer or `next`, in any order.
   * @returns The items applied now, in `n` order, for whoever acts on them.
   */
  take(items: readonly HostItem[]): HostItem[] {
    for (const item of items) if (item.n > this.applied) this.early.set(item.n, item);
    const out: HostItem[] = [];
    for (let item = this.early.get(this.applied + 1); item; item = this.early.get(this.applied + 1)) {
      this.early.delete(++this.applied);
      this.apply(item);
      out.push(item);
    }
    return out;
  }

  /**
   * Gives up on the missing numbers: an answer that carried them was lost, or the host had the chat open before this
   * copy (its `n` then goes on from there). Items are handed out once, so they never come; {@link refresh} after it.
   *
   * @returns The held items, now applied.
   */
  skipGap(): HostItem[] {
    if (!this.early.size) return [];
    this.applied = Math.min(...this.early.keys()) - 1;
    return [...this.take([]), ...this.skipGap()];
  }

  /**
   * Takes what `open` answers for an already open chat: the current record, queue and whether it is busy.
   *
   * @param opened - What `open` answered.
   */
  refresh(opened: HostOpened): void {
    this.record = opened.record;
    this.messages = [...(opened.record.messages ?? [])];
    this.queue = opened.queue ?? this.queue;
    for (const e of opened.record.events ?? []) this.add(e);
    this.ran(opened.busy);
  }

  /**
   * The host dropped the chat (it restarted) and it was opened again: everything starts over, `n` included.
   *
   * @param opened - What `open` answered.
   */
  reopened(opened: HostOpened): void {
    this.applied = 0;
    this.early.clear();
    this.approvals.clear();
    this.questions.clear();
    this.events.length = 0;
    this.events.push(...(opened.record.events ?? []));
    this.refresh(opened);
  }

  private apply(item: HostItem): void {
    if (item.run) this.ran(true);
    if (item.queue) this.queue = item.queue;
    if (item.event) this.add(item.event);
    if (item.message) this.messages.push(item.message);
    if (item.answered) {
      if ("requestId" in item.answered) this.approvals.delete(item.answered.requestId);
      else this.questions.delete(item.answered.questionId);
      this.restatus();
    }
    if (item.saved) this.record.updatedAt = item.saved.updatedAt;
  }

  /**
   * A run began or ended (`run`, `begin`, `done`).
   *
   * @param busy - Whether one is under way now.
   */
  ran(busy: boolean): void {
    this.busy = busy;
    this.restatus();
  }

  /**
   * Adds events the host has numbered: its own, or the app's appends as confirmed. One it already has is left alone.
   *
   * @param e - With the host's `seq` and `at`.
   */
  add(e: AgentEvent): void {
    let i = this.events.length;
    while (i > 0 && this.events[i - 1]!.seq > e.seq) i--;
    if (this.events[i - 1]?.seq === e.seq) return;
    this.events.splice(i, 0, e);
    if (e.type === "approval_request") this.approvals.add(e.requestId);
    else if (e.type === "approval_result") this.approvals.delete(e.requestId);
    else if (e.type === "question") this.questions.add(e.questionId);
    else if (e.type === "answer") this.questions.delete(e.questionId);
    this.restatus();
  }

  private restatus(): void {
    const next = !this.busy ? "idle" : this.approvals.size || this.questions.size ? "waiting" : "running";
    if (next !== this.status) this.since = this.now();
    this.status = next;
  }

  /** @returns The copy's status and waiting cards, as a session tells them. */
  info(): ReturnType<LiveView["info"]> {
    return { status: this.status, statusSince: this.since, modelId: this.record.modelId, pendingApprovals: [...this.approvals], pendingQuestions: [...this.questions] };
  }
}
