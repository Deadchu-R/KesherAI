import { useEffect, useState } from "react";
import { api } from "./api";
import { closePanel, openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import { RemotePage } from "./pages/RemotePage";
import { remoteCardLine } from "./remote-surface";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

/** The remote-control surface: a card in the message, and the page (monitor picker, live picture, taps) in the panel. */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The page's own status: on, a PIN, and whether a phone is in control now. */
type Status = { enabled: boolean; hasPin: boolean; active: boolean };

/**
 * The card in the message: "Control the computer", its state and the number of monitors, Open.
 *
 * @param props - `item`: the remote-control item (its `data` has the monitor count the tool saw).
 */
export function RemoteCard({ item }: SurfaceCardProps) {
  const [st, setSt] = useState<Status>();
  useEffect(() => {
    let live = true;
    void api<Status>("/api/remote-desktop").then((s) => live && setSt(s), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  let monitors = 0;
  try {
    monitors = Number((JSON.parse(item.data ?? "{}") as { monitors?: unknown }).monitors) || 0;
  } catch {
    // an item without data: no count
  }
  return (
    <button type="button" className="item-card remote-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("שליטה במחשב מהטלפון", "Control the computer from the phone")}`}>
      <span className="item-card-icon" aria-hidden="true">📱</span>
      <span className="item-card-text" dir="auto"><strong>{L("שליטה במחשב מהטלפון", "Control the computer")}</strong><small>{remoteCardLine(st, monitors, getLocale() === "he")}</small></span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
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
