/**
 * The rule for loading a local model (WORK_LIST 0a, 15.12): no local model loads by day unless the user acted.
 * One pure function, called from `LlamaEngine.load` only; every other caller gets the refusal as an error and falls
 * back (providers, skip). By day (08:00 to 23:00) an automatic load (routine, start-up, search, vision, CPU pool,
 * dispatcher, watchdog, distillation, side engine) is refused; at night it is allowed unless a game runs; a game
 * running refuses every load except one the user asked for.
 */
import type { LoadKind, LoadReason } from "./llamacpp.js";

/** Who is behind a kind of load: the user acted, or KesherAI started it on its own. */
export const LOAD_KIND_CLASS: Record<LoadKind, "user" | "automatic"> = {
  chosen: "user", // a Load tap on a model
  chat: "user", // a chat the user is typing in needs it
  request: "automatic", // a part of KesherAI asked (set `byUser` when the user pressed something)
  startup: "automatic", // the last model coming back at start
  settings: "user", // a setting the user changed reloads it
  update: "user", // an engine update the user ran
  calibration: "user", // a calibration the user pressed
  setup: "user", // set-up the user started
  benchmark: "user", // a benchmark the user pressed
  helper: "user", // a helper of a chat the user is in
};

/** First hour of the day window (no automatic loads from here). */
export const DAY_FROM_HOUR = 8;
/** First hour of the night window (automatic loads allowed again). */
export const DAY_TO_HOUR = 23;

/** What the rule needs to know. */
export interface LoadContext {
  /** `engines.noDayLoads` (default on). */
  noDayLoads: boolean;
  /** A game is running. */
  gameRunning: boolean;
}

/** The answer: allowed, or refused with why. */
export type LoadVerdict = { ok: true } | { ok: false; why: "day" | "game" };

/** Whether this reason means the user acted. */
export function isUserLoad(reason: LoadReason): boolean {
  return reason.byUser === true || LOAD_KIND_CLASS[reason.kind] === "user";
}

/**
 * Decides whether a model may load now.
 *
 * @param reason - Why it loads.
 * @param now - The local time.
 * @param ctx - The setting and whether a game runs.
 * @returns Allowed, or refused because of the day window or a running game.
 */
export function loadAllowed(reason: LoadReason, now: Date, ctx: LoadContext): LoadVerdict {
  if (isUserLoad(reason)) return { ok: true };
  if (ctx.gameRunning) return { ok: false, why: "game" };
  const h = now.getHours();
  if (ctx.noDayLoads && h >= DAY_FROM_HOUR && h < DAY_TO_HOUR) return { ok: false, why: "day" };
  return { ok: true };
}

/** The refusal text, for the log, the error and the phone. */
export function refusalText(file: string, reason: LoadReason, why: "day" | "game"): string {
  return `model load refused: ${file}, reason ${reason.kind}: ${why === "day" ? "by day" : "game running"}`;
}

/** Thrown by `LlamaEngine.load` when the rule refuses; callers fall back instead of failing. */
export class LoadRefusedError extends Error {
  /** @param message - The refusal line. @param why - The day window or a running game. */
  constructor(message: string, readonly why: "day" | "game") {
    super(message);
    this.name = "LoadRefusedError";
  }
}
