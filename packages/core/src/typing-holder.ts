/**
 * The one holder of who is typing in a shared chat (`ChatLive`, shared-chat.ts). kesherd holds it when it is on
 * (port/chat_typing.rs; change both sides together); else the app does. It is never both: the first time kesherd is off
 * or does not answer, the app takes it and keeps it until it restarts (a beat shows for 5 seconds, so nothing is missed
 * for longer). Commands run one at a time, so a stop never overtakes its beat. Who may ask stays with the routes, and
 * the answer being written stays in `ChatLive`: the app runs the model's turn.
 */
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import type { ChatLive } from "./shared-chat.js";

/** Who is typing in a chat now. */
export interface TypingNow {
  /** The guests' names. */
  typing: string[];
  ownerTyping: boolean;
}

/** The holder of one app's typing beats. */
export class TypingHolder {
  /** True once the app holds them; it then does so until it restarts. */
  private here = false;
  private turn: Promise<unknown> = Promise.resolve();
  /** Who has a beat on its way. */
  private readonly beating = new Set<string>();
  /** When each one's last beat in each chat was taken. */
  private readonly beats = new Map<string, number>();

  /**
   * @param dataDir - The app's data folder.
   * @param live - The app's own.
   * @param kesherd - Whether and where kesherd runs, asked at each command (none: never).
   */
  constructor(
    private readonly dataDir: string,
    private readonly live: ChatLive,
    private readonly kesherd?: () => KesherdPortOptions | undefined,
  ) {}

  /** {@link ChatLive.beat}; false at once while their last one is on its way, or within a second of it in this chat. */
  async beat(chat: string, who: string, name: string): Promise<boolean> {
    const key = `${chat}|${who}`;
    const now = Date.now();
    if (this.beating.has(who) || now - (this.beats.get(key) ?? -Infinity) < 1000) return false;
    if (this.beats.size > 500) for (const [k, at] of this.beats) if (now - at >= 1000) this.beats.delete(k);
    this.beats.set(key, now);
    this.beating.add(who);
    try {
      return await this.run({ op: "beat", chat, who, name }, (a) => a.ok === true, () => this.live.beat(chat, who, name));
    } finally {
      this.beating.delete(who);
    }
  }

  /** {@link ChatLive.stop}. */
  async stop(chat: string, who: string): Promise<void> {
    await this.run({ op: "stop", chat, who }, () => undefined, () => this.live.stop(chat, who));
  }

  /** The names typing (without `except`) and whether the owner is. */
  read(chat: string, except?: string): Promise<TypingNow> {
    return this.run(
      { op: "read", chat, except },
      (a) => ({ typing: a.typing as string[], ownerTyping: a.owner === true }),
      () => ({ typing: this.live.typingIn(chat, except), ownerTyping: this.live.ownerTyping(chat) }),
    );
  }

  private run<T>(command: object, theirs: (answer: Record<string, unknown>) => T, mine: () => T): Promise<T> {
    const next = this.turn.then(async () => {
      if (!this.here) {
        const answer = await this.ask(command);
        if (answer) return theirs(answer);
        this.here = true;
      }
      return mine();
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** kesherd's answer; undefined when the app must hold them. */
  private async ask(command: object): Promise<Record<string, unknown> | undefined> {
    const o = this.kesherd?.();
    if (!o) return undefined;
    try {
      const r = await askKesherdStore("POST", "/store/typing", command, this.dataDir, o);
      return r?.status === 200 ? (JSON.parse(r.body) as Record<string, unknown>) : undefined;
    } catch {
      // Whether it was done is not known; that state is not read again.
      return undefined;
    }
  }
}
