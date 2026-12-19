import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { closePanel, openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import { RemotePage } from "./pages/RemotePage";
import { startPolling } from "./poll";
import { REMOTE_TOKEN_KEY, cardCanWake, remoteCardLine, type RemoteCardStatus } from "./remote-surface";
import { WAKE_ON_MS, WAKE_WAIT_MS, wakeStep, type WakeEvent, type WakeState } from "./remote-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import "./RemoteSurface.page.css";

/** The remote-control surface: a card in the message, and the page (monitor picker, live picture, taps) in the panel. */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** How often the card re-reads the state while a session is on (fast while a wake waits for a lit picture). */
const CARD_POLL_MS = 5000;
const CARD_WAKE_POLL_MS = 1500;

/** This tab's remote session token (set by the remote page), or null: the wake needs it. */
function tabToken(): string | null {
  try {
    return sessionStorage.getItem(REMOTE_TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * The card in the message: "Control the computer", its state and the number of monitors, Open. While a session's
 * picture is black it is the compact RemoteWakeNote: "The computer's screens are off", "Wake the screen" (only in
 * the tab that holds the session; it uses that tab's token) and "Open viewer". It re-reads the state only while a
 * session is on, and not while the page is hidden.
 *
 * @param props - `item`: the remote-control item (its `data` has the monitor count the tool saw).
 */
export function RemoteCard({ item }: SurfaceCardProps) {
  const [st, setSt] = useState<RemoteCardStatus>();
  const [wake, setWake] = useState<WakeState>("idle");
  const wakeRef = useRef<WakeState>("idle");
  const wakeOn = (e: WakeEvent) => {
    const n = wakeStep(wakeRef.current, e);
    if (n === wakeRef.current) return;
    wakeRef.current = n;
    setWake(n);
  };
  const read = () =>
    api<RemoteCardStatus>("/api/remote-desktop").then(
      (s) => {
        setSt(s);
        if (wakeRef.current === "waking") wakeOn(s.active && s.screens === "off" ? "dark" : "picture");
      },
      () => undefined,
    );
  useEffect(() => {
    void read();
  }, []);
  // Poll only while a session is on: an old card in a long chat costs nothing.
  const active = !!st?.active;
  useEffect(() => {
    if (!active) return;
    return startPolling(read, wake === "waking" ? CARD_WAKE_POLL_MS : CARD_POLL_MS, { whenHidden: "pause", skipFirst: true });
  }, [active, wake]);
  useEffect(() => {
    if (wake !== "waking" && wake !== "on") return;
    const t = setTimeout(() => wakeOn("timeout"), wake === "waking" ? WAKE_WAIT_MS : WAKE_ON_MS);
    return () => clearTimeout(t);
  }, [wake]);
  let monitors = 0;
  try {
    monitors = Number((JSON.parse(item.data ?? "{}") as { monitors?: unknown }).monitors) || 0;
  } catch {
    // an item without data: no count
  }
  const token = tabToken();
  const screensOff = !!st?.active && !!st.screens;
  const showWake = cardCanWake(st, token) || wake === "on" || wake === "waking";
  const wakeScreen = () => {
    if (!token) return;
    wakeOn("tap");
    void api<{ ok: boolean }>("/api/remote-desktop/wake", { method: "POST", body: { s: token } }).then((r) => !r.ok && wakeOn("refused"), () => wakeOn("refused"));
  };
  const openLabel = screensOff ? L("פתיחת הצפייה", "Open viewer") : L("פתיחה", "Open");
  return (
    <div className="remote-card-wrap">
      <button type="button" className="item-card remote-card" onClick={() => openSurface(item)} aria-label={`${openLabel}: ${L("שליטה במחשב מהטלפון", "Control the computer from the phone")}`}>
        <span className="item-card-icon" aria-hidden="true">{screensOff ? "🌙" : "📱"}</span>
        <span className="item-card-text" dir="auto"><strong>{L("שליטה במחשב מהטלפון", "Control the computer")}</strong><small>{remoteCardLine(st, monitors, getLocale() === "he")}</small></span>
        <span className="item-card-open">{openLabel} ›</span>
      </button>
      {showWake && (
        <div className="remote-card-wake row wrap" role="status">
          <button type="button" className={wake === "on" ? "ghost" : "primary"} disabled={wake === "waking" || wake === "on"} onClick={wakeScreen}>
            {wake === "waking" ? L("מעיר…", "Waking…") : wake === "on" ? `✓ ${L("המסך פעיל", "Screen is on")}` : wake === "failed" ? L("נסה שוב", "Try again") : `☀ ${L("העיר את המסך", "Wake the screen")}`}
          </button>
          {wake === "failed" && <small dir="auto">{L("לא הצלחתי להעיר את המסך", "Could not wake the screen")}</small>}
        </div>
      )}
    </div>
  );
}

/**
 * The panel: the same page as `#/remote` (on the phone: the PIN, then the monitor picker, the live picture, trackpad
 * or touch, "pull the focused window here" and "follow the cursor"; on the PC: the switch and the PIN), full screen on
 * a phone.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function RemotePanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="remote-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">📱 {L("שליטה במחשב", "Control the computer")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="remote-sf-body"><RemotePage /></div>
    </div>
  );
}
