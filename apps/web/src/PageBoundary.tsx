import { Component, useEffect, useState, type ReactNode } from "react";
import { getLocale, he$ } from "./i18n";
import { SLOW_LOAD_MS, clearShell, errorDetails, isChunkError, recoverFromStale, reportClientError } from "./stale-shell";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Reloads the page with the kept copies (service worker cache) cleared, so the computer's own files load. */
const reload = (): void => void clearShell().then(() => location.reload());

/**
 * What the user sees instead of a blank page: a short readable message with Try again (the page renders again without
 * a reload, the usual fix after a passing fault), Reload, Copy details and a way home. The raw error text is folded
 * into "Details" (closed), so a crash does not greet the user with a stack message; when open it wraps and never
 * leaves the box (390 px and 1280 px). A code file that could not load (an update changed the files) is explained as
 * such, and Reload is the main button, since only a reload fixes it.
 *
 * @param props.error - What went wrong.
 * @param props.where - The page address or panel name (shown in the copied details).
 * @param props.compact - A panel inside a page: smaller, no heading page padding, no "Home" link.
 * @param props.onRetry - Tries the same page again without reloading (omit to hide the button).
 */
export function ErrorCard({ error, where, compact, onRetry }: { error: Error; where: string; compact?: boolean; onRetry?: () => void }): ReactNode {
  const [copied, setCopied] = useState(false);
  const stale = isChunkError(error.message);
  const retryFirst = !!onRetry && !stale;
  const copy = (): void => {
    const text = errorDetails(error, where, typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : undefined);
    void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined);
  };
  return (
    <Card variant="bare" className={compact ? "error-card compact" : "page error-card"} role="alert">
      <h1>{L("משהו השתבש בדף הזה", "Something went wrong in this page")}</h1>
      <p className="muted">
        {stale
          ? L("KesherAI התעדכנה והדף הזה עוד ישן. טעינה מחדש תביא את הגרסה החדשה.", "KesherAI was updated and this page is still the old one. Reloading brings the new version.")
          : retryFirst
            ? L("שאר האפליקציה עובדת. נסה שוב, ואם זה חוזר טען מחדש או העתק את הפרטים.", "The rest of the app still works. Try again; if it comes back, reload or copy the details.")
            : L("שאר האפליקציה עובדת. אפשר לטעון מחדש או להעתיק את הפרטים.", "The rest of the app still works. You can reload or copy the details.")}
      </p>
      <p className="row error-card-actions">
        {retryFirst && <button type="button" className="primary" onClick={onRetry}>{L("נסה שוב", "Try again")}</button>}
        <button type="button" {...(retryFirst ? {} : { className: "primary" })} onClick={reload}>{L("טען מחדש", "Reload")}</button>
        <button type="button" onClick={copy}>{copied ? L("הועתק", "Copied") : L("העתק פרטים", "Copy details")}</button>
        {onRetry && stale && <button type="button" onClick={onRetry}>{L("נסה שוב", "Try again")}</button>}
        {!compact && <a href="#/">{L("לדף הבית", "Home")}</a>}
      </p>
      <details className="error-card-details">
        <summary className="small muted">{L("פרטים", "Details")}</summary>
        <p className="muted error-card-text" dir="ltr">{error.message}</p>
      </details>
    </Card>
  );
}

/**
 * Keeps one broken page or panel from blanking the whole app: shows what went wrong and a way back, instead of an
 * empty (black) screen. Reports the error to the computer (kind "web" in the fault log).
 *
 * @param props.page - The page address or the panel's name; a new address clears an earlier error.
 * @param props.compact - Use the small card (for a panel, not a page).
 * @param props.silent - Show nothing in its place (for chrome such as the tab row: the page below still works).
 */
export class PageBoundary extends Component<{ children: ReactNode; page: string; compact?: boolean; silent?: boolean }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  /**
   * After an update the window may still run the old page, whose code files are gone ("Failed to fetch
   * dynamically imported module", found on the PC): clear the kept copies and load the new version once.
   * Every error is also sent to the computer, so it shows in its faults and logs.
   */
  componentDidCatch(error: Error): void {
    reportClientError(error, this.props.page);
    if (isChunkError(error.message)) void recoverFromStale();
  }

  componentDidUpdate(prev: { page: string }): void {
    if (prev.page !== this.props.page && this.state.error) this.setState({ error: undefined });
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    if (this.props.silent) return null;
    return <ErrorCard error={this.state.error} where={this.props.page} {...(this.props.compact ? { compact: true } : {})} onRetry={() => this.setState({ error: undefined })} />;
  }
}

/**
 * The placeholder while a page's code loads. If it takes longer than {@link SLOW_LOAD_MS} (a file that never
 * arrives leaves an empty page for ever), it says so and offers a reload.
 */
export function SlowLoading(): ReactNode {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => window.clearTimeout(id);
  }, []);
  if (!slow) return <div className="page-loading" aria-busy="true" />;
  return (
    <Card variant="bare" className="page error-card" role="status">
      <h1>{L("הדף הזה נטען לאט", "This page is slow to load")}</h1>
      <p className="muted">{L("אולי הקשר למחשב איטי או שהאפליקציה התעדכנה. אפשר לחכות עוד או לטעון מחדש.", "The link to the computer may be slow, or the app was updated. You can wait or reload.")}</p>
      <p className="row error-card-actions"><button type="button" className="primary" onClick={reload}>{L("טען מחדש", "Reload")}</button></p>
    </Card>
  );
}
