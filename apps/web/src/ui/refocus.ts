import { desktop } from "../library";

/** The parts of `window` this file uses (a fake one in tests). */
export interface RefocusWindow {
  confirm(message?: string): boolean;
  alert(message?: unknown): void;
  prompt(message?: string, value?: string): string | null;
  focus(): void;
  setTimeout(fn: () => void, ms: number): unknown;
  addEventListener(type: "pointerdown", fn: (e: { target: unknown }) => void, capture: boolean): void;
  document: { activeElement: unknown; hasFocus(): boolean };
}

/** Whether an element takes typing: an input, a textarea or something contenteditable, not disabled or read-only. */
export function isTypingField(el: unknown): el is HTMLElement {
  const e = el as { tagName?: string; isContentEditable?: boolean; disabled?: boolean; readOnly?: boolean; focus?: unknown } | null;
  if (!e || typeof e.focus !== "function") return false;
  const tag = (e.tagName ?? "").toUpperCase();
  if (e.isContentEditable) return true;
  return (tag === "INPUT" || tag === "TEXTAREA") && !e.disabled && !e.readOnly;
}

/**
 * In the desktop app, after every `confirm()`, `alert()` and `prompt()`, gives the keyboard back to the page and to the
 * field that had it. Electron on Windows leaves the page without keyboard focus once a system dialog closes, so the chat
 * box (and every other field, Settings too) took no typing until the window was switched away and back (found by Roee's
 * brother: delete a chat, then New chat; again 18.12: no field took typing). Asking the window for focus was not
 * always enough: the page got it back but no element did. So the field is focused again here, once at once and once
 * after the desktop app's second try (120 ms). And as a last net: a click into a field while the page has no keyboard
 * asks for it again. One place for the app's dozens of confirms; a browser or the phone app is left as it is.
 *
 * @param w - The window (tests pass a fake one).
 * @param refocus - The desktop app's refocus (tests pass a fake one, or null for no desktop app).
 */
export function refocusAfterDialogs(w: RefocusWindow = window as unknown as RefocusWindow, refocus: (() => void) | null = desktop()?.refocus ?? null): void {
  if (!refocus) return;
  const giveBack = (el: unknown) => {
    refocus();
    w.focus();
    if (!isTypingField(el)) return;
    el.focus();
    w.setTimeout(() => { if (isTypingField(el) && w.document.activeElement !== el) el.focus(); }, 160);
  };
  const wrap = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    const had = w.document.activeElement;
    try {
      return fn(...args);
    } finally {
      giveBack(had);
    }
  };
  w.confirm = wrap(w.confirm.bind(w));
  w.alert = wrap(w.alert.bind(w));
  w.prompt = wrap(w.prompt.bind(w));
  w.addEventListener("pointerdown", (e) => {
    if (isTypingField(e.target) && !w.document.hasFocus()) giveBack(e.target);
  }, true);
}
