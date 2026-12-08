/**
 * How fast each provider's quota is being used, and when it would run out at that pace (Roee 23.11 "usage meter:
 * burn rate against the provider's remaining quota").
 *
 * The quota snapshot ({@link ProviderQuota}) only says what is left now. {@link BurnTracker} remembers the share left
 * of every bar a few times an hour, and {@link BurnTracker.annotate} adds `pace` (share of the window used per hour) and
 * `outAt` (when it would hit zero at that pace) to the bars where the pace is clear. Nothing is guessed: a bar with too
 * little history, no real drop, or a refill in between gets no pace. Memory only (nothing is written to disk), pure
 * (the clock is always passed in), so it runs on the PC and in tests alike.
 */
import { shareLeft, type ProviderQuota, type QuotaBar } from "./provider-quotas.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The limits of the tracker. */
export const BURN_LIMITS = {
  /** Fewest minutes between two kept samples of one bar (the snapshot is read often). */
  gapMs: 5 * MIN,
  /** Samples older than this are dropped: the pace is the recent one. */
  windowMs: 3 * HOUR,
  /** The shortest time the pace is read over. */
  minSpanMs: 15 * MIN,
  /** The smallest drop (share of the window) that counts as use, not rounding. */
  minDrop: 0.01,
  /** A rise bigger than this means the window filled again: older samples no longer count. */
  refill: 0.02,
  /** Most samples kept per bar. */
  samples: 40,
  /** Most bars remembered. */
  bars: 200,
  /** A run-out further away than this is not worth saying. */
  horizonMs: 7 * 24 * HOUR,
} as const;

/** One reading of a bar. */
interface Sample {
  at: number;
  left: number;
}

/**
 * The pace of one bar.
 *
 * @param samples - Earlier readings of the bar, oldest first.
 * @param left - The share left now (0..1).
 * @param now - The time now (ms).
 * @returns Share used per hour and when it runs out, or undefined when the pace is not clear.
 */
export function burnOf(samples: readonly { at: number; left: number }[], left: number, now: number): { pace: number; outAt: number } | undefined {
  const recent = samples.filter((s) => now - s.at <= BURN_LIMITS.windowMs && s.at < now);
  const first = recent[0];
  if (!first) return undefined;
  const span = now - first.at;
  const drop = first.left - left;
  if (span < BURN_LIMITS.minSpanMs || drop < BURN_LIMITS.minDrop || left <= 0) return undefined;
  const pace = drop / (span / HOUR);
  const outAt = now + (left / pace) * HOUR;
  if (!Number.isFinite(outAt) || outAt - now > BURN_LIMITS.horizonMs) return undefined;
  return { pace: Math.round(pace * 10_000) / 10_000, outAt: Math.round(outAt) };
}

/** Remembers readings of every bar and adds the pace to a snapshot. */
export class BurnTracker {
  private readonly seen = new Map<string, Sample[]>();

  /**
   * Notes the snapshot's bars and returns it with `pace` and `outAt` on the bars where the use is clear.
   *
   * @param items - The quota rows.
   * @param now - The time now (ms).
   * @returns New rows; the input is not changed.
   */
  annotate(items: readonly ProviderQuota[], now: number): ProviderQuota[] {
    return items.map((q) => ({
      ...q,
      bars: q.bars.map((b) => this.bar(q.id, b, now)),
    }));
  }

  private bar(id: string, b: QuotaBar, now: number): QuotaBar {
    const left = shareLeft(b);
    if (left === undefined) return b;
    const key = `${id}|${b.label}`;
    let list = this.seen.get(key) ?? [];
    const last = list[list.length - 1];
    if (last && left - last.left > BURN_LIMITS.refill) list = [];
    const burn = burnOf(list, left, now);
    const tail = list[list.length - 1];
    if (!tail || now - tail.at >= BURN_LIMITS.gapMs) list = [...list, { at: now, left }].slice(-BURN_LIMITS.samples);
    list = list.filter((s) => now - s.at <= BURN_LIMITS.windowMs);
    this.seen.delete(key);
    this.seen.set(key, list);
    while (this.seen.size > BURN_LIMITS.bars) this.seen.delete(this.seen.keys().next().value as string);
    return burn ? { ...b, pace: burn.pace, outAt: burn.outAt } : b;
  }
}
