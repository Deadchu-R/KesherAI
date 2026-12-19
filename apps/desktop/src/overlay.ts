/**
 * The full-screen control overlay window (CD-2): a transparent, frameless, always-on-top window over the monitor
 * where the model acts. It is click-through (`setIgnoreMouseEvents(true, { forward: true })`), takes clicks only
 * while the mouse is over the pill's Take over button, never takes focus, and is kept out of screen pictures.
 * What it draws comes from the pure state in packages/shared/src/overlay-state.ts via overlay-frame.ts.
 *
 * Esc is a global shortcut registered only while the overlay is visible (so it never steals Esc otherwise).
 */
import { BrowserWindow, globalShortcut, screen } from "electron";
import { OVERLAY_INITIAL, overlayReduce, type OverlayEvent, type OverlayState } from "@kesher/shared";
import { OVERLAY_TAKEOVER_URL, overlayAcceptsMouse, overlayFrameHtml, type OverlayLang } from "./overlay-frame.js";

let win: BrowserWindow | undefined;
let state: OverlayState = OVERLAY_INITIAL;
let hoverTimer: NodeJS.Timeout | undefined;
let accepting = false;
let hooks: OverlayHooks | undefined;

/** What the person's Esc / Take over do (the caller stops the control run). */
export interface OverlayHooks {
  /** Esc was pressed: stop the run. */
  onEsc: () => void;
  /** The Take over button was clicked. */
  onTakeOver: () => void;
  /** The display id the action is on (else the one under the mouse). */
  display?: () => string | undefined;
  /** The language of the texts. */
  lang: () => OverlayLang;
}

/** The pill sits at the top centre; this is its rectangle in window coordinates. */
const PILL = { width: 420, height: 40, top: 8 };

function close(): void {
  if (hoverTimer) clearInterval(hoverTimer);
  hoverTimer = undefined;
  accepting = false;
  try {
    globalShortcut.unregister("Escape");
  } catch {
    // Not registered.
  }
  if (win && !win.isDestroyed()) win.destroy();
  win = undefined;
}

function draw(): void {
  if (!win || win.isDestroyed() || !hooks) return;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(overlayFrameHtml(state, hooks.lang()))}`);
}

function open(h: OverlayHooks): void {
  const all = screen.getAllDisplays();
  const id = h.display?.();
  const d = all.find((x) => String(x.id) === id) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win = new BrowserWindow({
    ...d.bounds,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setContentProtection(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  win.webContents.on("will-navigate", (e, url) => {
    e.preventDefault();
    if (url === OVERLAY_TAKEOVER_URL) {
      state = overlayReduce(state, { type: "take-over" });
      h.onTakeOver();
      draw();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => win?.showInactive());
  globalShortcut.register("Escape", () => {
    h.onEsc();
    overlayHide();
  });
  // Click-through except over the pill.
  hoverTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const pill = { x: b.x + Math.round((b.width - PILL.width) / 2), y: b.y + PILL.top, width: PILL.width, height: PILL.height };
    const over = overlayAcceptsMouse(screen.getCursorScreenPoint(), pill);
    if (over === accepting) return;
    accepting = over;
    win.setIgnoreMouseEvents(!over, { forward: true });
  }, 100);
  hoverTimer.unref();
  draw();
}

/**
 * Feeds one control-step event to the overlay: opens the window on the first step, redraws on each change and
 * closes it when the run is done.
 *
 * @param event - The step event.
 * @param h - Esc / Take over actions and settings.
 */
export function overlayApply(event: OverlayEvent, h: OverlayHooks): void {
  hooks = h;
  state = overlayReduce(state, event);
  if (!state.visible) {
    close();
    return;
  }
  if (!win || win.isDestroyed()) open(h);
  else draw();
}

/** Closes the overlay and resets its state (Esc, or the run ended). */
export function overlayHide(): void {
  state = OVERLAY_INITIAL;
  close();
}
