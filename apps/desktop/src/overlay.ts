/**
 * The computer-control overlay window (CD-2): a transparent, frameless, always-on-top window over the monitor where
 * the model acts. It draws an orange 3 px frame, a step pill with a "Take over" button and the model cursor, and lets
 * every click pass through (`setIgnoreMouseEvents(true, { forward: true })`); clicks are accepted only while the
 * mouse is over the pill. It never takes focus. Esc (a global shortcut, held only while the overlay shows) takes over.
 * What it draws is the pure state of packages/shared/src/overlay-state.ts (page in overlay-page.ts). The page has no
 * scripts (CSP), its button is a link caught here.
 */
import { BrowserWindow, globalShortcut, screen } from "electron";
import { cursorNear, type OverlayState } from "@kesher/shared";
import { OVERLAY_SCHEME, overlayHtml, pillRect } from "./overlay-page.js";

const POLL_MS = 100;

let win: BrowserWindow | undefined;
let timer: NodeJS.Timeout | undefined;
let shown = "";

/** Closes the window, the mouse watch and the Esc shortcut. */
function close(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
  try {
    globalShortcut.unregister("Escape");
  } catch {
    // Not registered.
  }
  if (win && !win.isDestroyed()) win.destroy();
  win = undefined;
  shown = "";
}

/**
 * Shows, updates or hides the control overlay.
 *
 * @param state - The overlay state; not visible: the window is closed.
 * @param actions - What the person's choices do: take over (button or Esc) and give back.
 * @param lang - Language of the texts.
 */
export function controlOverlay(state: OverlayState, actions: { takeOver: () => void; release: () => void }, lang: "he" | "en"): void {
  if (!state.visible) return close();
  const b = screen.getDisplayNearestPoint(state.target ?? screen.getCursorScreenPoint()).bounds;
  const html = overlayHtml(state, lang, b);
  if (win && !win.isDestroyed()) {
    if (html !== shown) {
      shown = html;
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    }
    return;
  }
  shown = html;
  win = new BrowserWindow({
    ...b,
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
  let ignoring = true;
  timer = setInterval(() => {
    if (!win || win.isDestroyed()) return;
    const wb = win.getBounds();
    const over = cursorNear(screen.getCursorScreenPoint(), pillRect(wb, wb.width), 0);
    if (over !== ignoring) return;
    ignoring = !over;
    try {
      win.setIgnoreMouseEvents(ignoring, { forward: true });
    } catch {
      // Destroyed between the check and the call.
    }
  }, POLL_MS);
  timer.unref();
  try {
    globalShortcut.register("Escape", actions.takeOver);
  } catch {
    // Another app owns Esc; the button still works.
  }
  win.webContents.on("will-navigate", (e, url) => {
    e.preventDefault();
    if (url === `${OVERLAY_SCHEME}://takeover`) actions.takeOver();
    else if (url === `${OVERLAY_SCHEME}://release`) actions.release();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => win?.showInactive());
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}
