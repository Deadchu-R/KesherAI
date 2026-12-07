/**
 * The shared frame of the status surfaces (AppUpdatesSurface, AutonomySurface, StaleMoveSurface): the live loader, the
 * card in the message (at most 560 px, its four states), and the side panel's bar. Only those surfaces import it, so it
 * loads with them and never with the chat page. Every action is the surface's own API call, never a chat message.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getLocale, he$ } from "./i18n";
import { closePanel, openSurface } from "./ArtifactPanel";
import type { LoadState } from "./status-surfaces-view";
import type { SurfaceItem } from "./surfaces";

/** Hebrew or English by the app's language. */
export const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Loads one server answer and keeps it fresh while the surface is shown (the phone too: `api` goes through remote).
 *
 * @param load - Reads the answer (one or more API calls).
 * @param everyMs - How often to read again (0: only on open and on `reload`).
 * @returns The answer (null until the first one), the last error, and `reload`.
 */
export function useLive<T>(load: () => Promise<T>, everyMs: number): { data: T | null; error: string; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  // `load` is a fresh closure each render: keep the newest in a ref so `reload` stays the same function.
  const loader = useRef(load);
  loader.current = load;
  const reload = useCallback(() => void loader.current().then((d) => { setData(d); setError(""); }, (e: Error) => setError(e.message || "error")), []);
  useEffect(() => {
    reload();
    if (!everyMs) return;
    // Paused while the window is hidden, like the other pollers.
    const t = setInterval(() => document.visibilityState !== "hidden" && reload(), everyMs);
    return () => clearInterval(t);
  }, [reload, everyMs]);
  return { data, error, reload };
}

/**
 * The note for the loading, error and empty states (the done state shows the surface's own body).
 *
 * @param props - `state`, the `empty` words, the `error` text and `retry`.
 */
export function StateNote({ state, empty, error, retry }: { state: LoadState; empty: string; error: string; retry: () => void }) {
  if (state === "loading") return <p className="muted small status-note" role="status">{L("טוען…", "Loading…")}</p>;
  if (state === "empty") return <p className="muted small status-note" dir="auto">{empty}</p>;
  if (state === "error") {
    return (
      <div className="row wrap status-note" role="alert">
        <span className="grow error small" dir="auto">{L("לא נטען", "Could not load")}: {error}</span>
        <button type="button" onClick={retry}>{L("נסה שוב", "Retry")}</button>
      </div>
    );
  }
  return null;
}

/**
 * The card in the message: icon, title, state or summary, and Open (the side panel; full screen on a phone).
 *
 * @param props - The chat `item`, `icon`, `title`, the load `state`, its `error`, `retry`, the `empty` words and the done `children`.
 */
export function StatusCard({ item, icon, title, state, error, retry, empty, children }: { item: SurfaceItem; icon: ReactNode; title: string; state: LoadState; error: string; retry: () => void; empty: string; children?: ReactNode }) {
  return (
    <div className={`card stack status-card status-${state}`} data-surface={item.surface}>
      <div className="row status-card-head">
        <span className="item-card-icon" aria-hidden="true">{icon}</span>
        <strong className="grow status-card-title" dir="auto">{title}</strong>
        <button type="button" className="ghost item-card-open" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${title}`}>{L("פתיחה", "Open")} ›</button>
      </div>
      {state === "done" ? children : <StateNote state={state} empty={empty} error={error} retry={retry} />}
    </div>
  );
}

/**
 * The side panel's frame: back to the chat, title, full screen and close, then the body.
 *
 * @param props - `icon`, `title`, `full` / `onFull` and the body.
 */
export function StatusPanel({ icon, title, full, onFull, className, children }: { icon: ReactNode; title: string; full: boolean; onFull: () => void; className: string; children: ReactNode }) {
  return (
    <div className={`fl-sf status-panel ${className}`}>
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">{icon} {title}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body stack">{children}</div>
    </div>
  );
}
