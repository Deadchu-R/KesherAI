/**
 * The teaching canvas window (screen co-pilot): KesherAI's arrows, highlights and notes over the whole monitor under
 * the cursor, toggled by a global key (Settings → Keyboard, "teachCanvas"). The window is transparent, never takes
 * focus, lets every click through to the apps under it, and is kept out of screen pictures (setContentProtection),
 * so the co-pilot's own screenshots and recordings never see its drawings. The page is a fixed data: URL with no
 * scripts (packages/shared/src/teach-canvas.ts); while it is open the marks are read again every second.
 */
import { BrowserWindow, screen } from "electron";
import { cleanTeachMarks, teachCanvasHtml } from "@kesher/shared";

let win: BrowserWindow | undefined;
let timer: NodeJS.Timeout | undefined;
let shownVersion = -1;

const POLL_MS = 1000;

/** Whether the canvas is open now. */
export function teachCanvasOpen(): boolean {
  return !!win && !win.isDestroyed();
}

/** Closes the canvas (the key again, or the tray's kill switch). */
export function hideTeachCanvas(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
  if (win && !win.isDestroyed()) win.destroy();
  win = undefined;
  shownVersion = -1;
}

/** Reads the marks and draws them when they changed. */
async function refresh(base: string): Promise<void> {
  const data = await fetch(`${base}/api/teach-canvas`, { signal: AbortSignal.timeout(3000) })
    .then((r) => (r.ok ? (r.json() as Promise<{ marks?: unknown; version?: number }>) : undefined))
    .catch(() => undefined);
  if (!data || !win || win.isDestroyed()) return;
  const version = typeof data.version === "number" ? data.version : 0;
  if (version === shownVersion) return;
  shownVersion = version;
  const { width, height } = win.getBounds();
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(teachCanvasHtml(cleanTeachMarks(data.marks), { width, height }))}`).catch(() => undefined);
}

/**
 * Opens the canvas on the monitor under the cursor, or closes it when it is open.
 *
 * @param base - The core server's address, without the trailing slash.
 */
export function toggleTeachCanvas(base: string): void {
  if (teachCanvasOpen()) return hideTeachCanvas();
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win = new BrowserWindow({
    ...d.workArea,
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
  win.setVisibleOnAllWorkspaces(true);
  win.setContentProtection(true);
  win.setIgnoreMouseEvents(true);
  const contents = win.webContents;
  contents.on("will-navigate", (e) => e.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => win?.showInactive());
  win.on("closed", () => hideTeachCanvas());
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(teachCanvasHtml([], d.workArea))}`);
  void refresh(base);
  timer = setInterval(() => void refresh(base), POLL_MS);
  timer.unref();
}
