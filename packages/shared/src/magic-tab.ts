/**
 * Magic Tab: as-you-type suggestions for any text field (research: "As-you-type suggestions in any app", 07.12).
 *
 * The controller is UI-free: the host calls `input()` on every keystroke and `key()` on Tab/Esc, and draws the
 * ghost text it gets in `onSuggestion`. Rules:
 * - A request starts only after 220 ms without a keystroke (debounce).
 * - Every keystroke raises a monotonic epoch and aborts the request in flight; a completion that arrives for an
 *   older epoch (or for text that is no longer in the field) is dropped, so it never overwrites newer typing.
 * - Tab accepts the next word or the whole suggestion; Esc dismisses it; typing that does not follow the ghost text
 *   (divergence) dismisses it too.
 * - Password and secret fields never request or show a suggestion.
 */

/** What the host knows about the focused field (DOM-like attributes; all optional). */
export interface MagicTabField {
  type?: string;
  name?: string;
  id?: string;
  autocomplete?: string;
  /** Set by the host for fields it knows hold secrets (for example a masked key box). */
  secret?: boolean;
}

/** One completion request. `signal` aborts when a newer keystroke arrives. */
export interface MagicTabRequest {
  text: string;
  field: MagicTabField;
  epoch: number;
  signal: AbortSignal;
}

/** How Tab accepts: the next word only, or the whole suggestion. */
export type MagicTabAcceptMode = "word" | "full";

/** Settings for a MagicTabController. */
export interface MagicTabOptions {
  /** Returns the text to append after `text` ("" for none). */
  complete: (req: MagicTabRequest) => Promise<string>;
  /** Called with the ghost text to show, or null to hide it. */
  onSuggestion?: (suggestion: string | null) => void;
  /** Debounce in milliseconds (default 220). */
  debounceMs?: number;
  /** What Tab accepts (default "word"); `key("Tab", { full: true })` always accepts everything. */
  tabAccepts?: MagicTabAcceptMode;
  /** Timer functions (tests pass fakes). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** The host's answer to a key press: whether to swallow the key and what text to insert. */
export interface MagicTabKeyResult {
  handled: boolean;
  insert: string;
}

/** Default debounce between the last keystroke and a request, in milliseconds. */
export const MAGIC_TAB_DEBOUNCE_MS = 220;

const SECRET_NAME = /pass(word|wd|phrase)?|secret|token|api[-_ ]?key|private[-_ ]?key|otp|one[-_ ]?time|pin\b|cvv|cvc|ssn|credit[-_ ]?card|card[-_ ]?number/i;

/**
 * True when the field holds a password or another secret, so it must never get suggestions.
 * @param field The focused field's attributes.
 */
export function isSecretField(field: MagicTabField | undefined): boolean {
  if (!field) return false;
  if (field.secret) return true;
  if ((field.type ?? "").toLowerCase() === "password") return true;
  const ac = (field.autocomplete ?? "").toLowerCase();
  if (/password|one-time-code|cc-/.test(ac)) return true;
  return SECRET_NAME.test(field.name ?? "") || SECRET_NAME.test(field.id ?? "");
}

/**
 * The next word of a suggestion: leading spaces plus the word, including trailing punctuation.
 * @param suggestion The ghost text.
 */
export function nextWord(suggestion: string): string {
  const m = /^\s*\S+/.exec(suggestion);
  return m ? m[0] : suggestion;
}

/** Debounced, epoch-guarded as-you-type suggestion controller. */
export class MagicTabController {
  private readonly opts: MagicTabOptions;
  private readonly debounceMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private epochValue = 0;
  private text = "";
  private field: MagicTabField = {};
  private timer: unknown = null;
  private abort: AbortController | null = null;
  private ghost: string | null = null;

