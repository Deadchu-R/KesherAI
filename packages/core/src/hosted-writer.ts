/**
 * The app's run of a hosted chat. The session still runs the model and the tools; what it adds goes to kesherd as
 * `append` (the app writes no file of the chat), and the host's `run`, `stop`, `answered` and `queue` items are acted
 * on here. The app's loop only: `turn` (the loop in kesherd) is not used.
 */
import type { AgentSession } from "@kesher/agent";
import type { AgentEvent, AgentMessage } from "@kesher/shared";
import type { HostedLink } from "./hosted-link.js";
import type { HostedAnswer, HostedQueued, HostedRun, HostItem, HostOpened } from "./kesherd-session-host.js";

/** A message as it was sent: its parts too, since a session changes some in place. */
type Sent = readonly [AgentMessage, unknown, unknown];

const sentAs = (m: AgentMessage): Sent => [m, m.content, (m as { images?: unknown }).images];
const same = (a: Sent, m: AgentMessage | undefined): boolean => !!m && a[0] === m && a[1] === m.content && a[2] === (m as { images?: unknown }).images;

/** An event without what the host gives it, to find it in the host's record. */
const bareKey = ({ seq: _seq, at: _at, ...e }: AgentEvent): string => JSON.stringify(e);

/** What the writer needs of the chat's session. */
export type HostedSession = Pick<AgentSession, "events" | "messages" | "busy" | "queued" | "queuePaused" | "queueChanged" | "canSteer" | "emit" | "on" | "off">;

/** What only the app's manager can do with an item. */
export interface HostedActions {
  /** Starts the run the host asks for; resolves once the session has it (or will not). */
  run(run: HostedRun): Promise<void>;
  /** Stops the run and its helpers. */
  stop(): void;
  /** Resolves the card the session waits on. */
  answered(answer: HostedAnswer): void;
  saved(updatedAt: string): void;
  saveFailed(error: string): void;
}

