import type { ReactNode } from "react";
import { getLocale, he$ } from "../i18n";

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
  if (!failed) return <p className="muted small" aria-busy="true">{L("טוען…", "Loading…")}</p>;
  return (
    <div className="row load-failed" role="status" style={{ flexWrap: "wrap", gap: 8, overflowWrap: "anywhere" }}>
      <span className="muted small grow">{L(`לא הצלחתי לטעון: ${what}. המחשב אולי עמוס.`, `Could not load ${what}. The computer may be busy.`)}</span>
      <button type="button" onClick={onRetry}>{L("נסה שוב", "Retry")}</button>
    </div>
  );
}
