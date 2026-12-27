import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The note's four states: waking, nothing to wake, the wake failed, the screen is on. */
export type WakeNoteState = "loading" | "empty" | "error" | "done";

/**
 * The note for a computer or screen that is off (board RemoteWakeNote): one wrapping row for the chat card, the same
 * markup in the viewer at 390 and 1280 px. Props-driven; the wake button is the existing wake, and the optional
 * "continue on a cloud model" button only calls `onCloud` (the caller uses the chat's model switch; nothing is sent
 * to a provider by the note itself). Buttons are 44 px; the state is words plus a mark, never colour alone.
 *
 * @param p.state - Which of the four states to show.
 * @param p.onWake - The "Wake the screen" tap (shown in "empty" and "error").
 * @param p.onCloud - When given, the one-tap "Continue on a cloud model meanwhile" button (shown while waking and after a failure).
 * @param p.cloudName - The cloud model's name, shown in the cloud button.
 * @param p.detail - Replaces the state's default sentence.
 */
export function RemoteWakeNote(p: { state: WakeNoteState; onWake: () => void; onCloud?: () => void; cloudName?: string; detail?: string }) {
  const { state } = p;
  const line =
    p.detail ??
    (state === "loading" ? L("מעיר…", "Waking…") : state === "done" ? L("המסך פעיל", "Screen is on") : state === "error" ? L("לא הצלחתי להעיר את המסך", "Could not wake the screen") : L("המסך כבוי", "The screen is off"));
  return (
    <div className={`remote-card-wake remote-wake-note row wrap ${state}`} role="status" aria-busy={state === "loading"}>
      <Button variant={state === "done" ? "normal" : "primary"} className={state === "done" ? "ghost" : undefined} disabled={state === "loading" || state === "done"} onClick={p.onWake}>
        {state === "loading" ? L("מעיר…", "Waking…") : state === "done" ? `✓ ${L("המסך פעיל", "Screen is on")}` : state === "error" ? L("נסה שוב", "Try again") : `☀ ${L("העיר את המסך", "Wake the screen")}`}
      </Button>
      {(state === "error" || p.detail) && <small dir="auto">{line}</small>}
      {p.onCloud && (state === "loading" || state === "error") && (
        <Button variant="quiet" className="remote-wake-cloud" onClick={p.onCloud}><span>☁ {L("המשך במודל בענן בינתיים", "Continue on a cloud model meanwhile")}{p.cloudName ? <> <small dir="auto">({p.cloudName})</small></> : null}</span></Button>
      )}
    </div>
  );
}
