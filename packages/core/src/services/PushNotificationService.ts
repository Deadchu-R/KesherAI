/**
 * PushNotificationService: a thin facade over `PhonePush` for routes that
 * deliver push approvals to paired phone apps (see phone-push.ts).
 *
 * It knows whether any phone can receive a note right now (a live SSE
 * connection or a UnifiedPush address), sends PhoneMessages to every paired
 * device, and records approvals so the routes can answer with the outcome.
 */
import type { PhonePush, PhoneMessage } from "../phone-push.js";
import type { Note } from "../notify.js";

/** One approval a phone answered (or that timed out). */
export interface PushApproval {
  /** The ask's id (a chat, a run…), also the notification's id. */
  id: string;
  /** Which label the phone pressed, or "timeout". */
  action: string;
  /** When it was answered (ms). */
  at: number;
}

/** How long an approval stays answerable after it is sent (ms). */
const APPROVAL_TTL_MS = 5 * 60_000;

/**
 * Sends push approvals to paired phone apps and keeps their answers.
 */
export class PushNotificationService {
  /** Open asks, by id, waiting for a phone's answer. */
  private readonly pending = new Map<string, { ask: PhoneMessage; resolve: (a: PushApproval) => void; timer: NodeJS.Timeout }>();
  /** Answered asks, newest last, pruned to a few hundred. */
  private readonly answered: PushApproval[] = [];

  constructor(private readonly phonePush: PhonePush) {}

  /** @returns Whether at least one phone app can get a note right now. */
  hasReceivers(): boolean {
    return this.phonePush.hasReceivers();
  }

  /**
   * Sends an approval ask to every paired phone app.
   *
   * @param m - The message (its `id` names the approval; `actions` are its buttons).
   * @returns Whether at least one phone got it.
   */
  async ask(m: PhoneMessage): Promise<boolean> {
    return this.phonePush.deliver(m);
  }

  /**
   * Sends a note converted from a Notifier note (phone-push.ts already maps it).
   *
   * @param n - The note.
   * @returns Whether at least one phone got it.
   */
  async sendNote(n: Note): Promise<boolean> {
    const { phoneMessage } = await import("../phone-push.js");
    return this.phonePush.deliver(phoneMessage(n));
  }

  /**
   * Waits for the phone to answer an ask (or its TTL to pass).
   *
   * @param id - The ask's id.
   * @returns The approval, with action "timeout" when nothing pressed in time.
   */
  async awaitApproval(id: string): Promise<PushApproval> {
    const existing = this.answered.slice().reverse().find((a) => a.id === id);
    if (existing) return existing;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.record({ id, action: "timeout", at: Date.now() });
        resolve({ id, action: "timeout", at: Date.now() });
      }, APPROVAL_TTL_MS);
      timer.unref?.();
      this.pending.set(id, { ask: { t: "show", id }, resolve, timer });
    });
  }

  /**
   * Records a phone's answer to an ask.
   *
   * @param id - The ask's id.
   * @param action - The button label the phone pressed.
   * @returns Whether a waiting ask was resolved.
   */
  approve(id: string, action: string): boolean {
    const p = this.pending.get(id);
    this.record({ id, action, at: Date.now() });
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve({ id, action, at: Date.now() });
    return true;
  }

  /** @returns The answered approvals, newest first. */
  answeredList(): PushApproval[] {
    return this.answered.slice().reverse();
  }

  /** Keeps the answered list bounded. */
  private record(a: PushApproval): void {
    this.answered.push(a);
    if (this.answered.length > 200) this.answered.splice(0, this.answered.length - 200);
  }
}
