/**
 * The chats the app holds through kesherd's `SessionHost` (docs/KESHERD.md "3.7.4 part 1"): opens them there, keeps the
 * pushed copy and the writer of each, and gives a chat back. Empty unless the manager was given a host
 * (session-host-switch.ts, `kesherd.sessions`). Who writes a chat is settled at its first open and stays.
 */
import type { Conversation } from "@kesher/shared";
import { HostedChat, type LiveView } from "./hosted-chat.js";
import { HostedLink, type HostCommand, type LinkTimes } from "./hosted-link.js";
import { HostedWriter, type HostedActions, type HostedSession } from "./hosted-writer.js";
import type { HostAnswer, HostedQueued, SessionHostClient } from "./kesherd-session-host.js";
import { ChatSaveError } from "./kesherd-chats.js";
import type { Library } from "./library.js";

/** A chat's members that are not set by a command: they go as `append` and `replace`, or are the host's. */
const NOT_MEMBERS = new Set(["id", "messages", "events", "updatedAt"]);

interface Hosted {
  link: HostedLink;
  session?: HostedSession;
  writer?: HostedWriter;
}

/** What the hosted chats need of the library. */
export type HeldLibrary = Pick<Library, "handOver" | "holdElsewhere" | "noteElsewhere" | "savedElsewhere" | "takeBack" | "keepAside">;

/** The host to use; undefined while the app is to keep its chats. */
export type HostSource = () => SessionHostClient | undefined | Promise<SessionHostClient | undefined>;

/** The hosted chats of one manager. */
export class HostedChats {
  private readonly chats = new Map<string, Hosted>();
  /** Chats being given back: an open of one waits, or it would get the link that is closing. */
  private readonly closing = new Map<string, Promise<void>>();
  private readonly opening = new Map<string, Promise<Conversation | undefined>>();
  /** Chats the app keeps for this run: it may have written them, so the host never takes them later. */
  private readonly kept = new Set<string>();
  private ended = false;

  /**
   * @param host - The host, asked at each first open of a chat.
   * @param library - Told which chats are held.
   * @param times - The links' waits (tests).
   */
  constructor(
    private readonly host: HostSource | undefined,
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
   * @throws Error when the host was chosen and gave no answer: the app does not take the chat over by itself.
   */
  async open(id: string): Promise<Conversation | undefined> {
    await this.closing.get(id)?.catch(() => undefined);
    const running = this.opening.get(id);
    if (running) return running;
    const p = this.openNow(id).finally(() => this.opening.delete(id));
    this.opening.set(id, p);
    return p;
  }

  private async openNow(id: string): Promise<Conversation | undefined> {
    const held = this.chats.get(id);
    if (held) return this.read(held.link);
    if (this.ended || this.kept.has(id)) return undefined;
    const client = await this.host?.();
    if (!client || this.ended) {
      if (this.host) this.kept.add(id);
      return undefined;
    }
    const handed = await this.library.handOver(id, async () => {
      // A restarted app closes first: kesherd may still hold the run of the app before it.
      await client.close(id);
      const opened = await client.open(id);
      if (opened === undefined) throw new Error("kesherd did not answer. Try again in a moment.");
      if (typeof opened !== "object") {
        if (opened === "keep") this.kept.add(id);
        return;
      }
      const link = new HostedLink(id, new HostedChat(opened), client, this.times);
      this.chats.set(id, { link });
      this.library.holdElsewhere(id, { read: () => this.read(link), write: (c) => this.write(link, c) });
    });
    // A change not yet saved: the file is behind, so the app keeps the chat.
    if (!handed) this.kept.add(id);
    const link = this.chats.get(id)?.link;
    return link && this.read(link);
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
    if (!hosted || hosted.session === session) return;
    const { link } = hosted;
    // A session built again takes the earlier one's place.
    hosted.writer?.detach();
    hosted.session = session;
    hosted.writer = new HostedWriter(link, session, {
      ...actions,
      // Written: what follows the library's saves (Google Drive, the history) is told.
      saved: () => this.library.savedElsewhere(this.read(link)),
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
   * Gives a chat back: the host writes what is left and drops it. Without its word that it did, the chat as the app has
   * it is put aside too; the host writes nothing over a file that changed after this.
   *
   * @param id - Conversation id.
   * @param discard - The chat is being deleted: nothing more is written.
   */
  async release(id: string, discard = false): Promise<void> {
    // Only when one is under way: the chat is marked as closing with no wait, so no open slips in between.
    const opening = this.opening.get(id);
    if (opening) await opening.catch(() => undefined);
    const running = this.closing.get(id);
    if (running) return running;
    const hosted = this.chats.get(id);
    if (!hosted) return;
    const done = (async () => {
      if (!discard) await hosted.writer?.flush();
      hosted.writer?.detach();
      const closed = await hosted.link.close(discard);
      const { session, link } = hosted;
      this.chats.delete(id);
      this.library.holdElsewhere(id);
      if (discard) return;
      if (!closed) await this.library.keepAside({ ...this.read(link), ...(session ? { events: [...session.events], messages: [...session.messages] } : {}) });
      await this.library.takeBack(id);
    })().finally(() => this.closing.delete(id));
    this.closing.set(id, done);
    return done;
  }

  /** Gives every chat back and takes none again in this run (kesherd is being turned off). */
  async end(): Promise<void> {
    this.ended = true;
    await Promise.all([...this.opening.values()].map((p) => p.catch(() => undefined)));
    await Promise.all(this.ids().map((id) => this.release(id).catch((e: Error) => console.warn(`[session-host] ${id}: ${e.message}`))));
  }

  private read(link: HostedLink): Conversation {
    const { record, events, messages } = link.chat;
    return { ...record, events: [...events], messages: [...messages] };
  }

  private async write(link: HostedLink, c: Conversation): Promise<void> {
    const before = link.chat.record as unknown as Record<string, unknown>;
    const after = c as unknown as Record<string, unknown>;
    const members: Record<string, unknown> = {};
    const nulls: string[] = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (NOT_MEMBERS.has(key) || JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
      // In `members`, null takes a member off; one that is null in the chat (`projectId`) is named apart.
      if (after[key] === null) nulls.push(key);
      else members[key] = after[key] ?? null;
    }
    if (!Object.keys(members).length && !nulls.length) return;
    const answer = await link.command({ cmd: "set", members, ...(nulls.length ? { nulls } : {}) });
    // Tried again later, as any save the chats' owner did not confirm.
    if (!answer || answer.status >= 400) throw new ChatSaveError();
    // The stamp stays the host's: only it writes the file.
    const { events, messages, updatedAt } = link.chat.record;
    link.chat.record = { ...c, events, messages, updatedAt };
  }
}
