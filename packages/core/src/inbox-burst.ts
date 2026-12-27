/**
 * Coalesces the "new task" phone pushes of the task inbox into one digest per burst.
 *
 * A research report can add several tasks in the same second; each used to push "📥 A new task in the inbox" and, for
 * an Antigravity task, "✦ Run this task in Antigravity?". Here every such event is collected for a short window after
 * the first one; then ONE push goes out: the task's own notification when the burst holds a single task (Run buttons
 * kept), otherwise a digest ("📥 8 משימות חדשות"). At most one push leaves per `minGapMs`; events that arrive in
 * between roll into the next one. Nothing here runs a task: the per-task Run asks stay in the app (inbox page and
 * approval list); only their phone pushes are merged.
 */
import { fromHe } from "./ui-lang.js";

/** One new task, as the burst sees it. */
export interface BurstEvent {
  /** Task id (a task counts once even if it raises both kinds of event). */
  id: string;
  title: string;
  /** "ask": waits for the user's Run on Antigravity; "auto": runs by itself or waits in a line. */
  kind: "ask" | "auto";
  /** The task's own notification, sent as is when it is alone in its burst. */
  single: () => void;
}

/** The digest's text. */
export interface BurstDigest {
  /** Some of the tasks wait for a Run tap: the digest is worth the phone; only automatic tasks stay on the computer. */
  phone?: boolean;
  title: string;
  body: string;
  path: string;
}

/**
 * The digest push for several tasks.
 *
 * @param events - The collected events (distinct tasks).
 * @returns Title, body (counts by kind, then the first two shortened titles) and the inbox page.
 */
export function digestOf(events: BurstEvent[]): BurstDigest {
  const ask = events.filter((e) => e.kind === "ask").length;
  const auto = events.length - ask;
  const counts = [ask ? fromHe(`${ask} מחכות ל-Antigravity`, `${ask} waiting for Antigravity`) : "", auto ? fromHe(`${auto} אוטומטיות`, `${auto} automatic`) : ""].filter(Boolean).join(" · ");
  const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);
  const names = events.slice(0, 2).map((e) => short(e.title)).join("; ");
  return { title: fromHe(`📥 ${events.length} משימות חדשות`, `📥 ${events.length} new tasks`), body: `${counts}\n${names}${events.length > 2 ? "…" : ""}`, path: "#/task-inbox", ...(ask ? { phone: true } : {}) };
}

/** Collects events and sends one push per burst (see the file comment). */
export class NotifyBurst {
  private events: BurstEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastSent = Number.NEGATIVE_INFINITY;

  /**
   * @param send - Sends a digest push.
   * @param windowMs - How long after the first event to collect (0: no coalescing, every event goes at once).
   * @param minGapMs - The least time between two pushes.
   * @param now - The clock.
   */
  constructor(
    private readonly send: (d: BurstDigest) => void,
    private readonly windowMs: number,
    private readonly minGapMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Adds an event; a task already collected is only upgraded (an ask wins over auto). */
  add(e: BurstEvent): void {
    if (this.windowMs <= 0) return e.single();
    const have = this.events.find((x) => x.id === e.id);
    if (have) {
      if (e.kind === "ask") Object.assign(have, e);
      return;
    }
    this.events.push(e);
    if (this.timer) return;
    // The window opens at the first event, but never ends before the gap since the last push is over.
    const wait = Math.max(this.windowMs, this.lastSent + this.minGapMs - this.now());
    this.timer = setTimeout(() => this.flush(), wait);
    this.timer.unref?.();
  }

  /** Sends what is collected now (one task: its own push; several: the digest). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const events = this.events;
    this.events = [];
    if (!events.length) return;
    this.lastSent = this.now();
    if (events.length === 1) events[0]!.single();
    else this.send(digestOf(events));
  }

  /** Drops the pending timer (shutdown); collected events are not sent. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.events = [];
  }
}
