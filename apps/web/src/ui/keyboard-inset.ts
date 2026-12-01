/**
 * Keeps the chat's typing bar above the on-screen keyboard (research r-20261201-157, "iOS keyboard" task).
 *
 * iOS Safari does not shrink the layout viewport when the keyboard opens, so a bar fixed to the bottom hides behind
 * it. `window.visualViewport` knows the visible part; the gap between it and the layout viewport is published as the
 * CSS variable `--kb-inset` (px), which the composer adds to its bottom padding. On Android Chrome the layout viewport
 * already shrinks (`interactive-widget=resizes-content` in index.html), so the gap is 0 and nothing is counted twice.
 */

/**
 * The height the keyboard covers, in px (never negative).
 * @param innerHeight the layout viewport height (`window.innerHeight`)
 * @param vvHeight the visible viewport height (`visualViewport.height`)
 * @param vvOffsetTop how far the visible viewport is scrolled down inside the layout viewport (`visualViewport.offsetTop`)
 */
export function keyboardInset(innerHeight: number, vvHeight: number, vvOffsetTop: number): number {
  const gap = innerHeight - vvHeight - vvOffsetTop;
  return Number.isFinite(gap) ? Math.max(0, Math.round(gap)) : 0;
}

/**
 * Starts publishing `--kb-inset` on the root element. Does nothing where `visualViewport` is missing.
 * @param win the window to watch (the real one by default; a stub in tests)
 * @returns a function that stops watching and clears the variable
 */
export function startKeyboardInset(win: Window = window): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const root = win.document.documentElement;
  let frame = 0;
  const apply = (): void => {
    frame = 0;
    root.style.setProperty("--kb-inset", `${keyboardInset(win.innerHeight, vv.height, vv.offsetTop)}px`);
  };
  const schedule = (): void => {
    if (!frame) frame = win.requestAnimationFrame(apply);
  };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  // The keyboard animates in after focus: measure again on the next frame.
  win.document.addEventListener("focusin", schedule);
  apply();
  return () => {
    vv.removeEventListener("resize", schedule);
    vv.removeEventListener("scroll", schedule);
    win.document.removeEventListener("focusin", schedule);
    if (frame) win.cancelAnimationFrame(frame);
    root.style.removeProperty("--kb-inset");
  };
}
