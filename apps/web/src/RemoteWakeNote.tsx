import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The note's four states: waking, nothing to wake, the wake failed, the screen is on. */
export type WakeNoteState = "loading" | "empty" | "error" | "done" | "timeout";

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
 * @param p.elapsedSec - Seconds since the wake began (tabular-nums timer while waking).
 * @param p.mac - The computer's MAC address, isolated in a left-to-right bdi.
 * @param p.ip - The computer's IP address, isolated the same way.
 * @param p.detail - Replaces the state's default sentence.
 */
export function RemoteWakeNote(p: { state: WakeNoteState; onWake: () => void; onCloud?: () => void; cloudName?: string; detail?: string; elapsedSec?: number; mac?: string; ip?: string }) {
  const { state } = p;
  const line =
    p.detail ??
    (state === "loading" ? L("מעיר…", "Waking…") : state === "done" ? L("המסך פעיל", "Screen is on") : state === "error" ? L("לא הצלחתי להעיר את המסך", "Could not wake the screen") : L("המסך כבוי", "The screen is off"));
  const mmss = (n: number) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
  const badge = state === "loading" ? "⏳" : state === "done" ? "✓" : state === "empty" ? "☾" : "⚠";
  const failed = state === "error" || state === "timeout";
  const checks = [L("המחשב מחובר לחשמל ולרשת", "The computer is plugged in and on the network"), L("ה-Wake-on-LAN מופעל ב-BIOS", "Wake-on-LAN is on in the BIOS"), L("אותה רשת Wi-Fi או כבל", "Same Wi-Fi or cable network")];
  return (
    <div className={`remote-card-wake remote-wake-note row wrap ${state}`} role="status" aria-busy={state === "loading"}>
      <button type="button" className={state === "done" ? "ghost" : "primary"} disabled={state === "loading" || state === "done"} onClick={p.onWake}>
        {state === "loading" ? L("מעיר…", "Waking…") : state === "done" ? `✓ ${L("המסך פעיל", "Screen is on")}` : failed ? L("נסה שוב", "Try again") : `☀ ${L("העיר את המסך", "Wake the screen")}`}
      </button>
      <span className="remote-wake-badge" aria-hidden="true">{badge}</span>
      {state === "loading" && p.elapsedSec != null && <small className="remote-wake-timer">{mmss(p.elapsedSec)}</small>}
      {(failed || p.detail) && <small dir="auto">{state === "timeout" && !p.detail ? L("המחשב לא ענה בזמן", "The computer did not answer in time") : line}</small>}
      {(p.mac || p.ip) && <small className="remote-wake-addr">{p.mac && <bdi dir="ltr">{p.mac}</bdi>} {p.ip && <bdi dir="ltr">{p.ip}</bdi>}</small>}
      {state === "timeout" && <ul className="remote-wake-checklist">{checks.map((c) => <li key={c}>{c}</li>)}</ul>}
      {p.onCloud && (state === "loading" || failed) && (
        <button type="button" className="ghost remote-wake-cloud" onClick={p.onCloud}>☁ {L("המשך במודל בענן בינתיים", "Continue on a cloud model meanwhile")}{p.cloudName ? <small dir="auto"> ({p.cloudName})</small> : null}</button>
      )}
    </div>
  );
}
