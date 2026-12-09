import { useEffect, useState, type ReactNode } from "react";
import { getLocale, he$ } from "../i18n";

/** After this long the loading line adds that the computer is busy and nothing is lost (ms). */
export const LOAD_SLOW_MS = 5_000;

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * What a page part shows while its data has not arrived: "Loading…", or, when the request failed or timed out, a
 * short message with Retry. Used instead of returning nothing (an empty box looks like a broken page).
 *
 * @param props.failed - Whether the request failed (false while it is still loading).
 * @param props.what - What was being loaded, in the user's words (for example "Google Drive").
 * @param props.onRetry - Asks again.
 */
export function LoadState({ failed, what, onRetry }: { failed: boolean; what: string; onRetry: () => void }): ReactNode {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (failed) return;
    const t = setTimeout(() => setSlow(true), LOAD_SLOW_MS);
    return () => clearTimeout(t);
  }, [failed]);
  if (!failed) {
    return (
      <div className="row" role="status" aria-busy="true" style={{ flexWrap: "wrap", gap: 8, overflowWrap: "anywhere" }}>
        <span className="spinner" aria-hidden style={{ width: 14, height: 14, flex: "none" }} />
        <span className="muted small grow" style={{ minWidth: 0 }}>{slow ? L(`עדיין טוען: ${what}. המחשב עסוק, הכול בסדר ואין צורך לעשות כלום.`, `Still loading ${what}. The computer is busy; nothing is lost and you need not do anything.`) : L("טוען…", "Loading…")}</span>
        {slow && <button type="button" onClick={onRetry}>{L("נסה עכשיו", "Try now")}</button>}
      </div>
    );
  }
  return (
    <div className="row load-failed" role="status" style={{ flexWrap: "wrap", gap: 8, overflowWrap: "anywhere" }}>
      <span className="muted small grow">{L(`לא הצלחתי לטעון: ${what}. המחשב אולי עמוס.`, `Could not load ${what}. The computer may be busy.`)}</span>
      <button type="button" onClick={onRetry}>{L("נסה שוב", "Retry")}</button>
    </div>
  );
}
