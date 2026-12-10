/**
 * Controlled model switch for the Anthropic prompt cache (task r-20261203-41).
 *
 * Anthropic's prompt cache belongs to one model: any switch writes the whole prefix again (1.25x input price
 * instead of the 0.1x read). So the model changes only for one reason, a quota or rate limit that stops the
 * asked model, and then in a controlled way:
 *
 * - the first model of the chain that is not cooling down answers (`fallbackModels`, in order);
 * - a model that hit its limit is not asked again before its `retry-after` (5 minutes when none is given),
 *   and the chat goes back to it only then, at the next turn (a turn is never moved in the middle);
 * - every switch reports the prefix size that the new model has to write again, so the cost is measured.
 *
 * Pure logic with an injected clock; the provider keeps one guard.
 */

/** Cool-down when the limit answer names no `retry-after`. */
export const DEFAULT_COOLDOWN_MS = 5 * 60_000;
/** The longest a model is kept out (a bad `retry-after` never blocks it for hours). */
export const MAX_COOLDOWN_MS = 60 * 60_000;

/** One controlled switch, for the telemetry row. */
export interface ModelSwitch {
  /** The model that was asked for. */
  from: string;
  /** The model that answers instead. */
  to: string;
  /** Why: `limit` (the asked model is out of quota) or `cooldown` (it still is from an earlier call). */
  reason: "limit" | "cooldown";
}

/**
 * Whether an Anthropic error is a quota or rate limit that another model may not share
 * (429, or the account's usage/credit limit in the text), not an overload or a bad request.
 *
 * @param status - The HTTP status (0 when unknown).
 * @param message - The error text.
 * @returns True when switching model can help.
 */
export function isQuotaError(status: number, message: string): boolean {
  if (status === 429) return true;
  return /usage limit|rate.?limit|quota|credit balance|exceeded your/i.test(message) && status !== 401 && status !== 403;
}

/**
 * Reads how long a limit lasts from the rate headers.
 *
 * @param headers - The lower-cased rate headers of the answer (`retry-after` in seconds).
 * @returns The cool-down in ms, within 1 second and {@link MAX_COOLDOWN_MS}.
 */
export function cooldownFrom(headers: Record<string, string> | undefined): number {
  const s = Number(headers?.["retry-after"]);
  if (!Number.isFinite(s) || s <= 0) return DEFAULT_COOLDOWN_MS;
  return Math.min(Math.max(s * 1000, 1000), MAX_COOLDOWN_MS);
}

/** Keeps which models are cooling down and picks the model that answers. */
export class ModelSwitchGuard {
  private readonly until = new Map<string, number>();

  /**
   * @param fallbacks - The models to use, in order, when the asked one is out of quota (the asked model itself is skipped).
   * @param now - The clock (ms); tests drive it.
   */
  constructor(
    private readonly fallbacks: readonly string[],
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The model that should answer now.
   *
   * @param asked - The model the chat asked for.
   * @param tried - Models already tried for this call (skipped).
   * @returns The asked model when it is free, else the first free fallback, else undefined (all cooling or tried).
   */
  pick(asked: string, tried: readonly string[] = []): ModelSwitch["to"] | undefined {
    const chain = [asked, ...this.fallbacks.filter((m) => m !== asked)];
    return chain.find((m) => !tried.includes(m) && (this.until.get(m) ?? 0) <= this.now());
  }

  /**
   * Notes that a model hit its limit.
   *
   * @param model - The model.
   * @param cooldownMs - How long it stays out (see {@link cooldownFrom}).
   */
  block(model: string, cooldownMs: number): void {
    this.until.set(model, this.now() + cooldownMs);
  }

  /**
   * Describes the switch the pick makes.
   *
   * @param asked - The asked model.
   * @param picked - The model {@link pick} returned.
   * @param limited - True when the asked model failed in this very call (a limit), false when it was already cooling.
   * @returns The switch, or undefined when the asked model answers.
   */
  describe(asked: string, picked: string, limited: boolean): ModelSwitch | undefined {
    return picked === asked ? undefined : { from: asked, to: picked, reason: limited ? "limit" : "cooldown" };
  }

  /** Forgets all cool-downs (a new key, or tests). */
  reset(): void {
    this.until.clear();
  }
}
