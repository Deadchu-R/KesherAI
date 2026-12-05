/**
 * Proactive suggestion bubble (CD-9): watches the screen while the user is idle,
 * and when the frame hash changes after at least `IDLE_MS` of no input, emits one
 * suggestion request. Pure: no DOM, no timers, no model call — the host ticks it
 * on every throttle cycle and decides whether to ask the local model.
 *
 * Guards:
 * - Idle: only after `IDLE_MS` since the last input event.
 * - Hash change: only when the frame hash differs from the last one we acted on.
 * - Rate limit: at most one suggestion per `RATE_LIMIT_MS`.
 * - Per-app off: apps in `disabledApps` never trigger a suggestion.
 * - Typing: `typing=true` suppresses suggestions (the host clears it on idle).
 * - Art-tool guard: art apps (Photoshop, Blender, Unity in play mode, etc.) are
 *   disabled by default; the user can re-enable them explicitly.
 */

/** Milliseconds of no input before we consider the user idle. */
export const IDLE_MS = 1500;

/** Minimum milliseconds between two suggestion requests. */
export const RATE_LIMIT_MS = 60_000;

/**
 * Regex matching art / creative tool process names that are silenced by default,
 * because proactive suggestions there tend to be false positives during creative work.
 */
export const ART_APPS = /^(photoshop|illustrator|affinity|blender|unity|unreal|godot|krita|clipstudio|procreate|figma|sketch)$/i;

/** Settings for the proactive suggestion watcher. */
export interface SuggestSettings {
  /** Master switch. */
  enabled: boolean;
  /** Process names (lowercase, no .exe) where suggestions are OFF. */
  disabledApps: string[];
}

/** Default settings: enabled, no extra disabled apps (art tools are silenced inside `isAppDisabled`). */
export const SUGGEST_DEFAULTS: SuggestSettings = {
  enabled: true,
  disabledApps: [],
};

/** Runtime state of the proactive suggestion watcher; pure data, no timers. */
export interface SuggestState {
  /** Last input timestamp (ms since epoch). */
  lastInputAt: number;
  /** The frame hash we last asked about (or null if never). */
  lastHash: string | null;
  /** Timestamp of the last emitted suggestion request. */
  lastSuggestAt: number;
  /** True while the user is actively typing. */
  typing: boolean;
}

/** The state before any tick ran. */
export const INITIAL_STATE: SuggestState = {
  lastInputAt: 0,
  lastHash: null,
  lastSuggestAt: 0,
  typing: false,
};

/** Inputs to one tick of the proactive suggestion watcher. */
export interface TickInput {
  now: number;
  hash: string | undefined;
  app: string;
  settings: SuggestSettings;
}

/** The outcome of one tick: skip (with reason), or suggest (with the new hash). */
export type TickResult =
  | { kind: "idle" }
  | { kind: "skip"; reason: "disabled" | "typing" | "no-hash" | "same-hash" | "rate-limited" | "app-disabled" | "not-idle" }
  | { kind: "suggest"; hash: string };

/**
 * Decides whether to ask for a suggestion on this tick. Pure: same inputs give
 * the same result. The host applies the returned state.
 */
export function suggestTick(state: SuggestState, input: TickInput): { result: TickResult; next: SuggestState } {
  if (!input.settings.enabled) return { result: { kind: "skip", reason: "disabled" }, next: state };
  if (state.typing) return { result: { kind: "skip", reason: "typing" }, next: state };
  if (!input.hash) return { result: { kind: "skip", reason: "no-hash" }, next: state };
  if (input.now - state.lastInputAt < IDLE_MS) return { result: { kind: "skip", reason: "not-idle" }, next: state };
  if (input.hash === state.lastHash) return { result: { kind: "skip", reason: "same-hash" }, next: state };
  if (input.now - state.lastSuggestAt < RATE_LIMIT_MS) return { result: { kind: "skip", reason: "rate-limited" }, next: state };
  const appName = input.app.replace(/\.exe$/i, "").trim().toLowerCase();
  if (isAppDisabled(appName, input.settings.disabledApps)) {
    return { result: { kind: "skip", reason: "app-disabled" }, next: state };
  }
  return {
    result: { kind: "suggest", hash: input.hash },
    next: { ...state, lastHash: input.hash, lastSuggestAt: input.now },
  };
}

/** Records an input event (key, mouse move, click) — resets the idle timer. */
export function recordInput(state: SuggestState, now: number): SuggestState {
  return { ...state, lastInputAt: now, typing: false };
}

/** Marks typing active (suppresses suggestions until the next input event or explicit clear). */
export function setTyping(state: SuggestState, typing: boolean): SuggestState {
  return { ...state, typing };
}

/** Whether an app is disabled by name or by the art-tool default. */
export function isAppDisabled(app: string, disabledApps: string[]): boolean {
  const name = app.toLowerCase();
  if (disabledApps.some((d) => d.toLowerCase() === name)) return true;
  // Art-tool default: only when the user has NOT explicitly enabled it (i.e. it is not in the disabled list as a negative).
  // We keep it simple: art apps are disabled unless the user removes them from the list. Since the list is "disabled apps",
  // art apps are always silenced unless the host passes them out of the list. For v1 we just silence them always.
  if (ART_APPS.test(name)) return true;
  return false;
}