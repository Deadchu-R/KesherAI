/**
 * The page of the full-screen control overlay (CD-2): an orange 3 px frame, a step pill with the caption, the model
 * cursor and a "Take over (Esc)" button. Pure: state in, HTML string out, so it is tested without Electron.
 * The window (overlay.ts) is click-through; only the pill's button is hit-tested and made clickable.
 */
import type { OverlayState } from "@kesher/shared";

/** Link scheme the button uses; the window catches it in will-navigate and never opens it. */
export const OVERLAY_SCHEME = "kesher-overlay";

/** Frame colour and width (px). */
export const OVERLAY_FRAME_COLOR = "#f97316";
export const OVERLAY_FRAME_PX = 3;

/** The words the overlay shows, Hebrew and English. */
export function overlayWords(he: boolean): { takeOver: string; release: string; esc: string; working: string; yours: string } {
  return he
    ? { takeOver: "קח שליטה", release: "החזר ל-KesherAI", esc: "Esc לעצירה", working: "KesherAI עובד על המחשב", yours: "השליטה אצלך" }
    : { takeOver: "Take over", release: "Give back", esc: "Esc to stop", working: "KesherAI is working on this PC", yours: "You are in control" };
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Builds the overlay page. Nothing is drawn while the state is not visible. The cursor sits at `cursor` (OS pixels
 * relative to the window's display) when given.
 *
 * @param state - The overlay state from `overlayReduce`.
 * @param he - True for Hebrew (right-to-left).
 * @param cursor - Where to draw the model cursor, or null.
 * @returns A complete HTML document with a CSP that forbids scripts.
 */
export function overlayPage(state: OverlayState, he: boolean, cursor: { x: number; y: number } | null = null): string {
  const w = overlayWords(he);
  const csp = "default-src 'none'; style-src 'unsafe-inline'";
  const head = `<!doctype html><html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>` +
    `html,body{margin:0;height:100%;background:transparent;overflow:hidden;font:14px system-ui,sans-serif}` +
    `#frame{position:fixed;inset:0;box-sizing:border-box;border:${OVERLAY_FRAME_PX}px solid ${OVERLAY_FRAME_COLOR};pointer-events:none}` +
    `#pill{position:fixed;top:10px;left:50%;transform:translateX(-50%);display:flex;gap:10px;align-items:center;background:#1f1f1f;color:#fff;border-radius:999px;padding:6px 14px;max-width:70vw}` +
    `#pill span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#pill small{opacity:.7}` +
    `#pill a{background:${OVERLAY_FRAME_COLOR};color:#fff;text-decoration:none;border-radius:999px;padding:4px 12px;white-space:nowrap}` +
    `#cur{position:fixed;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:${OVERLAY_FRAME_COLOR};border:2px solid #fff;pointer-events:none}` +
    `</style></head><body>`;
  if (!state.visible) return `${head}</body></html>`;
  const title = state.takenOver ? w.yours : state.caption ?? w.working;
  const action = state.takenOver ? w.release : w.takeOver;
  const link = state.takenOver ? "release" : "take-over";
  const dot = cursor && !state.takenOver ? `<div id="cur" style="left:${Math.round(cursor.x)}px;top:${Math.round(cursor.y)}px"></div>` : "";
  return `${head}<div id="frame"></div><div id="pill"><span>${esc(title)}</span><small>${esc(w.esc)}</small>` +
    `<a id="btn" href="${OVERLAY_SCHEME}://${link}">${esc(action)}</a></div>${dot}</body></html>`;
}
