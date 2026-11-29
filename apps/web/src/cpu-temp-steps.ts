/**
 * The step card for installing the processor temperature reader (ProcessorCard.tsx): which of the three steps is current,
 * done or failed, from what GET /api/cpu-temp reports. Pure (no React), so the states are tested on their own.
 *
 * The steps: 1. Windows asks for permission (a window named Windows PowerShell). 2. A second window may ask to install the
 * PawnIO driver. 3. Done: the temperature shows.
 */

/** The parts of the status the card reads (cpu-temp.ts `CpuTempStatus`). */
export interface StepStatus {
  installed: boolean;
  running: boolean;
  busy?: "installing" | "starting" | "stopping" | "removing";
  prompt?: "waiting" | "approved" | "declined" | "timeout";
}

/** One step's state. */
export type StepState = "todo" | "active" | "done" | "failed";

/** What the card says now: the live line and each step's state. */
export interface StepView {
  /** "idle": nothing started; "download": fetching the file; "waiting": the prompt is open; "approved": prompt answered Yes. */
  phase: "idle" | "download" | "waiting" | "approved" | "declined" | "timeout" | "done";
  steps: [StepState, StepState, StepState];
  /** Show the "the window did not appear?" hint (while waiting, and after a failure). */
  hint: boolean;
  /** The person can press the button again. */
  retry: boolean;
}

/**
 * Works out the step card from the reader's status.
 *
 * @param s - The status (or undefined before the first answer).
 */
export function stepView(s: StepStatus | undefined): StepView {
  if (!s) return { phase: "idle", steps: ["todo", "todo", "todo"], hint: false, retry: false };
  if (s.running) return { phase: "done", steps: ["done", "done", "done"], hint: false, retry: false };
  if (s.busy === "installing") return { phase: "download", steps: ["todo", "todo", "todo"], hint: false, retry: false };
  if (s.prompt === "declined" || s.prompt === "timeout") return { phase: s.prompt, steps: ["failed", "todo", "todo"], hint: true, retry: true };
  if (s.prompt === "approved") return { phase: "approved", steps: ["done", "active", "todo"], hint: false, retry: false };
  // Starting with no answer yet from the server counts as waiting: the prompt is what the start waits for.
  if (s.busy === "starting" || s.prompt === "waiting") return { phase: "waiting", steps: ["active", "todo", "todo"], hint: true, retry: false };
  return { phase: "idle", steps: ["todo", "todo", "todo"], hint: false, retry: false };
}
