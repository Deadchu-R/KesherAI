/**
 * The shared frame of the status surfaces (AppUpdatesSurface, AutonomySurface, StaleMoveSurface): the live loader, the
 * card in the message (at most 560 px, its four states), and the side panel's bar. Only those surfaces import it, so it
 * loads with them and never with the chat page. Every action is the surface's own API call, never a chat message.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getLocale, he$ } from "./i18n";
import { closePanel, openSurface } from "./ArtifactPanel";
import { EmptyState, ErrorRetry, LoadingRows } from "./ui/StateViews";
import type { LoadState } from "./status-surfaces-view";
import type { SurfaceItem } from "./surfaces";
import type { Tone } from "./ui/Rows";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { IconButton } from "./ui/IconButton";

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
  if (state === "loading") return <div className="status-note"><LoadingRows what={L("את הכרטיס", "this card")} rows={2} /></div>;
  if (state === "empty") return <div className="status-note"><EmptyState text={empty} /></div>;
  if (state === "error") return <div className="status-note"><ErrorRetry what={L("לא נטען", "Could not load")} why={error} onRetry={retry} /></div>;
  return null;
}

/**
 * The card in the message (the page's design, shorter): icon, title, the page's state as a word, two or three facts
 * (the children), one primary action and Open (the side panel; full screen on a phone). With an `action` the footer
 * holds it beside Open and stacks at 390 px (each on its own 44 px row); without one, Open stays in the title row.
 *
 * @param props - The chat `item`, `icon`, `title`, the load `state`, its `error`, `retry`, the `empty` words, the done
 *   `children`, and optionally `stateWord` (+ `tone`) at the end of the title row and one primary `action`.
 */
export function StatusCard({ item, icon, title, state, error, retry, empty, children, stateWord, tone, action }: { item: SurfaceItem; icon: ReactNode; title: string; state: LoadState; error: string; retry: () => void; empty: string; children?: ReactNode; stateWord?: string; tone?: Tone; action?: { label: string; onClick: () => void; busy?: boolean } }) {
  const open = <Button variant="link" className="item-card-open" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${title}`}>{L("פתיחה", "Open")} ›</Button>;
  const footer = !!action && state === "done";
  return (
    <Card variant="card" className={`has-head stack status-card status-${state}`} data-surface={item.surface}>
      <div className="card-head status-card-head">
        <span className="item-card-icon card-head-icon" aria-hidden="true">{icon}</span>
        <strong className="card-head-title status-card-title" dir="auto">{title}</strong>
        {stateWord && state === "done" && <span className={`card-head-state tone-${tone ?? "muted"}`} dir="auto">{stateWord}</span>}
        {!footer && open}
      </div>
      {state === "done" ? children : <StateNote state={state} empty={empty} error={error} retry={retry} />}
      {footer && (
        <div className="status-card-actions">
          <Button type="button" variant="primary" disabled={action.busy} onClick={action.onClick}>{action.label}</Button>
          {open}
        </div>
      )}
    </Card>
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
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">{icon} {title}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body stack">{children}</div>
    </div>
  );
}
