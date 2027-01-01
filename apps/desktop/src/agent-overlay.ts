/**
 * The "agents are acting on this PC" window (0a autonomy): a small always-on-top pill in the corner of the monitor
 * where the action is, shown only while self-work, a task-inbox run or a computer-control task runs. Rows: a short
 * Hebrew title, the executor and the elapsed time, a Stop button per row and "Pause all". What it shows is the pure
 * view model of packages/shared/src/agent-overlay.ts (the phone's slim bar draws the same one).
 *
 * The window is transparent, never takes focus, is sized to its content (so the rest of the screen stays fully
 * clickable) and is kept out of screen pictures. The page is a fixed data: URL; its CSP forbids page scripts, its
 * buttons are links caught here and never opened, and the elapsed times are updated from here.
 *
 * With `KESHER_CPUI_OVERLAY` set (NUI1 trial, off by default) the same view is drawn by a native program instead
 * (native-overlay.ts); if it fails, the window here comes back for the rest of the run.
 */
import { BrowserWindow, screen } from "electron";
import { agentOverlayHtml, AGENT_OVERLAY_SCHEME, cursorNear, overlayKey, overlayMode, type AgentOverlayView, type OverlayMode } from "@kesher/shared";
import { frameLine, nativeOverlay, nativeOverlayPath, type NativeOverlay } from "./native-overlay.js";

let win: BrowserWindow | undefined;
let shownKey = "";
let shownDisplay: string | undefined;
/** When the overlay last changed or the person last touched it (auto-shrink counts quiet time from here). */
let touchedAt = Date.now();
/** The waiting runs the person already saw (shrinking the card dismisses them until a new one waits). */
let seenWaiting = "";
/** The last runs-and-waiting key, to see a change. */
let lastRuns = "";
/** The waiting key of the last view ("kind:id,…"). */
let lastWaiting = "";
/** The person's click until the PC's saved setting shows it (so the window answers at once, not at the next poll). */
let pendingMin: boolean | undefined;
/** The last view, to redraw at once after a click. */
let lastView: AgentOverlayView | undefined;

/** The mouse is near the window, so a dot shows as the card (see {@link overlayMode} `peek`). */
let peek = false;
/** Polls the mouse while the window exists. */
let peekTimer: NodeJS.Timeout | undefined;
/** The buttons' actions of the last call, for the redraw when the mouse comes or goes. */
let lastActions: Parameters<typeof agentOverlay>[1] | undefined;

/** How close the mouse must come to the window (pixels) and how often it is checked (ms). */
const PEEK_MARGIN = 28;
const PEEK_POLL_MS = 250;

/** The native window when the switch is on; undefined = the Electron window. */
let native: NativeOverlay | undefined;
/** Where the native window was last drawn (screen coordinates), for the peek watch. */
let nativeBounds: Electron.Rectangle | undefined;
/** The native program failed: use the Electron window until the app restarts. */
let nativeFailed = false;

const WIDTH = 360;
const SCHEME = AGENT_OVERLAY_SCHEME;

const DOT = { width: 56, height: 32 };

/** Height of the window for a view. */
function heightOf(v: AgentOverlayView): number {
  return 38 + v.rows.length * 34 + (v.more ? 20 : 0) + 14;
}

