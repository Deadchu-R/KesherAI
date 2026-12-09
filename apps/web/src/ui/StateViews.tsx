import { useEffect, useState, type ReactNode } from "react";
import { getLocale, he$ } from "../i18n";
import { LineIcon } from "./Glyph";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** After this long the loading rows add a number of seconds (docs/DESIGN_RULES.md section 4: "after 10 s a number"). */
export const LOADING_NUMBER_MS = 10_000;

/**
 * The word line under the skeleton rows: what loads, and after `LOADING_NUMBER_MS` how many seconds it has taken.
 *
 * @param what - What loads, in the user's words ("the app updates").
 * @param seconds - Seconds since loading started.
 * @param he - Whether to write Hebrew.
 */
export function loadingWord(what: string, seconds: number, he: boolean): string {
  const base = he ? `טוען: ${what}` : `Loading ${what}`;
  return seconds * 1000 >= LOADING_NUMBER_MS ? `${base} · ${seconds} ${he ? "שנ׳" : "s"}` : base;
}

/**
 * The empty state of a card or list: an icon, one calm sentence that says why it is empty (and what to do), and at
 * most one action. Never a blank card. Wraps long text, RTL safe (`dir="auto"`), and the action is a 44 px button.
 *
 * @param p.icon - A line-icon name from `GLYPHS` (default "box").
 * @param p.text - The one sentence.
 * @param p.action - The one button (label and what it does); leave out when there is nothing to do.
 */
export function EmptyState(p: { icon?: string; text: ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="state-view state-empty" data-testid="empty-state">
      <span className="state-icon"><LineIcon name={p.icon ?? "box"} size={20} /></span>
      <p className="state-text" dir="auto">{p.text}</p>
      {p.action && <button type="button" className="state-action" onClick={p.action.onClick}>{p.action.label}</button>}
    </div>
  );
}

/**
 * Loading: a skeleton of rows (not a spinner alone) and a word saying what loads; after 10 s the word gets a number.
 *
 * @param p.what - What loads, in the user's words.
 * @param p.rows - How many skeleton rows (default 3).
 */
export function LoadingRows(p: { what: string; rows?: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="state-view state-loading" role="status" aria-busy="true" data-testid="loading-rows">
      <div className="state-skel" aria-hidden>
        {Array.from({ length: p.rows ?? 3 }, (_, i) => <span key={i} className="state-skel-row" />)}
      </div>
      <p className="state-text muted small" dir="auto">{loadingWord(p.what, seconds, getLocale() === "he")}</p>
    </div>
  );
}

/**
 * Error: what failed, why in one line, and one Retry button.
 *
 * @param p.what - What failed, in the user's words ("Could not read the memory").
 * @param p.why - The reason in one line (optional).
 * @param p.onRetry - Asks again.
 * @param p.busy - Disables the button while a retry runs.
 */
export function ErrorRetry(p: { what: string; why?: string; onRetry: () => void; busy?: boolean }) {
  return (
    <div className="state-view state-error" role="alert" data-testid="error-retry">
      <span className="state-icon"><LineIcon name="close" size={20} /></span>
      <p className="state-text" dir="auto"><b>{p.what}</b>{p.why ? <> <span className="muted">{p.why}</span></> : null}</p>
      <button type="button" className="state-action" disabled={p.busy} onClick={p.onRetry}>{L("נסה שוב", "Retry")}</button>
    </div>
  );
}
