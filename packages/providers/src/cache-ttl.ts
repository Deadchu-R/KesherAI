/**
 * The prompt-cache TTL state machine (task r-20261203-35): Anthropic's prompt cache lives 5 minutes by default
 * and every hit refreshes it, so a chat that pauses near expiry silently loses its cache. The machine decides,
 * per key, what a call should do before it runs:
 *
 * - `preflight` — nothing cached yet: run the free `count_tokens` call first (heavy payloads also learn their
 *   exact size), which pre-warms the cache before the real call.
 * - `keep-alive` — the cache is inside its keep-alive window (5m TTL after 4 minutes, 1h TTL after 50): refresh
 *   it with a `max_tokens: 0` Messages call on the same prefix (a cache read, zero output tokens; CacheKeeper).
 * - `switch-1h` — the keep-alive fired {@link SWITCH_AFTER} times inside {@link SWITCH_WINDOW}: the prefix is
 *   long-lived, so the next call writes its breakpoints with `ttl: "1h"` and the window moves to 50 minutes.
 * - `none` — fresh cache, just run the call.
 *
 * A TTL that ran out resets the key to idle (the next call writes the cache again). Pure logic: every method
 * takes the clock, so tests drive time directly. The provider keeps one machine per model + slot.
 */

/** A cache TTL Anthropic accepts on a `cache_control` breakpoint. */
export type CacheTtlMode = "5m" | "1h";

/** What a call should do before it runs. */
export type CacheAction = "none" | "preflight" | "keep-alive" | "switch-1h";

/** The machine's answer for one call. */
export interface CacheDecision {
  action: CacheAction;
  /** The TTL the cache breakpoints of this call should carry. */
  mode: CacheTtlMode;
}

const TTL_MS: Record<CacheTtlMode, number> = { "5m": 5 * 60_000, "1h": 60 * 60_000 };

/** Start refreshing this far after the last touch: 4 minutes for a 5m TTL, 50 minutes for a 1h TTL. */
const KEEP_ALIVE_AFTER: Record<CacheTtlMode, number> = { "5m": 4 * 60_000, "1h": 50 * 60_000 };

/** Switch to the 1-hour TTL after this many keep-alives… */
const SWITCH_AFTER = 2;

/** …inside this window (two refreshes within 15 minutes means a long-lived prefix). */
const SWITCH_WINDOW = 15 * 60_000;

interface KeyState {
  mode: CacheTtlMode;
  touched: number;
  /** When each keep-alive ran, for {@link SWITCH_AFTER} / {@link SWITCH_WINDOW}. */
  kept: number[];
}

/** The TTL state machine; one instance per provider (keys separate the models and slots). */
export class CacheTtl {
  private readonly states = new Map<string, KeyState>();

  /**
   * What this call should do, given when the cache was last touched.
   *
   * @param key - What the cache prefix belongs to (provider + slot).
   * @param now - The clock (ms since 1970).
   * @returns The action to run before the call, and the TTL its breakpoints should carry.
   */
  decide(key: string, now: number): CacheDecision {
    const s = this.states.get(key);
    if (!s) return { action: "preflight", mode: "5m" };
    const age = now - s.touched;
    if (age >= TTL_MS[s.mode]) {
      // Expired: back to a cold prefix in the default 5m mode.
      this.states.delete(key);
      return { action: "preflight", mode: "5m" };
    }
    if (age < KEEP_ALIVE_AFTER[s.mode]) return { action: "none", mode: s.mode };
    const recent = s.kept.filter((t) => now - t <= SWITCH_WINDOW);
    if (s.mode === "5m" && recent.length >= SWITCH_AFTER) {
      // Long-lived prefix: this call writes its breakpoints with the 1h TTL from now on.
      s.mode = "1h";
      return { action: "switch-1h", mode: "1h" };
    }
    return { action: "keep-alive", mode: s.mode };
  }

  /**
   * Notes that a call (or a keep-alive pre-warm) touched the cache prefix.
   *
   * @param key - What the cache prefix belongs to.
   * @param now - The clock (ms since 1970).
   * @param kind - `call` after a real Messages call, `keep-alive` after the free pre-warm.
   */
  touch(key: string, now: number, kind: "call" | "keep-alive" = "call"): void {
    const s = this.states.get(key);
    if (kind === "keep-alive" && s) {
      // The pre-warm refreshed the cache: move the clock, keep the mode and the switch history.
      s.touched = now;
      s.kept.push(now);
      return;
    }
    // A real call: keep the mode while the prefix is still warm, back to 5m after an expiry.
    const warm = s ? now - s.touched < TTL_MS[s.mode] : false;
    this.states.set(key, { mode: s && warm ? s.mode : "5m", touched: now, kept: s && warm ? s.kept : [] });
  }

  /**
   * How long until the key enters its keep-alive window (4 minutes after the last touch for 5m, 50 for 1h).
   * Read-only: it never changes the state, unlike {@link decide}.
   *
   * @param key - What the cache prefix belongs to.
   * @param now - The clock (ms since 1970).
   * @returns Milliseconds to wait (0 when already inside the window), or `undefined` for an unknown key.
   */
  keepAliveIn(key: string, now: number): number | undefined {
    const s = this.states.get(key);
    if (!s) return undefined;
    return Math.max(0, s.touched + KEEP_ALIVE_AFTER[s.mode] - now);
  }

  /**
   * Forgets one key (its prefix is no longer worth keeping, e.g. a keep-alive failed).
   *
   * @param key - What the cache prefix belongs to.
   */
  forget(key: string): void {
    this.states.delete(key);
  }

  /**
   * The mode the next breakpoints would carry, for tests and diagnostics.
   *
   * @param key - What the cache prefix belongs to.
   * @param now - The clock (ms since 1970).
   * @returns The current mode (`5m` when the key is unknown or expired).
   */
  mode(key: string, now: number): CacheTtlMode {
    return this.decide(key, now).mode;
  }

  /** Forgets every key (tests). */
  clear(): void {
    this.states.clear();
  }
}
