/**
 * Pure state for the on-screen overlay shown while the model controls the computer
 * (docs/WORK_LIST.md "Overlay, from c-15", built on packages/core/src/overlay-state.ts CD-1).
 *
 * One immutable state, one reducer `overlayReduce(state, event)` fed by the control task's
 * step events (step-start, step-end, take-over, release, done). The reducer decides:
 * - whether the overlay frame is shown,
 * - the model cursor's target {x, y} and its smooth-move plan (start, end, duration),
 * - the current step caption,
 * - whether the user took over (Esc).
 *
 * This file is pure: no window, no DOM, no timers. The window (CD-2) reads this state and paints it.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A point in OS pixels (x right, y down). */
export interface OverlayPoint {
  x: number;
  y: number;
}

/** The smooth-move plan of the model cursor: from `start` to `end` over `durationMs`. */
export interface CursorMovePlan {
  start: OverlayPoint;
  end: OverlayPoint;
  /** Total move time in ms (0 = snap to the target at once). */
  durationMs: number;
}

/** The whole overlay state; every field is plain data. */
export interface OverlayState {
  /** Whether the overlay frame is shown at all. */
  visible: boolean;
  /** The cursor's target in OS pixels, or null when no step aims anywhere. */
  target: OverlayPoint | null;
  /** The smooth-move plan toward the target, or null when the cursor already sits there. */
  plan: CursorMovePlan | null;
  /** The caption of the step being run, or null. */
  caption: string | null;
  /** True while the user holds the takeover (Esc); the model must not move the cursor. */
  takenOver: boolean;
}

/** The events the control task's steps feed into the reducer. */
export type OverlayEvent =
  | { type: "step-start"; caption: string; target?: OverlayPoint }
  | { type: "step-end" }
  | { type: "take-over" }
  | { type: "release" }
  | { type: "done" };

/** How long the cursor eases from its plan's start to its end (ms). */
export const CURSOR_MOVE_MS = 350;

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/** The state before any step ran: nothing is shown. */
export const OVERLAY_INITIAL: OverlayState = {
  visible: false,
  target: null,
  plan: null,
  caption: null,
  takenOver: false,
};

/**
 * Folds one event into the overlay state. Pure: same state and event give the same result.
 *
 * @param state - The state before the event.
 * @param event - The step event.
 * @returns The new state.
 */
export function overlayReduce(state: OverlayState, event: OverlayEvent): OverlayState {
  switch (event.type) {
    case "step-start": {
      const end = event.target ?? state.target;
      const start = state.target ?? { x: 0, y: 0 };
      return {
        visible: true,
        target: end,
        plan:
          end && (end.x !== start.x || end.y !== start.y)
            ? { start, end, durationMs: CURSOR_MOVE_MS }
            : null,
        caption: event.caption,
        takenOver: state.takenOver,
      };
    }
    case "step-end":
      return { ...state, caption: null, plan: null };
    case "take-over":
      return { ...state, takenOver: true, plan: null };
    case "release":
      return { ...state, takenOver: false };
    case "done":
      return { ...OVERLAY_INITIAL, takenOver: state.takenOver };
  }
}

/**
 * Where the cursor should be drawn at a moment inside its move plan (linear easing).
 * Outside a plan the cursor sits on the target, or at the plan's start before it began.
 *
 * @param state - The current state.
 * @param elapsedMs - Milliseconds since the plan started.
 * @returns The cursor position in OS pixels, or null when there is nothing to draw.
 */
export function overlayCursorAt(state: OverlayState, elapsedMs: number): OverlayPoint | null {
  if (!state.plan) return state.target;
  const { start, end, durationMs } = state.plan;
  if (durationMs <= 0 || elapsedMs >= durationMs) return end;
  if (elapsedMs <= 0) return start;
  const t = elapsedMs / durationMs;
  return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
}

// ---------------------------------------------------------------------------
// Phase: what the computer-control task is doing right now (for the bar and the phone)
// ---------------------------------------------------------------------------

/** What a computer-control run is doing now: nothing, moving the cursor, clicking, typing, or waiting for the person. */
export type OverlayPhase = "idle" | "moving" | "clicking" | "typing" | "waiting";

/**
 * The phase for a planned step's action (`do`). Waiting for the person wins over everything.
 *
 * @param action - The step's `do` ("click", "type", "scroll", ...), or undefined between steps.
 * @param waiting - The task asks the person (status "needs-you").
 * @returns The phase.
 */
export function overlayPhaseOf(action: string | undefined, waiting = false): OverlayPhase {
  if (waiting || action === "ask") return "waiting";
  switch (action) {
    case "click":
    case "invoke":
    case "open_app":
      return "clicking";
    case "type":
    case "set_value":
    case "key":
      return "typing";
    case "scroll":
      return "moving";
    default:
      return "idle";
  }
}

/** The short label of a phase, Hebrew then English ("" for idle). */
export function overlayPhaseLabel(phase: OverlayPhase | undefined): { he: string; en: string } {
  switch (phase) {
    case "moving": return { he: "זז", en: "moving" };
    case "clicking": return { he: "לוחץ", en: "clicking" };
    case "typing": return { he: "מקליד", en: "typing" };
    case "waiting": return { he: "מחכה לך", en: "waiting for you" };
    default: return { he: "", en: "" };
  }
}
