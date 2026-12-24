/** Tray background checks: how long to wait before the next pass (4 s while busy, backing off to 15 s when idle). */
export const TRAY_POLL_FAST_MS = 4000;
export const TRAY_POLL_SLOW_MS = 15_000;
/** Idle passes in a row before the first slower wait. */
export const TRAY_POLL_IDLE_GRACE = 3;

/**
 * The idle count after a pass and the wait before the next one.
 * Any activity (running chat, download, remote desktop, agent overlay) or a wake (menu or window opened or focused)
 * resets to the fast wait; after {@link TRAY_POLL_IDLE_GRACE} idle passes the wait grows by half each pass, up to 15 s.
 */
export function nextTrayPoll(idlePasses: number, busy: boolean): { idlePasses: number; delayMs: number } {
  if (busy) return { idlePasses: 0, delayMs: TRAY_POLL_FAST_MS };
  const idle = idlePasses + 1;
  if (idle <= TRAY_POLL_IDLE_GRACE) return { idlePasses: idle, delayMs: TRAY_POLL_FAST_MS };
  const delayMs = Math.min(TRAY_POLL_SLOW_MS, Math.round(TRAY_POLL_FAST_MS * 1.5 ** (idle - TRAY_POLL_IDLE_GRACE)));
  return { idlePasses: idle, delayMs };
}
