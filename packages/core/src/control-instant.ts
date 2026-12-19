/**
 * Ideas from Freefall (a voice and screen computer agent; ideas only, no code taken) for computer tasks
 * (control-task.ts), r-20261219-39. Pure rules, tested without a computer:
 * - instant commands: a short goal such as "scroll down" or "go back" is one key press, done without a model call;
 * - modes: drive (acts), dry-run (shows each step it would take and does nothing), guide (shows the step and waits
 *   for the user to do it);
 * - the user takes over: Esc pressed twice stops the task; the user's own mouse or keyboard pauses it until they have
 *   been idle for a moment.
 *
 * Every instant command still goes through the task's safety gate (stepVerdict and the tool's own askFirst).
 */
import type { PlanStep } from "./control-task-rules.js";

/** How a computer task works: drive acts, dry-run only shows, guide shows and waits for the user to do it. */
export type ControlMode = "drive" | "dry-run" | "guide";

/** The modes a request may name. */
export const CONTROL_MODES: readonly ControlMode[] = ["drive", "dry-run", "guide"];

/** The instant commands: a phrase (English or Hebrew, whole goal) and the key it presses. */
const INSTANT: Array<[RegExp, string, string]> = [
  [/^(scroll|page) down$|^גלול (ל)?מטה$|^גלילה (ל)?מטה$/i, "pagedown", "scroll down"],
  [/^(scroll|page) up$|^גלול (ל)?מעלה$|^גלילה (ל)?מעלה$/i, "pageup", "scroll up"],
  [/^(go )?back$|^(תחזור|חזור|חזרה) (אחורה|לקודם)?$|^אחורה$/i, "alt+left", "go back"],
  [/^(go )?forward$|^קדימה$/i, "alt+right", "go forward"],
  [/^(refresh|reload)( the page)?$|^רענן$|^רענון$/i, "f5", "refresh"],
  [/^(go to )?(the )?top$|^למעלה$|^לראש העמוד$/i, "ctrl+home", "go to the top"],
  [/^(go to )?(the )?bottom$|^למטה$|^לסוף העמוד$/i, "ctrl+end", "go to the bottom"],
  [/^next tab$|^לשונית הבאה$/i, "ctrl+tab", "next tab"],
  [/^(previous|prev) tab$|^לשונית קודמת$/i, "ctrl+shift+tab", "previous tab"],
  [/^(press )?(escape|esc)$|^ביטול$/i, "esc", "escape"],
  [/^(press )?enter$|^אישור$/i, "enter", "enter"],
];

/**
 * A goal that is one instant command, as the step it is (a key press); a goal that needs planning gives undefined.
 *
 * @param goal - The task's goal (spoken or typed).
 * @returns The key step, or undefined.
 */
export function instantCommand(goal: string): PlanStep | undefined {
  const g = goal.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  if (g.length > 40) return undefined;
  const hit = INSTANT.find(([re]) => re.test(g));
  return hit ? { do: "key", keys: hit[1], note: `Instant command: ${hit[2]} (no model).` } : undefined;
}

/**
 * Reads a request's mode.
 *
 * @param v - The body's `mode` (absent: drive).
 * @returns The mode, or undefined when it is not one.
 */
export function parseMode(v: unknown): ControlMode | undefined {
  if (v === undefined) return "drive";
  return CONTROL_MODES.find((m) => m === v);
}

/** How close two Esc presses must be to stop a task (ms). */
export const DOUBLE_ESC_MS = 700;

/** How long the user must leave the mouse and keyboard alone before a paused task goes on (ms). */
export const TAKE_OVER_IDLE_MS = 3000;

/**
 * Watches what the user does while a task runs: Esc twice stops it, the user's own input pauses it. The events come
 * from whoever can see them (the desktop app, the phone's remote view) through `POST /api/control/tasks/interrupt`.
 */
export class TakeOverWatch {
  private lastEsc = -Infinity;
  private stopAsked = false;
  private lastInput = -Infinity;

  /**
   * One event from the user.
   *
   * @param kind - `esc` (the Esc key) or `input` (their own mouse or keyboard).
   * @param at - When (ms).
   */
  event(kind: "esc" | "input", at: number): void {
    this.lastInput = at;
    if (kind !== "esc") return;
    if (at - this.lastEsc <= DOUBLE_ESC_MS) this.stopAsked = true;
    this.lastEsc = at;
  }

  /**
   * What the task should do now.
   *
   * @param now - The clock (ms).
   * @returns `stop` once after Esc twice, `pause` while the user was active in the last {@link TAKE_OVER_IDLE_MS}, else `go`.
   */
  check(now: number): "stop" | "pause" | "go" {
    if (this.stopAsked) {
      this.stopAsked = false;
      return "stop";
    }
    return now - this.lastInput < TAKE_OVER_IDLE_MS ? "pause" : "go";
  }

  /** Forgets everything (a new task starts). */
  reset(): void {
    this.lastEsc = -Infinity;
    this.lastInput = -Infinity;
    this.stopAsked = false;
  }
}
