/**
 * Human-input yield and the Esc abort (r-20261201-216). While the agent drives the mouse and keyboard (computer.ts),
 * real input from the person means they want the computer back: the next agent step does not run, and the chat shows
 * the "Waiting for you to take over" card (takeover.ts, control-gate.ts) until they press Continue. Esc, armed as a
 * global key on the desktop app only while computer control is acting, stops the run through the same path as Stop.
 *
 * Pure: the clock is passed in, and the screen is read by the caller (the backend's cursor and last-input time).
 */

/** The cursor may sit this many pixels away from where the agent left it (DPI rounding) before it counts as a move. */
export const HUMAN_MOVE_PX = 12;
/** Input this soon after the agent's own input counts as the agent's (the OS records synthetic input late). */
export const AGENT_ECHO_MS = 500;
/** An Esc this soon after the agent pressed Esc itself is the agent's own key, not the person's abort. */
export const ESC_ECHO_MS = 1500;
/** The agent's own Esc waits this long so the desktop app can let go of the Esc hotkey first. */
export const ESC_PASS_LEAD_MS = 600;
/** The agent counts as acting this long after its last input; an older run never yields. */
export const ACTING_MS = 60_000;
/** After Continue on the take-over card, input this long is ignored (the person lets go of the mouse). */
export const RESUME_QUIET_MS = 3000;

/** What the screen says now: the cursor (the input code's units) and how long since the last input of any kind. */
export interface InputSample {
  cursor?: [number, number] | undefined;
  /** Milliseconds since the last mouse or keyboard input (Windows GetLastInputInfo), when it can be read. */
  idleMs?: number | undefined;
  /** When the sample was started (the clock's time before the read, so a slow read never looks like new input). */
  at: number;
}

/** Whether a key combination presses Esc (`Escape`, `esc`, `ctrl+esc`). */
export function hasEsc(combo: string): boolean {
  return /(^|[+\s-])esc(ape)?($|[+\s-])/i.test(combo.trim());
}

/**
 * Watches the agent's own input, to tell the person's input apart from it. One per computer-control instance.
 */
export class HumanInputWatch {
  /** Where the agent last left the cursor, until the person moves it (then forgotten: one yield per move). */
  private agentCursor: [number, number] | undefined;
  /** When the agent's last input of any kind ended (0: never). */
  private agentAt = 0;
  /** When the agent last announced its own Esc (0: never). */
  private agentEscAt = 0;
  /** Input before this time never counts (the card was just answered; the person may still be letting go). */
  private quietUntil = 0;

  /** @param now - The clock (tests pass a fake). */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * The agent put the cursor here (a move, click, scroll or drag end).
   *
   * @param x - Left, in the input code's units.
   * @param y - Top, in the input code's units.
   */
  agentMoved(x: number, y: number): void {
    this.agentCursor = [x, y];
    this.agentAt = this.now();
  }

  /** The agent typed or pressed keys (call when the input has been sent). */
  agentKeys(): void {
    this.agentAt = this.now();
  }

  /** The agent is about to press Esc itself: from now, for a moment, Esc is its own key (call before the lead wait). */
  escComing(): void {
    this.agentEscAt = this.now();
  }

  /** Whether the agent's own Esc is coming or just went: the desktop app lets go of its Esc key, and an Esc is ignored. */
  escPass(): boolean {
    return this.agentEscAt > 0 && this.now() - this.agentEscAt < ESC_ECHO_MS;
  }

  /** Whether the agent acted in the last minute (an old run, or none, never yields). */
  acting(): boolean {
    return this.agentAt > 0 && this.now() - this.agentAt < ACTING_MS;
  }

  /** The person answered the take-over card: input in the next seconds is still theirs letting go, not a new move. */
  resume(): void {
    this.agentCursor = undefined;
    this.agentAt = this.now();
    this.quietUntil = this.now() + RESUME_QUIET_MS;
  }

  /**
   * Whether the person used the mouse or keyboard since the agent's last input. When it says yes, the agent's cursor
   * is forgotten, so the same move never yields twice.
   *
   * @param s - The cursor and last-input time, read now.
   * @returns True when the cursor moved away from where the agent left it, or input came after the agent's own.
   */
  humanActive(s: InputSample): boolean {
    if (!this.acting() || s.at < this.quietUntil) return false;
    const c = s.cursor;
    const a = this.agentCursor;
    const moved = !!c && !!a && Math.max(Math.abs(c[0] - a[0]), Math.abs(c[1] - a[1])) > HUMAN_MOVE_PX;
    // The last input happened at (sample start - idle) at the latest; later than the agent's own input = the person's.
    const inputAt = typeof s.idleMs === "number" && s.idleMs >= 0 ? s.at - s.idleMs : undefined;
    const typed = inputAt !== undefined && inputAt > this.agentAt + AGENT_ECHO_MS && inputAt > this.quietUntil;
    if (!moved && !typed) return false;
    this.agentCursor = undefined;
    return true;
  }
}

/** The sentence of the take-over card and the log when the agent yields to the person. */
export const HUMAN_YIELD_REASON = "The user started using the mouse or keyboard, so the agent stopped and waits for them to finish.";
