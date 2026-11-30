/**
 * The bar on the computer while the phone controls it: always on top, on the monitor the phone is on, with
 * "Disconnect". Whoever sits at the computer sees it even when KesherAI's window is closed or behind other windows.
 *
 * Kept out of the screen pictures (content protection), so it never hides what the phone sees. The page is a fixed
 * data: URL with no scripts and no Node; its one link is caught here and never opened.
 */
import { BrowserWindow, screen } from "electron";

let bar: BrowserWindow | undefined;
let onMonitor: string | undefined;

const WIDTH = 440;
const HEIGHT = 40;
const END_LINK = "kesher-bar://end";

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;height:100%;background:transparent;font:13px system-ui,sans-serif;user-select:none}
.b{display:flex;align-items:center;gap:10px;height:100%;box-sizing:border-box;padding:0 6px 0 14px;border-radius:20px;background:#b3261e;color:#fff;-webkit-app-region:drag}
.t{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
a{-webkit-app-region:no-drag;color:#b3261e;background:#fff;border-radius:14px;padding:5px 12px;text-decoration:none;font-weight:600}</style></head>
<body><div class="b"><span class="t">📱 <bdi>נשלט מהטלפון</bdi> · Controlled from the phone</span><a href="${END_LINK}"><bdi>נתק</bdi> · Disconnect</a></div></body></html>`;

/** Top centre of a monitor's work area. */
function place(displayId: string | undefined): { x: number; y: number } {
  const d = screen.getAllDisplays().find((x) => String(x.id) === displayId) ?? screen.getPrimaryDisplay();
  return { x: Math.round(d.workArea.x + (d.workArea.width - WIDTH) / 2), y: d.workArea.y + 8 };
}

/**
 * Shows, moves or hides the bar (called with each status check of the tray).
 *
 * @param on - Whether a phone is in control now.
 * @param displayId - The monitor the phone is on ("all" or absent: the main monitor).
 * @param end - Ends the session (the bar's "Disconnect").
 */
export function controlBar(on: boolean, displayId: string | undefined, end: () => void): void {
  if (!on) {
    if (bar && !bar.isDestroyed()) bar.destroy();
    bar = undefined;
    onMonitor = undefined;
    return;
  }
  if (bar && !bar.isDestroyed()) {
    if (displayId !== onMonitor) {
      onMonitor = displayId;
      const p = place(displayId);
      bar.setBounds({ ...p, width: WIDTH, height: HEIGHT });
    }
    return;
  }
  onMonitor = displayId;
  bar = new BrowserWindow({
    ...place(displayId),
    width: WIDTH,
    height: HEIGHT,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false },
  });
  bar.setAlwaysOnTop(true, "screen-saver");
  bar.setVisibleOnAllWorkspaces(true);
  bar.setContentProtection(true);
  const contents = bar.webContents;
  contents.on("will-navigate", (e, url) => {
    e.preventDefault();
    if (url === END_LINK) end();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  bar.once("ready-to-show", () => bar?.showInactive());
  void bar.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
}
