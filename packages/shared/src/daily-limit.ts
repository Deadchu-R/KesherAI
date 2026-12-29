/**
 * KesherAI's own daily thresholds may be turned off. "No limit" is its own stored value (not 0: for quick answers 0 is
 * off), far above any count of a day, so every `used >= cap` check stays as it is. It removes only KesherAI's
 * threshold: a provider's quota, the paid-use guards and the sensitive-data rules still apply.
 */

/** The stored value of a daily threshold that was turned off. */
export const NO_DAILY_LIMIT = 1_000_000_000;

/** Whether a threshold, or what is left of one, means "no limit". */
export function unlimited(n: number): boolean {
  return n >= NO_DAILY_LIMIT / 2;
}

/** Whether a value may be saved as a daily threshold: a whole number from 0 to `max`, or "no limit". */
export function isDailyCap(n: number, max: number): boolean {
  return n === NO_DAILY_LIMIT || (Number.isInteger(n) && n >= 0 && n <= max);
}

/** A threshold (or what is left of one) as a short text. */
export function capText(n: number): string {
  return unlimited(n) ? "∞" : String(n);
}
