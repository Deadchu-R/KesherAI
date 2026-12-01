import { Component, type ReactNode } from "react";
import { getLocale, he$ } from "./i18n";
import { clearShell, isChunkError, recoverFromStale, reportClientError } from "./stale-shell";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Keeps one broken page from blanking the whole app: shows what went wrong
 * and a way back, instead of an empty screen.
 */
export class PageBoundary extends Component<{ children: ReactNode; page: string }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  /**
   * After an update the window may still run the old page, whose code files are gone ("Failed to fetch
   * dynamically imported module", found on the PC): clear the kept copies and load the new version once.
   * Any other error is sent to the computer, so it shows in its faults and logs.
   */
  componentDidCatch(error: Error): void {
    if (isChunkError(error.message)) void recoverFromStale();
    else reportClientError(error, this.props.page);
  }

  componentDidUpdate(prev: { page: string }): void {
    if (prev.page !== this.props.page && this.state.error) this.setState({ error: undefined });
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <h1>{L("משהו השתבש", "Something went wrong")}</h1>
        <p className="muted" dir="ltr">{this.state.error.message}</p>
        <p className="row">
          <button type="button" className="primary" onClick={() => void clearShell().then(() => location.reload())}>{L("טען מחדש", "Reload")}</button>
          <button type="button" onClick={() => this.setState({ error: undefined })}>{L("נסה שוב", "Try again")}</button>
          <a href="#/">{L("לדף הבית", "Home")}</a>
        </p>
      </div>
    );
  }
}
