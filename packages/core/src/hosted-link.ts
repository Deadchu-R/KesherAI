/**
 * The app's connection to one chat kesherd's `SessionHost` owns: its commands go one at a time, a `next` loop takes the
 * items, and both feed the pushed copy (hosted-chat.ts). A chat the host dropped is opened again.
 *
 * `next` is asked for no wait: kesherd takes few connections at once, and every item an app's chat gets follows one of
 * its own commands (or the write that follows one).
 */
import { randomUUID } from "node:crypto";
import type { HostedChat } from "./hosted-chat.js";
import type { HostAnswer, HostItem, HostOpened, SessionHostClient } from "./kesherd-session-host.js";

/** A command of the interface. */
export type HostCommand = { cmd: string } & Record<string, unknown>;

/** How long the loop waits after no answer, and between asks of a chat that was just used (tests shorten it). */
export interface LinkTimes {
  retryMs: number;
  idleMs: number;
}

const TIMES: LinkTimes = { retryMs: 1000, idleMs: 200 };

/** A chat with no command for this long is asked this rarely: it has only a late write left to tell. */
const QUIET_MS = 2000;

/** How often a command with no answer is sent again, under its own id: the host does it once. */
const RESENDS = 2;

/** How many `next` answers a missing item gets before it is given up on. */
const GAP_PATIENCE = 2;

/** One hosted chat's commands and items. */
export class HostedLink {
  private lane: Promise<unknown> = Promise.resolve();
  private commands = 0;
  private reopening?: Promise<boolean> | undefined;
  private readonly closed = new AbortController();
  private listener: ((item: HostItem) => void) | undefined;
  private resync: ((opened: HostOpened) => Promise<void>) | undefined;
  private readonly held: HostItem[] = [];
  private used = Date.now();
  private wake: (() => void) | undefined;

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
   * @param listener - Called once for each item; it takes the place of an earlier one.
   */
  onItem(listener: (item: HostItem) => void): void {
    this.listener = listener;
    this.deliver(this.held.splice(0));
  }

  /**
   * Who tells a host that lost the chat (it restarted, or another writer changed the file) what it no longer has.
   *
   * @param resync - Given what the host has now; it sends the commands.
   */
  onReopen(resync: (opened: HostOpened) => Promise<void>): void {
    this.resync = resync;
  }

  /**
   * Sends a command after the ones before it. A chat the host no longer holds is opened and the command sent once more
   * (nothing was done the first time). One with no answer is sent again under the same id, which the host does once;
   * not after it reopened the chat, where it no longer knows the id.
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
        const sent = { ...command, commandId: randomUUID() };
        let answer = await this.client.command(this.id, sent);
        if (answer === "not-open" && (await this.reopen())) answer = await this.client.command(this.id, sent);
        // `retry` holds its answer for a long run: sent twice it could answer again twice.
        for (let i = 0; answer === undefined && command.cmd !== "retry" && i < RESENDS && !this.closed.signal.aborted; i++) {
          await this.pause(this.times.retryMs);
          answer = await this.client.command(this.id, sent);
        }
        if (!answer || answer === "not-open") return undefined;
        this.deliver(this.chat.take(answer.items));
        return answer;
      } finally {
        this.commands--;
        this.used = Date.now();
        this.wake?.();
      }
    });
    if (command.cmd !== "retry") this.lane = run.catch(() => undefined);
    return run;
  }

  /**
   * Ends the link after the commands asked so far.
   *
   * @param discard - The chat was deleted: the host writes nothing.
   * @returns Whether the host confirmed that it holds the chat no more.
   */
  async close(discard = false): Promise<boolean> {
    await this.lane;
    this.closed.abort();
    this.wake?.();
    return this.client.close(this.id, discard);
  }

  private deliver(items: HostItem[]): void {
    if (!this.listener) {
      this.held.push(...items);
      return;
    }
    for (const item of items) {
      try {
        this.listener(item);
      } catch (e) {
        console.warn(`[session-host] ${this.id}: item ${item.n}: ${(e as Error).message}`);
      }
    }
  }

  private reopen(): Promise<boolean> {
    return (this.reopening ??= (async () => {
      const opened = await this.client.open(this.id);
      if (typeof opened !== "object") return false;
      this.chat.reopened(opened);
      // After the command being sent now, so nothing it brings is sent twice.
      const resync = this.resync;
      if (resync) {
        this.lane = this.lane.then(async () => {
          const now = await this.client.open(this.id);
          if (typeof now === "object") void resync(now);
        }).catch((e: Error) => console.warn(`[session-host] ${this.id}: ${e.message}`));
      }
      return true;
    })().finally(() => (this.reopening = undefined)));
  }

  private pause(ms: number): Promise<void> {
    return new Promise<void>((done) => {
      const end = () => {
        clearTimeout(timer);
        this.wake = undefined;
        done();
      };
      const timer = setTimeout(end, ms);
      timer.unref?.();
      this.wake = end;
    });
  }

  private async pump(): Promise<void> {
    let missed = 0;
    while (!this.closed.signal.aborted) {
      const items = await this.client.next(this.id, 0, this.closed.signal, this.chat.seen).catch(() => undefined);
      if (this.closed.signal.aborted) return;
      if (items === "not-open") {
        if (!(await this.reopen())) await this.pause(this.times.retryMs);
        continue;
      }
      if (!items) {
        await this.pause(this.times.retryMs);
        continue;
      }
      const applied = this.chat.take(items);
      this.deliver(applied);
      // A command still in flight may bring the missing one.
      missed = this.chat.gap && !this.commands ? missed + 1 : 0;
      if (missed >= GAP_PATIENCE) {
        missed = 0;
        this.deliver(this.chat.skipGap());
        const opened = await this.client.open(this.id);
        if (typeof opened === "object") this.chat.refresh(opened);
      }
      const quiet = !applied.length && !this.commands && Date.now() - this.used >= QUIET_MS;
      await this.pause(quiet ? QUIET_MS : this.times.idleMs);
    }
  }
}
