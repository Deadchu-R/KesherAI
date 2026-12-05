/**
 * Number match for high-risk asks (research 2026-11-30, approvals from a watch): for an ask the PC calls high risk
 * (a dangerous command, a sensitive step, screen control) the PC shows a 2-digit code and the phone offers three
 * numbers, one of them the code. Approve only works after the right number is picked, so a pocketed phone, a watch
 * tap or a stolen session cannot approve what the person at the PC did not see.
 *
 * Rules: a code is made for one ask id, is used once (a right or a wrong pick both spend it, so a wrong pick cannot be
 * tried again), ends with the ask's own time to live, and is never part of a notification text. The store is pure
 * (clock and random source are passed in), so it is tested without a server.
 */

/** How many numbers the phone shows (one is the code). */
export const MATCH_CHOICES = 3;

/** The most open challenges kept (the oldest are dropped; asks end by themselves, so this is only a bound). */
const MAX_OPEN = 200;

/** What a check says: `ok` the right number; `wrong` another number; `expired` the ask's time ended; `used` already checked; `none` no code for that ask. */
export type MatchResult = "ok" | "wrong" | "expired" | "used" | "none";

/** What the PC and phone are shown for one ask. The phone's copy never carries `code`. */
export interface MatchView {
  /** The ask. */
  askId: string;
  /** The code, shown on the PC only. */
  code: string;
  /** The three numbers for the phone, in a random order, one of them the code. */
  choices: string[];
  /** When the code ends (ms since epoch). */
  expiresAt: number;
}

/** Injectable parts, for tests. */
export interface MatchOptions {
  /** The clock (ms). */
  now?: () => number;
  /** A random whole number from 0 up to but not including `n`. */
  random?: (n: number) => number;
}

interface Entry extends MatchView {
  used: boolean;
}

/**
 * A random whole number below `n` from the platform's secure source (rejection sampling, so there is no bias).
 *
 * @param n - The exclusive upper bound, at most 65536.
 * @returns A number from 0 to n - 1.
 */
export function secureRandomBelow(n: number): number {
  const limit = 65536 - (65536 % n);
  const buf = new Uint16Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0]! < limit) return buf[0]! % n;
  }
}

/**
 * Compares two strings in time that depends only on their length, not on where they differ.
 *
 * @param a - One string.
 * @param b - The other.
 * @returns Whether they are equal.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** Makes a 2-digit code (10 to 99) and two other 2-digit numbers, shuffled. */
function makeChoices(random: (n: number) => number): { code: string; choices: string[] } {
  const code = String(10 + random(90));
  const set = new Set([code]);
  while (set.size < MATCH_CHOICES) set.add(String(10 + random(90)));
  const choices = [...set];
  for (let i = choices.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [choices[i], choices[j]] = [choices[j]!, choices[i]!];
  }
  return { code, choices };
}

/** The open number-match challenges, one per ask id. */
export class NumberMatchStore {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly random: (n: number) => number;

  /**
   * @param opts - A clock and a random source (the defaults are the real ones).
   */
  constructor(opts: MatchOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? secureRandomBelow;
  }

  /**
   * Makes the code for an ask, or returns the one it already has (asking again never changes the number on screen).
   * A code that was used or ended is not made again for the same ask: that ask is over.
   *
   * @param askId - The ask the code belongs to.
   * @param ttlMs - How long it lasts (the ask's own time to live).
   * @returns What to show, or undefined when the ask's code was already spent or ended.
   */
  issue(askId: string, ttlMs: number): MatchView | undefined {
    this.prune();
    const old = this.entries.get(askId);
    if (old) return old.used || old.expiresAt <= this.now() ? undefined : this.view(old);
    const { code, choices } = makeChoices(this.random);
    const e: Entry = { askId, code, choices, expiresAt: this.now() + Math.max(1, ttlMs), used: false };
    this.entries.set(askId, e);
    if (this.entries.size > MAX_OPEN) this.entries.delete(this.entries.keys().next().value as string);
    return this.view(e);
  }

  /**
   * Checks a picked number and spends the code, whatever the answer (so a wrong pick cannot be retried).
   *
   * @param askId - The ask.
   * @param picked - The number the person picked.
   * @returns The result.
   */
  check(askId: string, picked: string): MatchResult {
    const e = this.entries.get(askId);
    if (!e) return "none";
    if (e.used) return "used";
    if (e.expiresAt <= this.now()) return "expired";
    e.used = true;
    return constantTimeEqual(e.code, String(picked).slice(0, 8)) ? "ok" : "wrong";
  }

  /**
   * Whether an ask has a live (not used, not ended) code.
   *
   * @param askId - The ask.
   */
  isOpen(askId: string): boolean {
    const e = this.entries.get(askId);
    return !!e && !e.used && e.expiresAt > this.now();
  }

  /**
   * Forgets an ask's code (the ask was answered or ended some other way).
   *
   * @param askId - The ask.
   */
  drop(askId: string): void {
    this.entries.delete(askId);
  }

  private view(e: Entry): MatchView {
    return { askId: e.askId, code: e.code, choices: [...e.choices], expiresAt: e.expiresAt };
  }

  /** Drops what ended a while ago (a minute of grace keeps "expired" distinguishable from "none"). */
  private prune(): void {
    const cut = this.now() - 60_000;
    for (const [k, e] of this.entries) if (e.expiresAt < cut) this.entries.delete(k);
  }
}

/**
 * What the phone may see of a view: the numbers to choose from and the end time, never the code.
 *
 * @param v - The full view.
 * @returns The phone's copy.
 */
export function phoneView(v: MatchView): Omit<MatchView, "code"> {
  return { askId: v.askId, choices: [...v.choices], expiresAt: v.expiresAt };
}
