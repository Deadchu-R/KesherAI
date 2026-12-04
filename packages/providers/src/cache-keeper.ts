/**
 * Keeps Anthropic's prompt cache alive between turns (task r-20261203-62), on top of the {@link CacheTtl} state
 * machine. After a real call that used the cache, a timer waits until the cache is 4 minutes old (5m TTL) and then
 * sends a `max_tokens: 0` pre-warm with the same prefix: Anthropic reads the prefix (a cache read, 0.1× input
 * price), refreshes its TTL and returns no output. When two keep-alives happen within 15 minutes the prefix is
 * long-lived, so the next one writes the breakpoints with the 1-hour TTL (a 2× write, then 50 quiet minutes).
 *
 * The idle refreshes are capped ({@link MAX_IDLE_KEEPALIVES}): a chat left alone stops costing anything after the
 * last one. A new real call stops the timer and starts the count again. Any failed keep-alive forgets the key.
 */

import { CacheTtl, type CacheAction, type CacheTtlMode } from "./cache-ttl.js";

/**
 * Most keep-alives in one idle stretch: 4 and 8 minutes in the 5m mode, then the switch to 1h at 12 minutes,
 * which holds the cache until about 72 minutes after the last real call.
 */
export const MAX_IDLE_KEEPALIVES = 3;

/** Sends the pre-warm with breakpoints in the given mode; resolves to the response's usage fields. */
export type KeepAliveSend = (mode: CacheTtlMode) => Promise<Record<string, unknown>>;

/** One keep-alive that ran, for the telemetry hook. */
export interface KeepAliveResult {
  key: string;
  action: Extract<CacheAction, "keep-alive" | "switch-1h">;
  mode: CacheTtlMode;
  usage: Record<string, unknown>;
}

/** Timer functions, injectable for tests. */
export interface KeeperClock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
}

const REAL_CLOCK: KeeperClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    // A waiting keep-alive never holds the process open.
    (t as { unref?: () => void }).unref?.();
    return t;
  },
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

interface Idle {
  timer: unknown;
  left: number;
  send: KeepAliveSend;
}

/** One keeper per provider; keys separate the models and slots. */
export class CacheKeeper {
  private readonly ttl = new CacheTtl();
  private readonly idle = new Map<string, Idle>();

  /**
   * @param onKept - Called after every keep-alive that ran (the telemetry measurement).
   * @param clock - The clock and timers (real ones by default).
   * @param maxIdle - Most keep-alives per idle stretch.
   */
  constructor(
    private readonly onKept?: (r: KeepAliveResult) => void,
    private readonly clock: KeeperClock = REAL_CLOCK,
    private readonly maxIdle = MAX_IDLE_KEEPALIVES,
  ) {}

  /**
   * Before a real call: stops the key's waiting keep-alive and says which TTL the call's breakpoints carry.
   *
   * @param key - What the cache prefix belongs to (model + slot).
   * @returns `5m` or `1h`.
   */
  begin(key: string): CacheTtlMode {
    this.stop(key);
    return this.ttl.decide(key, this.clock.now()).mode;
  }

  /**
   * After a real call: notes the touch and, when the call read or wrote the cache, arms the keep-alive.
   *
   * @param key - What the cache prefix belongs to.
   * @param cached - Whether the answer reported cache reads or writes (a prefix under the minimum is never cached).
   * @param send - Sends the pre-warm for this prefix.
   */
  end(key: string, cached: boolean, send: KeepAliveSend): void {
    this.ttl.touch(key, this.clock.now(), "call");
    if (!cached) return;
    this.arm(key, { timer: undefined, left: this.maxIdle, send });
  }

  /**
   * Stops the waiting keep-alive of one key, or of all keys.
   *
   * @param key - The key; all when unset.
   */
  stop(key?: string): void {
    for (const [k, i] of this.idle) {
      if (key !== undefined && k !== key) continue;
      this.clock.clearTimer(i.timer);
      this.idle.delete(k);
    }
  }

  /** Whether a keep-alive is waiting for this key (tests and diagnostics). */
  waiting(key: string): boolean {
    return this.idle.has(key);
  }

  private arm(key: string, idle: Idle): void {
    const wait = this.ttl.keepAliveIn(key, this.clock.now());
    if (wait === undefined || idle.left <= 0) return void this.idle.delete(key);
    idle.timer = this.clock.setTimer(() => void this.fire(key, idle), wait);
    this.idle.set(key, idle);
  }

  private async fire(key: string, idle: Idle): Promise<void> {
    if (this.idle.get(key) !== idle) return; // a real call took over
    const d = this.ttl.decide(key, this.clock.now());
    if (d.action === "none") return this.arm(key, idle);
    if (d.action !== "keep-alive" && d.action !== "switch-1h") return void this.idle.delete(key); // expired
    let usage: Record<string, unknown>;
    try {
      usage = await idle.send(d.mode);
    } catch {
      // A failed refresh: stop and let the next real call start over.
      this.idle.delete(key);
      this.ttl.forget(key);
      return;
    }
    if (this.idle.get(key) !== idle) return; // a real call started while the refresh was out
    this.ttl.touch(key, this.clock.now(), "keep-alive");
    this.onKept?.({ key, action: d.action, mode: d.mode, usage });
    idle.left--;
    this.arm(key, idle);
  }
}
