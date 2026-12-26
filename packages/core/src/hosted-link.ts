/**
 * The app's connection to one chat kesherd's `SessionHost` owns: its commands go one at a time, a `next` loop takes the
 * items, and both feed the pushed copy (hosted-chat.ts). A chat the host dropped is opened again.
 */
import type { HostedChat } from "./hosted-chat.js";
import type { HostAnswer, HostItem, SessionHostClient } from "./kesherd-session-host.js";

/** A command of the interface. */
export type HostCommand = { cmd: string } & Record<string, unknown>;

/** How long the loop waits after no answer, or after an empty one that came at once (tests shorten it). */
export interface LinkTimes {
  retryMs: number;
  idleMs: number;
}

const TIMES: LinkTimes = { retryMs: 1000, idleMs: 200 };

/** How many `next` answers a missing item gets before it is given up on. */
const GAP_PATIENCE = 2;

/** One hosted chat's commands and items. */
export class HostedLink {
  private lane: Promise<unknown> = Promise.resolve();
  private commands = 0;
  private reopening?: Promise<boolean> | undefined;
  private readonly closed = new AbortController();
  private readonly listeners: Array<(item: HostItem) => void> = [];
  private readonly held: HostItem[] = [];

  /**
   * @param id - The chat.
   * @param chat - Its copy, from the `open` that was just answered.
   * @param client - The host.
   * @param times - The loop's waits.
   */
  constructor(
    readonly id: string,
    readonly chat: HostedChat,
    private readonly client: SessionHostClient,
    private readonly times: LinkTimes = TIMES,
  ) {
    void this.pump();
  }

  /**
   * Who acts on the items, in order, after the copy has them. Items that came before the first one are kept for it.
   *
   * @param listener - Called once for each item.
   */
  onItem(listener: (item: HostItem) => void): void {
    this.listeners.push(listener);
    this.deliver(this.held.splice(0));
  }

  /**
   * Sends a command after the ones before it. A chat the host no longer holds is opened and the command sent once more
   * (nothing was done the first time). No answer is not retried: the command may have been done.
   *
   * @param command - The command.
   * @returns The answer, or undefined when there was none.
   */
  command(command: HostCommand): Promise<HostAnswer | undefined> {
    // `retry` answers only after the run's `done`, which is a command too: it cannot wait in the lane.
    const run = (command.cmd === "retry" ? Promise.resolve() : this.lane).then(async () => {
      if (this.closed.signal.aborted) return undefined;
      this.commands++;
      try {
        let answer = await this.client.command(this.id, command);
        if (answer === "not-open" && (await this.reopen())) answer = await this.client.command(this.id, command);
        if (!answer || answer === "not-open") return undefined;
        this.deliver(this.chat.take(answer.items));
        return answer;
      } finally {
        this.commands--;
      }
    });
    if (command.cmd !== "retry") this.lane = run.catch(() => undefined);
    return run;
  }

  /**
   * Ends the link after the commands asked so far.
   *
   * @param discard - The chat was deleted: the host writes nothing.
   */
  async close(discard = false): Promise<void> {
    await this.lane;
    this.closed.abort();
    await this.client.close(this.id, discard);
  }

  private deliver(items: HostItem[]): void {
    if (!this.listeners.length) {
      this.held.push(...items);
      return;
    }
    for (const item of items) {
      for (const listener of this.listeners) {
        try {
          listener(item);
        } catch (e) {
          console.warn(`[session-host] ${this.id}: item ${item.n}: ${(e as Error).message}`);
        }
      }
    }
  }

  private reopen(): Promise<boolean> {
    return (this.reopening ??= (async () => {
      const opened = await this.client.open(this.id);
      if (typeof opened !== "object") return false;
      this.chat.reopened(opened);
      return true;
    })().finally(() => (this.reopening = undefined)));
  }

  private async pump(): Promise<void> {
    const pause = (ms: number) =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, ms);
        timer.unref?.();
      });
    let missed = 0;
    while (!this.closed.signal.aborted) {
      const asked = Date.now();
      const items = await this.client.next(this.id, undefined, this.closed.signal).catch(() => undefined);
      if (this.closed.signal.aborted) return;
      if (items === "not-open") {
        if (!(await this.reopen())) await pause(this.times.retryMs);
        continue;
      }
      if (!items) {
        await pause(this.times.retryMs);
        continue;
      }
      this.deliver(this.chat.take(items));
      // A command still in flight may bring the missing one.
      missed = this.chat.gap && !this.commands ? missed + 1 : 0;
      if (missed >= GAP_PATIENCE) {
        missed = 0;
        this.deliver(this.chat.skipGap());
        const opened = await this.client.open(this.id);
        if (typeof opened === "object") this.chat.refresh(opened);
      }
      if (!items.length && Date.now() - asked < this.times.idleMs) await pause(this.times.idleMs);
    }
  }
}
