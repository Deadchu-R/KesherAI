/**
 * The chats the app holds through kesherd's `SessionHost` (docs/KESHERD.md "3.7.4 part 1"): opens them there, keeps the
 * pushed copy and the writer of each, and gives a chat back. Empty unless the manager was given a host, which nothing
 * does yet: the switch comes later.
 */
import type { Conversation } from "@kesher/shared";
import { HostedChat, type LiveView } from "./hosted-chat.js";
import { HostedLink, type HostCommand, type LinkTimes } from "./hosted-link.js";
import { HostedWriter, type HostedActions, type HostedSession } from "./hosted-writer.js";
import type { HostAnswer, HostedQueued, SessionHostClient } from "./kesherd-session-host.js";
import type { Library } from "./library.js";

/** A chat's members that are not set by a command: they go as `append` and `replace`, or are the host's. */
const NOT_MEMBERS = new Set(["id", "messages", "events", "updatedAt"]);

interface Hosted {
  link: HostedLink;
  writer?: HostedWriter;
}

/** What the hosted chats need of the library. */
export type HeldLibrary = Pick<Library, "holdElsewhere" | "noteElsewhere">;

/** The hosted chats of one manager. */
export class HostedChats {
  private readonly chats = new Map<string, Hosted>();
  /** Chats being given back: an open of one waits, or it would get the link that is closing. */
  private readonly closing = new Map<string, Promise<void>>();

  /**
   * @param host - The host, asked at each open; undefined while it is not to be used.
   * @param library - Told which chats are held.
   * @param times - The links' waits (tests).
   */
  constructor(
    private readonly host: (() => SessionHostClient | undefined) | undefined,
    private readonly library: HeldLibrary,
    private readonly times?: LinkTimes,
  ) {}

  /** Whether the chat is held. */
  has(id: string): boolean {
    return this.chats.has(id);
  }

  /** @returns The ids of the chats held now. */
  ids(): string[] {
    return [...this.chats.keys()];
  }

  /** The pushed copy, for whoever reads a live chat. */
  view(id: string): LiveView | undefined {
    return this.chats.get(id)?.link.chat;
  }

  /** The host's queue of the chat. */
  queue(id: string): HostedQueued[] {
    return this.chats.get(id)?.link.chat.queue.list ?? [];
  }

  /**
   * Opens a chat in the host, when there is one and it takes the chat.
   *
   * @param id - Conversation id.
   * @returns The chat to build its session from; undefined when the app keeps it.
   */
  async open(id: string): Promise<Conversation | undefined> {
    await this.closing.get(id)?.catch(() => undefined);
    const client = this.host?.();
    if (!client) return undefined;
    if (!this.chats.has(id)) {
      // A restarted app closes first: kesherd may still hold the run of the app before it.
      await client.close(id);
      const opened = await client.open(id);
      if (typeof opened !== "object") return undefined;
      const link = new HostedLink(id, new HostedChat(opened), client, this.times);
      this.chats.set(id, { link });
      this.library.holdElsewhere(id, { read: () => this.read(link), write: (c) => this.write(link, c) });
    }
    return this.read(this.chats.get(id)!.link);
  }

  /**
   * Connects the chat's session: what it adds is appended, and the host's items act on it.
   *
   * @param id - A chat {@link open} took.
   * @param session - Built from what `open` returned.
   * @param actions - The manager's side.
   */
  attach(id: string, session: HostedSession, actions: Omit<HostedActions, "saved" | "saveFailed">): void {
    const hosted = this.chats.get(id);
    if (!hosted || hosted.writer) return;
    const { link } = hosted;
    hosted.writer = new HostedWriter(link, session, {
      ...actions,
      saved: () => this.library.noteElsewhere(this.read(link)),
      // Not a note in the chat: that would be one more change to save.
      saveFailed: (error) => console.warn(`[session-host] ${id}: not saved: ${error}`),
    });
    void hosted.writer.flush();
  }

  /** Sends a command of the chat; undefined when the chat is not hosted or there was no answer. */
  async command(id: string, command: HostCommand): Promise<HostAnswer | undefined> {
    return this.chats.get(id)?.link.command(command);
  }

  /** Sends what the session has added and waits for the host's answers. */
  async flush(id: string): Promise<void> {
    await this.chats.get(id)?.writer?.flush();
  }

  /**
   * Gives a chat back: the host writes what is left and drops it.
   *
   * @param id - Conversation id.
   * @param discard - The chat is being deleted: nothing more is written.
   */
  async release(id: string, discard = false): Promise<void> {
    const hosted = this.chats.get(id);
    if (!hosted) return this.closing.get(id);
    const done = (async () => {
      if (!discard) await hosted.writer?.flush();
      hosted.writer?.detach();
      await hosted.link.close(discard);
      this.chats.delete(id);
      this.library.holdElsewhere(id);
    })().finally(() => this.closing.delete(id));
    this.closing.set(id, done);
    return done;
  }

  private read(link: HostedLink): Conversation {
    const { record, events, messages } = link.chat;
    return { ...record, events: [...events], messages: [...messages] };
  }

  private async write(link: HostedLink, c: Conversation): Promise<void> {
    const before = link.chat.record as unknown as Record<string, unknown>;
    const after = c as unknown as Record<string, unknown>;
    const members: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (NOT_MEMBERS.has(key) || JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
      members[key] = after[key] ?? null;
    }
    if (!Object.keys(members).length) return;
    const answer = await link.command({ cmd: "set", members });
    if (!answer || answer.status >= 400) throw new Error("kesherd did not take the chat's change.");
    link.chat.record = { ...c, events: link.chat.record.events, messages: link.chat.record.messages };
  }
}
