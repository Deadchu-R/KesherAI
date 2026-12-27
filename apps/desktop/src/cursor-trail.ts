/**
 * The model cursor's path on the screen (CD-2/CD-3): a click-through window that never takes focus, is left out of
 * screen pictures and goes by itself. Windows only: elsewhere the pictures the model takes might include it. The view
 * is packages/shared/src/cursor-trail.ts.
 */
import { BrowserWindow, screen } from "electron";
import { cursorTrailView, TRAIL_SHOW_MS, type CursorTrailFrame } from "@kesher/shared";

let win: BrowserWindow | undefined;
let timer: NodeJS.Timeout | undefined;
let seen = 0;
let reading = false;

/**
 * Reads the newer paths and draws them (called while computer control acts).
 *
 * @param base - The server's address.
 */
export async function showCursorTrail(base: string): Promise<void> {
  if (process.platform !== "win32" || reading) return;
  reading = true;
  try {
    const res = await fetch(`${base}/api/computer/trail?after=${seen}`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return;
    const frame = (await res.json()) as CursorTrailFrame;
    seen = frame.seq;
    draw(frame);
  } catch {
    // Only a picture: the next read tries again.
  } finally {
    reading = false;
  }
}

/** Shows the window over the new paths and starts its time again. */
function draw(frame: CursorTrailFrame): void {
  const view = cursorTrailView(frame.paths, (p) => screen.screenToDipPoint({ x: Math.round(p.x), y: Math.round(p.y) }));
  if (!view) return;
  if (!win || win.isDestroyed()) win = create();
  const w = win;
  w.setBounds(view.bounds);
  void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(view.html)}`).then(() => {
    if (!w.isDestroyed()) w.showInactive();
  }, () => undefined);
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (win && !win.isDestroyed()) win.destroy();
    win = undefined;
  }, TRAIL_SHOW_MS);
}

/** The empty window: transparent, on top, every click goes through it. */
function create(): BrowserWindow {
  const w = new BrowserWindow({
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
    enableLargerThanScreen: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false },
  });
  w.setAlwaysOnTop(true, "screen-saver");
  w.setContentProtection(true);
  w.setIgnoreMouseEvents(true);
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return w;
}
