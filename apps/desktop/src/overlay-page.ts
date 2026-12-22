/**
 * Pure pieces of the control overlay window (overlay.ts): the page for an overlay state and the pill's rectangle.
 * Kept apart from Electron so node:test can run them.
 */
import type { OverlayState } from "@kesher/shared";

/** The pill's size and distance from the top of the screen (CSS pixels). */
export const PILL = { width: 380, height: 44, top: 14 };
/** The link scheme of the pill's button (caught by the window, never opened). */
export const OVERLAY_SCHEME = "kesher-overlay";

/** Escapes text for HTML. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The page for a state; `origin` is the window's top-left in OS pixels (the cursor is drawn relative to it).
 *
 * @param state - The overlay state.
 * @param lang - "he" or "en" (the texts the person sees).
 * @param origin - The window's top-left corner in OS pixels.
 * @returns A full HTML document with no scripts.
 */
export function overlayHtml(state: OverlayState, lang: "he" | "en", origin: { x: number; y: number } = { x: 0, y: 0 }): string {
  const he = lang === "he";
  const caption = state.takenOver ? (he ? "השליטה אצלך (Esc לשחרור)" : "You are in control (Esc to release)") : (state.caption ?? (he ? "הסוכן עובד…" : "The agent is working…"));
  const button = state.takenOver ? (he ? "החזר שליטה" : "Give back") : (he ? "קח שליטה (Esc)" : "Take over (Esc)");
  const action = state.takenOver ? "release" : "takeover";
  const cursor = state.target && !state.takenOver
    ? `<div class="cur" style="left:${Math.round(state.target.x - origin.x)}px;top:${Math.round(state.target.y - origin.y)}px"></div>`
    : "";
  return `<!doctype html><html lang="${lang}" dir="${he ? "rtl" : "ltr"}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font:14px "Segoe UI",sans-serif}
.frame{position:fixed;inset:0;border:3px solid #ff8a1f;box-sizing:border-box;pointer-events:none}
.pill{position:fixed;top:${PILL.top}px;left:50%;transform:translateX(-50%);width:${PILL.width}px;height:${PILL.height}px;box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:0 12px;border-radius:22px;background:#1b1b1f;color:#fff;border:1px solid #ff8a1f}
.cap{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
a{color:#1b1b1f;background:#ff8a1f;border-radius:14px;padding:5px 12px;text-decoration:none;font-weight:600}
.cur{position:fixed;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:#ff8a1f;box-shadow:0 0 0 3px rgba(255,138,31,.35)}
</style></head><body><div class="frame"></div>${cursor}<div class="pill"><span class="cap">${escapeHtml(caption)}</span><a href="${OVERLAY_SCHEME}://${action}">${escapeHtml(button)}</a></div></body></html>`;
}

/** The pill's rectangle in OS pixels for a window whose top-left is `origin` and whose width is `width`. */
export function pillRect(origin: { x: number; y: number }, width: number): { x: number; y: number; width: number; height: number } {
  return { x: origin.x + Math.round((width - PILL.width) / 2), y: origin.y + PILL.top, width: PILL.width, height: PILL.height };
}
