import { desktop } from "../library";

/** Fields that take typing: the chat composers, Settings' inputs, any text area or editable block. */
const TYPING = 'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"]):not([type="color"]):not([type="file"]), select, [contenteditable=""], [contenteditable="true"]';

/**
 * Whether a press on this element should give the keyboard back to the page: it is a field that takes typing, and the
 * page has no keyboard focus right now (Electron on Windows: the window shows, the click lands, but keys go nowhere).
 *
 * @param target - What was pressed or focused.
 * @param pageHasFocus - `document.hasFocus()`.
 */
export function needsRefocus(target: { closest?: (sel: string) => unknown } | null | undefined, pageHasFocus: boolean): boolean {
  if (pageHasFocus || !target || typeof target.closest !== "function") return false;
  return !!target.closest(TYPING);
}

/**
 * In the desktop app, gives the keyboard back to the page whenever it was lost. Electron on Windows leaves the page
 * without keyboard focus once a system dialog closes (found by Roee's brother: delete a chat, then New chat), and also
 * after another of KesherAI's windows (the always-on-top agent overlay, the control bar, the dictation bar) or another
 * app took it (Roee, 18.12: no typing in Settings nor in the lead chat). So: after every `confirm()` and `alert()`,
 * and on every press or focus of a field while the page has no keyboard focus. A browser or the phone app is left as
 * it is.
 */
export function refocusAfterDialogs(): void {
  const refocus = desktop()?.refocus;
  if (!refocus) return;
  const wrap = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    try {
      return fn(...args);
    } finally {
      refocus();
    }
  };
  window.confirm = wrap(window.confirm.bind(window));
  window.alert = wrap(window.alert.bind(window));
  // At most once in a short while: the main process blurs and focuses the window, which fires focus events again.
  let last = 0;
  const check = (e: Event) => {
    if (!needsRefocus(e.target as Element | null, document.hasFocus()) || Date.now() - last < 400) return;
    last = Date.now();
    refocus();
  };
  document.addEventListener("pointerdown", check, true);
  document.addEventListener("focusin", check, true);
}
