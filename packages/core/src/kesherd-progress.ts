/**
 * The live progress notes on the phone for runs of the engine in kesherd: the engine tells each change of a task, and
 * the app keeps the same tickers (inbox-progress.ts) its own runner keeps.
 */
import type { InboxTaskView } from "@kesher/shared";
import { progressRef, ProgressTicker, type ProgressNote, type ProgressTask } from "./inbox-progress.js";

/** The executors whose runs have a live note. */
const WITH_NOTE = new Set<InboxTaskView["runBy"]>(["antigravity", "ghostcli", "opencode", "codex", "claude"]);
/** Finished tasks kept for the estimate of the time left. */
const PAST_KEPT = 50;

/** One ticker per running task. */
export class ProgressNotes {
  private readonly live = new Map<string, { task: ProgressTask; ticker: ProgressTicker }>();
  private readonly crowd = new Set<ProgressTicker>();
  private past: InboxTaskView[] = [];

  /**
   * @param send - Delivers a note to the phone.
   * @param end - Clears a run's note when no end note replaced it.
   */
  constructor(private readonly send: (n: ProgressNote) => void, private readonly end: (ref: string) => void = () => undefined) {}

  /** @param task - A task as it is now. */
  seen(told: InboxTaskView): void {
    // A task file may leave these out; the estimate reads both.
    const task: InboxTaskView = { ...told, goal: told.goal ?? "", acceptance: told.acceptance ?? "" };
    const on = WITH_NOTE.has(task.runBy) && (task.status === "running" || task.status === "needs-approval");
    const old = this.live.get(task.id);
    if (!on) {
      if (task.endedAt) this.past = [...this.past.filter((t) => t.id !== task.id), task].slice(-PAST_KEPT);
      if (!old) return;
      old.ticker.stop();
      this.live.delete(task.id);
      return this.end(progressRef(task.id));
    }
    if (old && old.task.runBy === task.runBy) {
      old.task = task;
      return old.ticker.tick();
    }
    old?.ticker.stop();
    const entry = {} as { task: ProgressTask; ticker: ProgressTicker };
    entry.task = task;
    entry.ticker = new ProgressTicker(() => ({ t: entry.task, past: this.past }), this.send, Date.now, this.crowd);
    this.live.set(task.id, entry);
    entry.ticker.start();
  }

  /** Stops every ticker; the next change of a running task starts its own again. */
  stop(): void {
    for (const { ticker } of this.live.values()) ticker.stop();
    this.live.clear();
  }
}
