/** The one-second tick shared by the chat's elapsed-time clocks. */
export const SECOND_TICK_MS = 1000;

/**
 * Whether a one-second clock should run: only while something is still changing
 * on screen (`active`) and the page is visible (`hidden` is `document.hidden`).
 * When the work ends the caller clears the timer and keeps the final time.
 *
 * @param active - Whether an elapsed time is on screen and still changing.
 * @param hidden - Whether the page is hidden (`document.hidden`).
 * @returns True when the clock should tick.
 */
export function shouldSecondTick(active: boolean, hidden: boolean): boolean {
  return active && !hidden;
}
