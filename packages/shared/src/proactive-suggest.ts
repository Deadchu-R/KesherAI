/**
 * The proactive suggestion bubble's gate (c-15 §2.3 and §7.2, CD-9): a one-line bubble that offers a next step after the
 * user's screen settles. Pure logic so it can be tested without a screen.
 *
 * Rules, all of them (c-15 §2.3): the screen must be idle for IDLE_MS (1.5 s) since the last frame hash changed, the
 * user must not be typing (KEYBOARD_SILENCE_MS), the front app must not be on the user's off list nor an art tool
 * (the false-positive guard for creative software, c-15's open question), and at most one bubble per RATE_LIMIT_MS.
 */

/** How long the screen must stay still before a bubble may show. */
export const IDLE_MS = 1500;
/** How long after the last key before a bubble may show (the user is mid-thought). */
export const KEYBOARD_SILENCE_MS = 1200;
/** The fewest milliseconds between two bubbles. */
export const RATE_LIMIT_MS = 45_000;

/**
 * Programs the bubble stays quiet in on purpose: in an art tool the user paints, scrubs and undoes every second, so a
 * suggestion after each small change is fatigue, not help (c-15, open question "Proactive Suggestion False-Positive
 * Suppression"). Keys are the process names {@link isArtTool} matches, lower case, without ".exe".
 */
export const ART_TOOLS: readonly string[] = [
  "photoshop", "photoshop.exe", "substancepainter", "substance3dpainter", "krita", "mypaint", "paintnet",
  "corelpainter", "rebelscape", "procreate", "clipstudiopaint", "medibangpaint", "sai2",
  "gimp", "inkscape", "blender", "mudbox", "zbrush", "quixel", "marmoset", "marmosettoolbox", "quicl", "quixel mixer",
];

/** Why a bubble did not show ("" when it may). */
export type BubbleBlock = "" | "idle" | "typing" | "no-change" | "app-off" | "art-tool" | "rate-limit";

/** What the bubble's gate is told about this moment. */
export interface BubbleState {
  /** The front window's program name (for example "Unity"); empty when unknown. */
  app?: string;
  /** A 32×32 thumbnail hash of the screen (CD-8's `frameHash()`); undefined when the hash is not readable. */
  hash?: string;
  /** The process names the user turned the bubble off for (Settings › General). */
  offApps?: string[];
  /** The ms since the screen's hash last changed (0 while it is still changing). */
  idleMs?: number;
  /** The ms since the last key or mouse-drag (Infinity when no input was seen yet). */
  sinceInputMs?: number;
  /** The ms since the last bubble showed (Infinity when no bubble showed yet). */
  sinceBubbleMs?: number;
}

/** The result of {@link bubbleGate}: whether to show, and if not, why. */
export interface BubbleDecision {
  /** Show the bubble now. */
  show: boolean;
  /** The reason it stays quiet ("" when it may show). */
  block: BubbleBlock;
}

/** Whether a program name is one of {@link ART_TOOLS} (matched case-insensitively, ".exe" ignored). */
export function isArtTool(app: string | undefined): boolean {
  const name = (app ?? "").trim().toLowerCase().replace(/\.exe$/, "");
  return name !== "" && ART_TOOLS.includes(name);
}

/** Whether the bubble is off for this program: an exact name on the user's list (case-insensitive, ".exe" ignored). */
export function isAppOff(app: string | undefined, offApps: string[] | undefined): boolean {
  if (!app || !offApps?.length) return false;
  const name = app.trim().toLowerCase().replace(/\.exe$/, "");
  return offApps.some((a) => a.trim().toLowerCase().replace(/\.exe$/, "") === name);
}

/**
 * Whether a proactive bubble may show right now.
 *
 * @param state - The front app, the latest frame hash and the idle / input / last-bubble timings.
 * @param prevHash - The hash of the last frame the watcher read; a bubble needs a change from it.
 * @returns `{ show: true }` when the bubble may show, else the reason it stays quiet.
 */
export function bubbleGate(
  state: BubbleState,
  prevHash: string | undefined,
): BubbleDecision {
  if (isAppOff(state.app, state.offApps)) return { show: false, block: "app-off" };
  if (isArtTool(state.app)) return { show: false, block: "art-tool" };
  // A bubble needs a change to watch: the first read only sets the watcher's baseline, and an empty hash is a blank or
  // locked screen.
  if (prevHash === undefined) return { show: false, block: "no-change" };
  if (state.hash === undefined || state.hash === "" || state.hash === prevHash) {
    return { show: false, block: "no-change" };
  }
  if ((state.sinceInputMs ?? Infinity) < KEYBOARD_SILENCE_MS) return { show: false, block: "typing" };
  if ((state.idleMs ?? 0) < IDLE_MS) return { show: false, block: "idle" };
  if ((state.sinceBubbleMs ?? Infinity) < RATE_LIMIT_MS) return { show: false, block: "rate-limit" };
  return { show: true, block: "" };
}

/** The texts the bubble shows, in Hebrew and English (the app's `L(he, en)` shape). */
export const BUBBLE_TEXT = {
  title: { he: "רעיון?", en: "Idea?" },
  hint: {
    he: "Tab מקבל · Esc דוחה",
    en: "Tab accepts · Esc dismisses",
  },
  offApp: {
    he: "בועות הצעות כבויות עבור …",
    en: "Suggestions are off for …",
  },
} as const;