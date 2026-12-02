/**
 * The "agents are acting on this PC" window (0a autonomy): a small always-on-top pill in the corner of the monitor
 * where the action is, shown only while self-work, a task-inbox run or a computer-control task runs. Rows: a short
 * Hebrew title, the executor and the elapsed time, a Stop button per row and "Pause all". What it shows is the pure
 * view model of packages/shared/src/agent-overlay.ts (the phone's slim bar draws the same one).
 *
 * The window is transparent, never takes focus, is sized to its content (so the rest of the screen stays fully
 * clickable) and is kept out of screen pictures. The page is a fixed data: URL; its CSP forbids page scripts, its
 * buttons are links caught here and never opened, and the elapsed times are updated from here.
 */
import { BrowserWindow, screen } from "electron";
import { agentOverlayHtml, AGENT_OVERLAY_SCHEME, overlayKey, type AgentOverlayView } from "@kesher/shared";

let win: BrowserWindow | undefined;
let shownKey = "";
let shownDisplay: string | undefined;

const WIDTH = 360;
const SCHEME = AGENT_OVERLAY_SCHEME;

/** Height of the window for a view. */
function heightOf(v: AgentOverlayView): number {
  return 38 + v.rows.length * 34 + (v.more ? 20 : 0) + 14;
}

/** The monitor to draw on: the one the action is on, else the one under the cursor (where computer actions land). */
function targetDisplay(id: string | undefined): Electron.Display {
  const all = screen.getAllDisplays();
  return all.find((d) => String(d.id) === id) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

/**
 * Shows, updates or hides the overlay (called with each poll of the tray, every few seconds).
 *
 * @param view - The view model; not visible: the window is closed.
 * @param actions - What the buttons do: stop one run, pause all.
 */
export function agentOverlay(view: AgentOverlayView, actions: { stop: (kind: string, id: string) => void; pause: () => void }): void {
  if (!view.visible) {
    if (win && !win.isDestroyed()) win.destroy();
    win = undefined;
    shownKey = "";
    return;
  }
  const d = targetDisplay(view.display);
  const h = heightOf(view);
  const bounds = { x: d.workArea.x + d.workArea.width - WIDTH - 12, y: d.workArea.y + d.workArea.height - h - 12, width: WIDTH, height: h };
  const key = overlayKey(view);
  if (win && !win.isDestroyed()) {
    if (key !== shownKey) {
      shownKey = key;
      win.setBounds(bounds);
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(agentOverlayHtml(view))}`);
    } else {
      if (String(d.id) !== shownDisplay) win.setBounds(bounds);
      void win.webContents.executeJavaScript(`${JSON.stringify(view.rows.map((r) => r.elapsed))}.forEach((t,i)=>{const e=document.getElementById("e"+i);if(e)e.textContent=t})`).catch(() => undefined);
    }
    shownDisplay = String(d.id);
    return;
  }
  shownKey = key;
  shownDisplay = String(d.id);
  win = new BrowserWindow({
    ...bounds,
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
  win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true);
      win.setContentProtection(true);
      // Click-through: mouse events pass to whatever is underneath; `forward: true` keeps hover detection so the
      // window can re-enable interaction over a bubble later (CD-2). The window never steals focus (`focusable: false`).
      win.setIgnoreMouseEvents(true, { forward: true });
  const contents = win.webContents;
  contents.on("will-navigate", (e, url) => {
    e.preventDefault();
    if (!url.startsWith(SCHEME)) return;
    const parts = url.slice(SCHEME.length + 2).split("/");
    if (parts[0] === "pause") actions.pause();
    else if (parts[0] === "stop" && parts[1] && parts[2]) actions.stop(parts[1], decodeURIComponent(parts[2]));
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => win?.showInactive());
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(agentOverlayHtml(view))}`);
}