/** The monitor to draw on: the one the action is on, else the one under the cursor (where computer actions land). */
function targetDisplay(id: string | undefined): Electron.Display {
  const all = screen.getAllDisplays();
  return all.find((d) => String(d.id) === id) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

/** Starts checking the mouse (once) so the dot opens when it comes near. */
function startPeekWatch(): void {
  if (peekTimer) return;
  peekTimer = setInterval(() => {
    const box = win && !win.isDestroyed() ? win.getBounds() : nativeBounds;
    if (!box || !lastView || !lastActions) return;
    const near = cursorNear(screen.getCursorScreenPoint(), box, PEEK_MARGIN);
          if (near === peek) return;
          peek = near;
          // Click-through only when the mouse is away; over the bubble we accept clicks so buttons work.
          try {
            win?.setIgnoreMouseEvents(!near, { forward: true });
          } catch {
            // Window may have been destroyed between the check and the call.
          }
          agentOverlay(lastView, lastActions);
  }, PEEK_POLL_MS);
  peekTimer.unref();
}

/** Stops checking the mouse (the window is gone). */
function stopPeekWatch(): void {
  if (peekTimer) clearInterval(peekTimer);
  peekTimer = undefined;
  peek = false;
}

/** What a button press does (the old page's link and the native window send the same parts). */
function press(parts: string[], actions: Parameters<typeof agentOverlay>[1]): void {
  touchedAt = Date.now();
  if (parts[0] === "min") {
    seenWaiting = lastWaiting;
    pendingMin = true;
    actions.setMin(true);
    if (lastView) agentOverlay(lastView, actions);
  } else if (parts[0] === "max") {
    seenWaiting = "";
    pendingMin = false;
    actions.setMin(false);
    if (lastView) agentOverlay(lastView, actions);
  } else if (parts[0] === "pause") actions.pause();
  else if (parts[0] === "stop" && parts[1] && parts[2]) actions.stop(parts[1], decodeURIComponent(parts[2]));
}

/** Draws the view in the native window (false: the switch is off or the program failed). */
function showNative(view: AgentOverlayView, mode: OverlayMode, bounds: Electron.Rectangle, display: Electron.Display): boolean {
  const path = nativeFailed ? undefined : nativeOverlayPath();
  if (!path) return false;
  native ??= nativeOverlay(
    path,
    (parts) => lastActions && press(parts, lastActions),
    () => {
      nativeFailed = true;
      native = undefined;
      nativeBounds = undefined;
      peek = false;
      if (lastView && lastActions) agentOverlay(lastView, lastActions);
    },
  );
  nativeBounds = bounds;
  // The program places itself in physical pixels; only Windows converts between the two per monitor.
  const k = display.scaleFactor;
  const pixels = process.platform === "win32" ? screen.dipToScreenRect(null, bounds) : { x: bounds.x * k, y: bounds.y * k, width: bounds.width * k, height: bounds.height * k };
  native.show(frameLine(view, mode, pixels, peek));
  return true;
}

/**
 * Shows, updates or hides the overlay (called with each poll of the tray, every few seconds).
 *
 * @param view - The view model; not visible: the window is closed.
 * @param actions - What the buttons do: stop one run, pause all, save "shrunk to a dot" (true) or "open" (false).
 */
export function agentOverlay(view: AgentOverlayView, actions: { stop: (kind: string, id: string) => void; pause: () => void; setMin: (min: boolean) => void }): void {
  lastView = view;
  lastActions = actions;
  if (!view.visible) {
    if (win && !win.isDestroyed()) win.destroy();
    win = undefined;
    native?.stop();
    native = undefined;
    nativeBounds = undefined;
    shownKey = "";
    stopPeekWatch();
    return;
  }
  startPeekWatch();
  // A new run, a finished one or a new waiting approval counts as a change (the quiet time starts again).
  const runs = `${view.rows.map((r) => `${r.kind}:${r.id}`).join(",")}|${view.more}|${view.waitingKey}`;
  if (runs !== lastRuns) {
    lastRuns = runs;
    touchedAt = Date.now();
  }
  lastWaiting = view.waitingKey;
  if (pendingMin === view.pcMin) pendingMin = undefined;
  const pcMin = pendingMin ?? view.pcMin;
  const mode: OverlayMode = overlayMode({
    saved: pcMin ? "dot" : "full",
    windowOpen: false,
    waiting: view.waitingKey && view.waitingKey !== seenWaiting ? view.waiting : 0,
    idleMs: Date.now() - touchedAt,
    autoSec: view.autoMinSec,
    peek,
  });
  const dot = mode === "dot";
  const d = targetDisplay(view.display);
  const w = dot ? DOT.width : WIDTH;
  const h = dot ? DOT.height : heightOf(view);
  const bounds = { x: d.workArea.x + d.workArea.width - w - 12, y: d.workArea.y + d.workArea.height - h - 12, width: w, height: h };
  if (showNative(view, mode, bounds, d)) return;
  const key = overlayKey(view, mode);
  if (win && !win.isDestroyed()) {
    if (key !== shownKey) {
      shownKey = key;
      win.setBounds(bounds);
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(agentOverlayHtml(view, mode))}`);
    } else {
      if (String(d.id) !== shownDisplay) win.setBounds(bounds);
      if (!dot) void win.webContents.executeJavaScript(`${JSON.stringify(view.rows.map((r) => r.elapsed))}.forEach((t,i)=>{const e=document.getElementById("e"+i);if(e)e.textContent=t})`).catch(() => undefined);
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
      // Click-through when the mouse is away; forward lets us detect hover so we can re-enable clicks over the bubble.
      win.setIgnoreMouseEvents(true, { forward: true });
      const contents = win.webContents;
  contents.on("will-navigate", (e, url) => {
    e.preventDefault();
    if (!url.startsWith(SCHEME)) return;
    press(url.slice(SCHEME.length + 2).split("/"), actions);
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => win?.showInactive());
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(agentOverlayHtml(view, mode))}`);
}
