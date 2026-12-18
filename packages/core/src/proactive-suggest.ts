/**
 * CD-9: Proactive suggestion bubble. Watches the screen hash and idle time; when the user is idle over a threshold and
 * the frame changed since the last suggestion, asks the local model once and returns one dismissable suggestion. Silent
 * while typing, rate-limited, per-app off switch, and a false-positive guard for art tools (c-15 open question).
 *
 * Pure where possible: {@link shouldSuggest} decides from inputs with no I/O so it can be unit-tested. The caller
 * (route or overlay loop) polls `frameHash()`, tracks typing/idle, and calls the model only when this says yes.
 */

/** Per-app setting as stored in config. */
export interface ProactiveAppSetting {
  /** Process name or executable stem, lower-case (e.g. "unity", "photoshop"). */
  app: string;
  /** False = suggestions disabled for this app. Absent/true = enabled. */
  enabled?: boolean;
}

/** What the watcher needs each tick (no I/O inside this module). */
export interface ProactiveTickInput {
  /** Current frame hash (undefined when the backend cannot hash). */
  hash: string | undefined;
  /** Milliseconds since the last keyboard/mouse input. */
  idleMs: number;
  /** Whether the user is currently typing (a live flag from the input hook). */
  typing: boolean;
  /** Foreground app name, lower-case (empty when unknown). */
  app: string;
  /** Per-app overrides. */
  appSettings: readonly ProactiveAppSetting[];
  /** When the last suggestion was shown (ms, 0 = never). */
  lastShownAt: number;
  /** Minimum ms between suggestions (rate limit). */
  minIntervalMs: number;
  /** Idle threshold in ms before a suggestion may fire. */
  idleThresholdMs: number;
  /** The hash at which the last suggestion fired (so we don't re-fire on the same frame). */
  lastHash: string | undefined;
  /** Now, in ms. */
  now: number;
}

/** Why a suggestion did not fire (for telemetry/tests). */
export type ProactiveSkipReason =
  | "no-hash"
  | "typing"
  | "not-idle"
  | "same-hash"
  | "rate-limited"
  | "app-off"
  | "art-tool-guard";

/** The watcher's decision for one tick: whether to ask the model now, and why not when it says no. */
export interface ProactiveDecision {
  suggest: boolean;
  skip?: ProactiveSkipReason;
}

/** Art-tool process stems (lower-case) that get an extra guard: suggestions only after a longer idle, to avoid
 *  firing while the user is mid-stroke. c-15 §open question; list is conservative and can grow. */
const ART_TOOL_APPS = new Set(["photoshop", "krita", "gimp", "clipstudio", "procreate", "affinityphoto", "affinitydesigner"]);

/** Extra idle required inside an art tool (ms). */
const ART_TOOL_EXTRA_IDLE_MS = 4000;

/**
 * Decides whether to ask the model for a suggestion this tick. Pure: no side effects, no timers, no model call.
 *
 * @param i - The tick's inputs.
 */
export function shouldSuggest(i: ProactiveTickInput): ProactiveDecision {
  if (!i.hash) return { suggest: false, skip: "no-hash" };
  if (i.typing) return { suggest: false, skip: "typing" };
  const appLower = (i.app || "").trim().toLowerCase();
  const off = i.appSettings.some((s) => s.app.toLowerCase() === appLower && s.enabled === false);
  if (off) return { suggest: false, skip: "app-off" };
  const art = ART_TOOL_APPS.has(appLower);
  const neededIdle = i.idleThresholdMs + (art ? ART_TOOL_EXTRA_IDLE_MS : 0);
  if (i.idleMs < neededIdle) return { suggest: false, skip: "not-idle" };
  if (i.lastHash && i.lastHash === i.hash) return { suggest: false, skip: "same-hash" };
  if (i.lastShownAt > 0 && i.now - i.lastShownAt < i.minIntervalMs) return { suggest: false, skip: "rate-limited" };
  return { suggest: true };
}

/** Default idle threshold (ms) before a suggestion may fire. */
export const PROACTIVE_IDLE_MS = 1500;
/** Default minimum interval (ms) between suggestions. */
export const PROACTIVE_MIN_INTERVAL_MS = 60_000;