  /** @param opts The completion function, the display callback and optional tuning. */
  constructor(opts: MagicTabOptions) {
    this.opts = opts;
    this.debounceMs = opts.debounceMs ?? MAGIC_TAB_DEBOUNCE_MS;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** The current epoch (raised by every keystroke, acceptance and dismissal). */
  get epoch(): number {
    return this.epochValue;
  }

  /** The ghost text shown now, or null. */
  get suggestion(): string | null {
    return this.ghost;
  }

  /**
   * Reports the field's text after a keystroke. Cancels older work, keeps the ghost only when the new text
   * follows it, and schedules a request after the debounce.
   * @param text The full text before the cursor.
   * @param field The focused field's attributes.
   */
  input(text: string, field: MagicTabField = {}): void {
    const prev = this.text;
    this.cancelPending();
    this.text = text;
    this.field = field;
    if (isSecretField(field)) {
      this.show(null);
      return;
    }
    if (this.ghost !== null) {
      const typed = text.startsWith(prev) ? text.slice(prev.length) : null;
      if (typed !== null && typed.length > 0 && this.ghost.startsWith(typed) && typed.length < this.ghost.length) {
        this.show(this.ghost.slice(typed.length));
        return; // the user is typing the ghost text: keep it, no new request needed
      }
      this.show(null); // divergence
    }
    if (text.trim() === "") return;
    const epoch = this.epochValue;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.request(epoch);
    }, this.debounceMs);
  }

  /**
   * Handles a key press. Tab accepts (word or full, per `tabAccepts`), Esc dismisses. Without a suggestion, and
   * for other keys, nothing is handled so the key keeps its normal job (focus, closing a dialog).
   * @param key The KeyboardEvent key ("Tab", "Escape").
   * @param mods `shiftKey` leaves Tab to focus; `full` forces full acceptance.
   */
  key(key: string, mods: { shiftKey?: boolean; full?: boolean } = {}): MagicTabKeyResult {
    if (key === "Escape") {
      if (this.ghost === null) return { handled: false, insert: "" };
      this.dismiss();
      return { handled: true, insert: "" };
    }
    if (key === "Tab" && !mods.shiftKey && this.ghost !== null) {
      const insert = mods.full ? this.acceptFull() : this.opts.tabAccepts === "full" ? this.acceptFull() : this.acceptWord();
      return { handled: true, insert };
    }
    return { handled: false, insert: "" };
  }

  /** Accepts the next word of the ghost text and returns the text to insert. */
  acceptWord(): string {
    if (this.ghost === null) return "";
    const word = nextWord(this.ghost);
    const rest = this.ghost.slice(word.length);
    this.cancelPending();
    this.text += word;
    this.show(rest.trim() === "" ? null : rest);
    return word;
  }

  /** Accepts the whole ghost text and returns the text to insert. */
  acceptFull(): string {
    if (this.ghost === null) return "";
    const all = this.ghost;
    this.cancelPending();
    this.text += all;
    this.show(null);
    return all;
  }

  /** Hides the ghost text and cancels any pending request (Esc, blur). */
  dismiss(): void {
    this.cancelPending();
    this.show(null);
  }

  /** Stops all work (the field is gone). */
  dispose(): void {
    this.dismiss();
  }

  private cancelPending(): void {
    this.epochValue += 1;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.abort?.abort();
    this.abort = null;
  }

  private async request(epoch: number): Promise<void> {
    if (epoch !== this.epochValue || isSecretField(this.field)) return;
    const text = this.text;
    const ac = new AbortController();
    this.abort = ac;
    let out = "";
    try {
      out = await this.opts.complete({ text, field: this.field, epoch, signal: ac.signal });
    } catch {
      out = "";
    }
    if (this.abort === ac) this.abort = null;
    // Stale guard: a newer keystroke (epoch) or different text means this answer is for the past.
    if (ac.signal.aborted || epoch !== this.epochValue || text !== this.text || isSecretField(this.field)) return;
    this.show(out ? out : null);
  }

  private show(next: string | null): void {
    if (next === this.ghost) return;
    this.ghost = next;
    this.opts.onSuggestion?.(next);
  }
}
