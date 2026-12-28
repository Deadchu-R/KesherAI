/**
 * The box for editing a sent message, on the phone: it grows with the wrapped text (CSS caps it, then it scrolls
 * inside), opens with the cursor at the end, and stays above the on-screen keyboard. The computer is unchanged.
 * styles.css hides the bottom composer meanwhile, under the same media query.
 */

/** The screens this applies to (the same query as in styles.css). */
export const PHONE_EDIT = "(max-width: 760px), (pointer: coarse)";

/**
 * Fits the box to its wrapped text (its CSS `max-height` caps it), keeping where the user scrolled inside it.
 * @param box the textarea
 */
export function fitBox(box: HTMLTextAreaElement): void {
  const top = box.scrollTop;
  box.style.height = "auto";
  box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
  box.scrollTop = top;
}

/**
 * A ref for the edit textarea.
 * @param box the textarea once it is on the page
 * @param win the window to watch (the real one by default; a stub in tests)
 * @returns a function that stops watching
 */
export function phoneEditBox(box: HTMLTextAreaElement | null, win: Window = window): (() => void) | undefined {
  if (!box || !win.matchMedia?.(PHONE_EDIT).matches) return undefined;
  // The form with its two buttons: all of it has to stay visible, not only the box.
  const show = (): void => {
    fitBox(box);
    box.closest("form")?.scrollIntoView({ block: "nearest" });
  };
  let frame = win.requestAnimationFrame(() => {
    show();
    box.setSelectionRange(box.value.length, box.value.length);
    box.scrollTop = box.scrollHeight;
  });
  // The keyboard opens after focus: once ui/keyboard-inset.ts has measured it (its frame is asked for first).
  const later = (): void => {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(show);
  };
  box.addEventListener("input", show);
  win.visualViewport?.addEventListener("resize", later);
  return () => {
    win.cancelAnimationFrame(frame);
    box.removeEventListener("input", show);
    win.visualViewport?.removeEventListener("resize", later);
  };
}
