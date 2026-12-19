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

/** How long after the task's own action input is taken as its echo, not the owner's (ms). */
export const OWN_ECHO_MS = 800;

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
  private ownUntil = -Infinity;

  /**
   * One event from the user.
   *
   * @param kind - `esc` (the Esc key) or `input` (their own mouse or keyboard).
   * @param at - When (ms).
   */
  event(kind: "esc" | "input", at: number): void {
    // Input right after the task's own action is most likely its echo (a cursor move), not the owner.
    if (kind === "input" && at < this.ownUntil) return;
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

  /**
   * The task itself just acted: input in the next {@link OWN_ECHO_MS} is not counted as the owner's.
   *
   * @param at - When (ms).
   */
  own(at: number): void {
    this.ownUntil = at + OWN_ECHO_MS;
  }

  /** Forgets everything (a new task starts). */
  reset(): void {
    this.lastEsc = -Infinity;
    this.lastInput = -Infinity;
    this.stopAsked = false;
    this.ownUntil = -Infinity;
  }
}

/** Asks a small fast model one yes/no question; undefined when it cannot answer (no model, slow, unclear). */
export type YesNo = (question: string, signal?: AbortSignal) => Promise<boolean | undefined>;

/**
 * Reads a model's yes/no answer: the first word decides; anything else is no answer.
 *
 * @param text - The model's text.
 * @returns true, false or undefined.
 */
export function readYesNo(text: string): boolean | undefined {
  const w = text.trim().replace(/^[^\p{L}]+/u, "").toLowerCase().split(/[^\p{L}]+/u)[0] ?? "";
  if (w === "yes" || w === "כן") return true;
  if (w === "no" || w === "לא") return false;
  return undefined;
}

/**
 * The quick risk check's question for one step (Freefall: a small fast model asks "is this action risky"). Only the
 * step's metadata goes in: the goal, the app and the step's short description, never page text or a picture.
 *
 * @param o.goal - The task's goal.
 * @param o.app - The app in front.
 * @param o.step - The step as the task describes it (`press Button "Install"`).
 */
export function riskQuestion(o: { goal: string; app: string; step: string }): string {
  return [
    "A computer agent is about to do one step for its owner. Answer with one word, yes or no.",
    "Is this step risky: could it lose data, spend money, send something to other people, change security or account settings, or do something the goal did not ask for?",
    `Goal: ${o.goal.slice(0, 300)}`,
    `App in front: ${o.app.slice(0, 60) || "unknown"}`,
    `Step: ${o.step.slice(0, 200)}`,
  ].join("\n");
}

/** Words that address the agent directly at the start of what was said. */
const WAKE = /^(hey |ok |okay )?(kesher|kesherai|computer|agent)\b|^(היי |הי )?(קשר|מחשב|סוכן)(?=$|[\s,.!?:])/i;

/**
 * Whether something the owner said (push-to-talk, a dictated line) is meant for the agent, Freefall's "is this speech
 * for the agent": the rules decide first (a wake word or an instant command: yes; empty or a few filler words: no),
 * and only the rest goes to the quick model. No answer from it means no (nothing runs by accident).
 *
 * @param text - What was said, as text.
 * @param decide - The quick yes/no model (absent: only the rules).
 * @param signal - Stops the ask.
 * @returns Whether to act on it.
 */
export async function speechForAgent(text: string, decide?: YesNo, signal?: AbortSignal): Promise<boolean> {
  const t = text.trim();
  if (t.length < 2) return false;
  if (WAKE.test(t) || instantCommand(t)) return true;
  if (/^(um+|uh+|hmm+|ok|okay|yeah|yes|no|אה+|אממ+|כן|לא|אוקיי)[.!?]*$/i.test(t)) return false;
  if (!decide) return false;
  const q = [
    "Someone near a computer said the line below while an agent that controls the computer was listening. Answer with one word, yes or no.",
    "Is it an instruction for the computer agent to do something on the computer (not talk to another person, not thinking aloud)?",
    `Line: ${t.slice(0, 400)}`,
  ].join("\n");
  return (await decide(q, signal).catch(() => undefined)) === true;
}

/**
 * A goal said with a wake word, without the wake word ("Kesher, scroll down" → "scroll down").
 *
 * @param text - What was said.
 */
export function withoutWakeWord(text: string): string {
  return text.trim().replace(WAKE, "").replace(/^[\s,.:!-]+/, "").trim();
}
