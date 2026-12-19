/**
 * The pure part of the full-screen control overlay (CD-2): the page drawn from an {@link OverlayState} (orange 3 px
 * frame, step pill, "Take over" button, cursor dot) and the rule for when the window must accept the mouse.
 * No Electron here, so node:test can run it; the window is in overlay.ts.
 */
import type { OverlayState } from "@kesher/shared";

/** The language of the texts. */
export type OverlayLang = "he" | "en";

/** The link the Take over button opens (caught in overlay.ts, never navigated). */
export const OVERLAY_TAKEOVER_URL = "kesher-overlay://takeover";

/** The words on the overlay, Hebrew and English. */
export const OVERLAY_TEXT: Record<OverlayLang, { takeOver: string; esc: string; taken: string; working: string }> = {
  he: { takeOver: "קח שליטה", esc: "Esc לעצירה", taken: "השליטה אצלך", working: "KesherAI עובד" },
  en: { takeOver: "Take over", esc: "Esc to stop", taken: "You are in control", working: "KesherAI is working" },
};

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The page for a state: a 3 px orange frame, a pill with the step caption and a Take over button. Page scripts are
 * forbidden by the CSP; the cursor dot is placed by the given OS-pixel point relative to the window.
 *
 * @param state - The overlay state.
 * @param lang - Hebrew or English.
 * @param cursor - Where to draw the model cursor, in window pixels, or null.
 */
export function overlayFrameHtml(state: OverlayState, lang: OverlayLang, cursor: { x: number; y: number } | null = null): string {
  const t = OVERLAY_TEXT[lang];
  const dir = lang === "he" ? "rtl" : "ltr";
  const caption = state.takenOver ? t.taken : state.caption ?? t.working;
  const button = state.takenOver ? "" : `<a class="b" href="${OVERLAY_TAKEOVER_URL}">${esc(t.takeOver)}</a>`;
  const dot = cursor ? `<i class="c" style="left:${Math.round(cursor.x)}px;top:${Math.round(cursor.y)}px"></i>` : "";
  return `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font:13px system-ui,sans-serif}
.f{position:fixed;inset:0;border:3px solid #f97316;box-sizing:border-box;pointer-events:none}
.p{position:fixed;top:10px;left:50%;transform:translateX(-50%);display:flex;gap:10px;align-items:center;background:#1c1917;color:#fff;border-radius:999px;padding:6px 14px;box-shadow:0 2px 8px #0006}
.b{background:#f97316;color:#1c1917;border-radius:999px;padding:3px 10px;text-decoration:none;font-weight:600}
.k{opacity:.7}
.c{position:fixed;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:#f97316;pointer-events:none}
</style></head><body><div class="f"></div>
<div class="p"><span>${esc(caption)}</span>${button}<span class="k">${esc(t.esc)}</span></div>${dot}</body></html>`;
}

/**
 * Whether the window must take mouse clicks now. Everything passes through, except over the pill (the Take over
 * button) - the frame and the rest of the screen never block the person or the model's own clicks.
 *
 * @param cursor - The mouse in screen pixels.
 * @param pill - The pill's rectangle in screen pixels.
 */
export function overlayAcceptsMouse(cursor: { x: number; y: number }, pill: { x: number; y: number; width: number; height: number }): boolean {
  return cursor.x >= pill.x && cursor.x <= pill.x + pill.width && cursor.y >= pill.y && cursor.y <= pill.y + pill.height;
}
