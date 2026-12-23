/**
 * The control overlay window (CD-2): one transparent, frameless, always-on-top window over the display where a
 * computer-control task runs. It never takes focus and is click-through (`setIgnoreMouseEvents(true, {forward:true})`);
 * clicks are switched on only while the mouse is over the pill's Take over button. State comes from the shared
 * `overlayReduce`; Esc is handled by esc-abort.ts (the caller sends `take-over`/`done`).
 * Not wired to a control task yet: call `overlayEvent` from the step hooks.
 */
import { BrowserWindow, screen } from "electron";
import { OVERLAY_INITIAL, cursorNear, overlayReduce, type OverlayEvent, type OverlayState } from "@kesher/shared";
import { OVERLAY_SCHEME, overlayPage } from "./overlay-page.js";

let win: BrowserWindow | undefined;
let state: OverlayState = OVERLAY_INITIAL;
let hebrew = true;
let hoverTimer: ReturnType<typeof setInterval> | undefined;
let onTakeOver: (taken: boolean) => void = () => undefined;

function draw(): void {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const cur = state.target ? { x: state.target.x - b.x, y: state.target.y - b.y } : null;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(overlayPage(state, hebrew, cur))}`);
}

function create(): BrowserWindow {
  const d = screen.getPrimaryDisplay();
  const w = new BrowserWindow({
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
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  w.setAlwaysOnTop(true, "screen-saver");
  w.setContentProtection(true);
  w.setIgnoreMouseEvents(true, { forward: true });
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e, url) => {
    e.preventDefault();
    if (!url.startsWith(`${OVERLAY_SCHEME}://`)) return;
    const what = url.slice(OVERLAY_SCHEME.length + 3);
    if (what === "take-over" || what === "release") {
      state = overlayReduce(state, { type: what });
      onTakeOver(state.takenOver);
      draw();
    }
  });
  // Over the button the window must receive clicks; elsewhere they pass through to the app below.
  hoverTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const pill = { x: b.x + b.width / 2 - 260, y: b.y + 6, width: 520, height: 44 };
    overlayHover(cursorNear(screen.getCursorScreenPoint(), pill, 0));
  }, 100);
  w.once("ready-to-show", () => w.showInactive());
  w.on("closed", () => {
    win = undefined;
    if (hoverTimer) clearInterval(hoverTimer);
    hoverTimer = undefined;
  });
  return w;
}

/**
 * Feeds one step event to the overlay and redraws; shows the window on the first visible state and closes it on done.
 *
 * @param event - The step event.
 * @param opts - `he` page language; `onTakeOver` called when the person takes over or gives back with the button.
 */
export function overlayEvent(event: OverlayEvent, opts: { he?: boolean; onTakeOver?: (taken: boolean) => void } = {}): void {
  if (opts.he !== undefined) hebrew = opts.he;
  if (opts.onTakeOver) onTakeOver = opts.onTakeOver;
  state = overlayReduce(state, event);
  if (!state.visible) {
    if (win && !win.isDestroyed()) win.close();
    win = undefined;
    return;
  }
  if (!win || win.isDestroyed()) win = create();
  draw();
}

/** Makes the page clickable while the mouse is over the Take over button (`over` = true), click-through otherwise. */
export function overlayHover(over: boolean): void {
  if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!over, { forward: true });
}
