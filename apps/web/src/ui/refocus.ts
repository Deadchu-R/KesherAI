/** The bits of a page {@link installRefocus} uses (a fake one in tests). */
export interface RefocusPage {
  confirm(message?: string): boolean;
  alert(message?: unknown): void;
  prompt(message?: string, value?: string): string | null;
  addEventListener(type: "pointerdown", fn: (e: { target: unknown }) => void, capture: boolean): void;
  document: { hasFocus(): boolean };
}

/** @returns Whether `el` is a field that takes typing (input, textarea, select or contenteditable). */
export function isTypingField(el: unknown): boolean {
  const node = el as { tagName?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;
  if (!node || typeof node.tagName !== "string") return false;
  if (node.isContentEditable) return true;
  if (/^(INPUT|TEXTAREA|SELECT)$/i.test(node.tagName)) return true;
  return !!node.closest?.("input, textarea, [contenteditable='true'], [contenteditable='']");
}

/**
 * Gives the keyboard back to the page: after every `confirm()`, `alert()` and `prompt()`, and whenever a typing field is
 * clicked while the page has no keyboard focus. Electron on Windows leaves the page without keyboard focus once a system
 * dialog closes (or after the window was shown by a global key), so the lead chat box, Settings and every other field took
 * no typing until the window was switched away and back (Roee, 18.12: "can't type anywhere").
 * @param page The window to patch.
 * @param refocus The desktop bridge's refocus (blur, then focus the window); `soft` for the click self-heal (the page
 *   only, when the window already has the system focus).
 */
export function installRefocus(page: RefocusPage, refocus: (soft?: boolean) => void): void {
  const wrap = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    try {
      return fn(...args);
    } finally {
      refocus();
    }
  };
  page.confirm = wrap(page.confirm.bind(page));
  page.alert = wrap(page.alert.bind(page));
  page.prompt = wrap(page.prompt.bind(page));
  // The self-heal: a click into a field while the page has lost the keyboard brings it back, whatever took it.
  page.addEventListener("pointerdown", (e) => {
    if (!page.document.hasFocus() && isTypingField(e.target)) refocus(true);
  }, true);
}

/** In the desktop app, {@link installRefocus} on this window; a browser or the phone app is left as it is. */
export function refocusAfterDialogs(): void {
  const bridge = (window as unknown as { kesherDesktop?: { refocus?(soft?: boolean): void } }).kesherDesktop;
  const refocus = bridge?.refocus?.bind(bridge);
  if (!refocus) return;
  installRefocus(window as unknown as RefocusPage, refocus);
}
