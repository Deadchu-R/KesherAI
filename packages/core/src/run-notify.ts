/**
 * Which notifications an inbox run may send (Settings › Notifications › Task runs): a run that needs an approval and a
 * run that failed always tell by default; a run that finished well tells only when the user turned that on.
 */

/** What a run's notification is about, for the three switches. */
export type RunNoteKind = "run-done" | "run-failed" | "run-approval";

/** The switches in `config.notifications`; a missing one has its default (done: off, failed and approval: on). */
export interface RunNoteSwitches {
  runDone?: boolean;
  runFailed?: boolean;
  runApproval?: boolean;
}

/**
 * Whether a run notification of this kind may be sent.
 *
 * @param kind - What it is about; undefined (not a run notification) is always allowed.
 * @param n - The notification settings.
 * @returns true when it may go out.
 */
export function runNoteAllowed(kind: RunNoteKind | undefined, n: RunNoteSwitches): boolean {
  if (kind === "run-done") return n.runDone === true;
  if (kind === "run-failed") return n.runFailed !== false;
  if (kind === "run-approval") return n.runApproval !== false;
  return true;
}
