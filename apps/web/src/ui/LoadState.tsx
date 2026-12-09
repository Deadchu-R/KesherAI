import { useEffect, useState, type ReactNode } from "react";
import { getLocale, he$ } from "../i18n";
import { ErrorRetry, LoadingRows } from "./StateViews";

/** After this long the loading line adds that the computer is busy and nothing is lost (ms). */
export const LOAD_SLOW_MS = 5_000;

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * What a page part shows while its data has not arrived: "Loading…", or, when the request failed or timed out, a
 * short message with Retry (the shared `LoadingRows` / `ErrorRetry`). Used instead of returning nothing (an empty box looks like a broken page).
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
  if (failed) return <ErrorRetry what={L(`לא הצלחתי לטעון: ${what}.`, `Could not load ${what}.`)} why={L("המחשב אולי עמוס.", "The computer may be busy.")} onRetry={onRetry} />;
  return (
    <>
      <LoadingRows what={what} rows={2} />
      {slow && (
        <div className="row load-slow" style={{ justifyContent: "center", gap: "var(--sp-2)" }}>
          <span className="muted small" dir="auto">{L("המחשב עסוק, הכול בסדר ואין צורך לעשות כלום.", "The computer is busy; nothing is lost and there is nothing to do.")}</span>
          <button type="button" onClick={onRetry}>{L("נסה עכשיו", "Try now")}</button>
        </div>
      )}
    </>
  );
}