/** Sends one hosted chat's session to the host. */
export class HostedWriter {
  private readonly known: WeakSet<AgentEvent>;
  private sent: Sent[];
  /** Events whose `append` has had no answer yet: still on their way, so never ones a restarted host has lost. */
  private readonly pending = new Set<AgentEvent>();
  /** The host has a run of this chat under way. */
  private running: boolean;
  /** A `run` item is being prepared: the session is not busy yet. */
  private starting = false;
  private scheduled = false;
  private last: Promise<unknown> = Promise.resolve();
  private readonly changed = () => {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => void this.flush());
  };

  /**
   * @param link - The chat in the host.
   * @param session - Built from the record `open` answered.
   * @param actions - The manager's side.
   */
  constructor(
    private readonly link: HostedLink,
    private readonly session: HostedSession,
    private readonly actions: HostedActions,
  ) {
    // The session was built from the copy: same items. What it added while being built (cards it expired) is sent.
    this.known = new WeakSet(link.chat.events);
    this.sent = link.chat.messages.map(sentAs);
    this.running = false;
    session.on("event", this.changed);
    link.onItem((item) => this.act(item));
    link.onReopen((opened) => this.resync(opened));
  }

  /**
   * Sends what the session has added since the last time, and says that a run began or ended.
   *
   * @returns When the host has answered all of it.
   */
  flush(): Promise<void> {
    this.scheduled = false;
    const { session, link } = this;
    if (session.busy && !this.running) {
      this.running = true;
      link.chat.ran(true);
      this.ask({ cmd: "begin", steerable: session.canSteer });
    }
    this.append();
    if (this.running && !this.starting && !session.busy) {
      this.running = false;
      link.chat.ran(false);
      // A steering message the run ended before taking goes back to the host's queue.
      const left = session.queued.filter((q) => q.steer);
      if (left.length) session.queued = session.queued.filter((q) => !q.steer);
      this.ask({ cmd: "done" });
      for (const q of left) this.ask({ cmd: "send", body: { text: q.text }, ...(q.data ? { options: q.data } : {}) });
    }
    return this.last.then(() => undefined);
  }

  /** Stops watching the session. */
  detach(): void {
    this.session.off("event", this.changed);
  }

  private ask(command: Parameters<HostedLink["command"]>[0]): ReturnType<HostedLink["command"]> {
    const answer = this.link.command(command).then((a) => {
      if (!a || a.status >= 400) console.warn(`[session-host] ${this.link.id}: ${command.cmd} ${a ? `refused (${a.status})` : "had no answer"}`);
      return a;
    });
    this.last = answer.catch(() => undefined);
    return answer;
  }

  private append(): void {
    const { session, link } = this;
    let events = session.events.filter((e) => e.seq > 0 && !this.known.has(e));
    for (const e of events) this.known.add(e);
    // The host adds `regenerated` itself before it asks to answer again.
    events = events.filter((e) => e.type !== "regenerated");
    let messages: AgentMessage[] = [];
    if (this.sent.some((m, i) => !same(m, session.messages[i]))) {
      // Compaction or "another answer" took messages away, or one already sent was changed.
      const all = [...session.messages];
      link.chat.messages = all;
      this.ask({ cmd: "replace", messages: all });
    } else messages = session.messages.slice(this.sent.length);
    this.sent = session.messages.map(sentAs);
    if (!events.length && !messages.length) return;
    const bare = events.map(({ seq: _seq, at: _at, ...e }) => e);
    for (const e of events) this.pending.add(e);
    void this.ask({ cmd: "append", events: bare, messages }).then((a) => {
      for (const e of events) this.pending.delete(e);
      if (!a || a.status >= 400) return;
      const stamped = (a.body as { events?: AgentEvent[] } | undefined)?.events ?? [];
      stamped.forEach((s, i) => {
        const own = events[i];
        link.chat.add(own ? Object.assign(own, { seq: s.seq, at: s.at }) : s);
      });
      // A `replace` made meanwhile (a reopened host) may hold them already.
      link.chat.messages.push(...messages.filter((m) => !link.chat.messages.includes(m)));
    });
  }

  /** A host that opened the chat again has its file: what it had not written yet goes to it once more. */
  private resync(opened: HostOpened): Promise<void> {
    const { session } = this;
    // The new host knows of no run and no queue: a run under way is told first, so what waited queues behind it.
    if (this.running) this.ask({ cmd: "begin", steerable: session.canSteer });
    const waiting = this.running || !session.queuePaused ? session.queued.filter((q) => !q.steer) : [];
    for (const q of waiting) this.ask({ cmd: "send", body: { text: q.text }, prepared: q.text, ...(q.data ? { options: q.data } : {}) });
    const have = new Map<string, number>();
    for (const e of opened.record.events ?? []) have.set(bareKey(e), (have.get(bareKey(e)) ?? 0) + 1);
    const lost = session.events.filter((e) => {
      if (e.seq <= 0 || !this.known.has(e) || this.pending.has(e) || e.type === "regenerated") return false;
      const n = have.get(bareKey(e)) ?? 0;
      have.set(bareKey(e), n - 1);
      return n <= 0;
    });
    for (const e of lost) this.known.delete(e);
    if (JSON.stringify(opened.record.messages ?? []) !== JSON.stringify(session.messages)) this.sent = [sentAs({ role: "user", content: "" })];
    this.append();
    return this.last.then(() => undefined);
  }

  private act(item: HostItem): void {
    const { session } = this;
    if (item.event) {
      this.known.add(item.event);
      (session.events as AgentEvent[]).push(item.event);
      session.emit("event", item.event);
    }
    if (item.message) {
      (session.messages as AgentMessage[]).push(item.message);
      this.sent.push(sentAs(item.message));
    }
    if (item.run) this.start(item.run);
    if (item.stop) {
      this.actions.stop();
      this.changed();
    }
    if (item.answered) this.actions.answered(item.answered);
    if (item.queue) this.queued(item.queue.list, item.queue.paused);
    if (item.saved) this.actions.saved(item.saved.updatedAt);
    if (item.saveFailed) this.actions.saveFailed(item.saveFailed.error);
  }

  private start(run: HostedRun): void {
    this.running = true;
    this.starting = true;
    void this.actions
      .run(run)
      .catch((e: Error) => {
        console.warn(`[session-host] ${this.link.id}: the run did not start: ${e.message}`);
        // The app started a run of its own just then: the message goes back to wait its turn.
        if (this.session.busy && !run.again) void this.ask({ cmd: "send", body: { text: run.text }, prepared: run.text, ...(run.options ? { options: run.options } : {}) });
      })
      .finally(() => {
        this.starting = false;
        void this.flush();
      });
  }

  /**
   * Shows the host's queue on the session. Steering messages are taken from the host and marked on the session, which
   * reads them before its next step; the marked ones stay until it has.
   */
  private queued(list: HostedQueued[], paused: boolean): void {
    const { session } = this;
    const taken = session.queued.filter((q) => q.steer);
    session.queued = [...taken, ...list.map(({ steer: _steer, ...q }) => q)];
    session.queuePaused = paused;
    session.queueChanged();
    if (!session.busy || !list.some((q) => q.steer)) return;
    void this.ask({ cmd: "steer.take" }).then((a) => {
      const messages = (a?.body as { messages?: HostedQueued[] } | undefined)?.messages ?? [];
      if (!messages.length) return;
      const ids = new Set(messages.map((m) => m.id));
      session.queued = [...messages.map((m) => ({ ...m, steer: true })), ...session.queued.filter((q) => !ids.has(q.id))];
      session.queueChanged();
    });
  }
}
