/**
 * Shows the main window only once its page has painted (research r-20261126-07 item 4): Electron's `ready-to-show`
 * comes after the first paint, so the person never sees an empty or white frame. A page that is slow to paint (the
 * server still starting, a heavy first screen) must not keep the window hidden, so it is shown anyway after a short
 * wait. No Electron import here, so it is tested on its own.
 */

/** The part of a `BrowserWindow` this needs. */
export interface ShowableWindow {
  once(event: "ready-to-show", listener: () => void): unknown;
  isDestroyed(): boolean;
  show(): void;
  /** Shows the window maximized (Electron's `maximize()` also shows a hidden window). */
  maximize(): void;
}

/** The longest the window stays hidden waiting for its first paint. */
export const FIRST_SHOW_FALLBACK_MS = 3000;

/**
 * Shows a window created with `show: false` at its first paint, or after `fallbackMs` if the paint is late, whichever
 * comes first; only once, and never a window that was already closed.
 *
 * @param win - The window (created hidden).
 * @param o.maximize - Show it maximized (the size the person left it at).
 * @param o.fallbackMs - The longest wait (default {@link FIRST_SHOW_FALLBACK_MS}).
 * @param o.timer - Starts the fallback timer (tests give a fake); returns a function that cancels it.
 * @returns Resolves with how it was shown: `paint` (ready-to-show), `timeout` (the fallback) or `closed`.
 */
export function showWhenReady(
  win: ShowableWindow,
  o: { maximize?: boolean; fallbackMs?: number; timer?: (run: () => void, ms: number) => () => void } = {},
): Promise<"paint" | "timeout" | "closed"> {
  const startTimer =
    o.timer ??
    ((run: () => void, ms: number) => {
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    });
  return new Promise((done) => {
    let shown = false;
    let cancel: () => void = () => undefined;
    const show = (why: "paint" | "timeout") => {
      if (shown) return;
      shown = true;
      cancel();
      if (win.isDestroyed()) return done("closed");
      if (o.maximize) win.maximize();
      else win.show();
      done(why);
    };
    cancel = startTimer(() => show("timeout"), o.fallbackMs ?? FIRST_SHOW_FALLBACK_MS);
    win.once("ready-to-show", () => show("paint"));
  });
}
