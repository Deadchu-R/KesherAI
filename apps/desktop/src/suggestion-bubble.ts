import { app, BrowserWindow, clipboard, globalShortcut, powerMonitor, screen } from "electron";

let active: { name?: string; cancel: () => void } | undefined;

/** Called by the overlay poll with the local server URL and currently opted-in processes. */
export function pollSuggestion(base: string, apps?: string[]): void {
  if (process.platform !== "win32") return;
  if (!apps?.length || (active?.name && !apps.includes(active.name))) {
    active?.cancel();
    return;
  }
  const idle = powerMonitor.getSystemIdleTime();
  if (active || idle < 2 || idle > 60) return;
  const he = app.getLocale().startsWith("he");
  const controller = new AbortController();
  let win: BrowserWindow | undefined;
  let tab = false;
  let esc = false;
  const cancel = () => {
    if (active?.cancel !== cancel) return;
    active = undefined;
    controller.abort();
    clearInterval(timer);
    if (tab) globalShortcut.unregister("Tab");
    if (esc) globalShortcut.unregister("Escape");
    win?.destroy();
  };
  active = { cancel };
  const started = Date.now();
  const timer = setInterval(() => {
    if (powerMonitor.getSystemIdleTime() < 2 || Date.now() - started > 30_000) cancel();
  }, 150);
  void fetch(`${base}/api/agent-overlay/suggest`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ idle, he }), signal: controller.signal,
  }).then(async (response) => {
    const { text, name } = await response.json() as { text?: string; name?: string };
    if (!response.ok || !text || !name || active?.cancel !== cancel || !apps.includes(name)) return cancel();
    active.name = name;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    win = new BrowserWindow({
      width: 380, height: 165, x: area.x + area.width - 396, y: area.y + area.height - 181,
      frame: false, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { sandbox: true, javascript: false },
    });
    const safe = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    const hint = he ? "Tab להעתקה · Esc לסגירה" : "Tab to copy · Esc to dismiss";
    const html = `<meta charset=utf-8><body style="background:#172235;color:white;font:16px/1.35 system-ui;padding:9px;overflow-wrap:anywhere" dir="${he ? "rtl" : "ltr"}"><strong style="color:#ffc080">KesherAI · ${hint}</strong><div dir="auto">${safe}</div>`;
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    if (active?.cancel !== cancel || powerMonitor.getSystemIdleTime() < 2) return cancel();
    tab = globalShortcut.register("Tab", () => { cancel(); clipboard.writeText(text); });
    esc = globalShortcut.register("Escape", cancel);
    if (!tab || !esc) return cancel();
    win.once("closed", cancel);
    win.showInactive();
    setTimeout(cancel, 10_000);
  }).catch(cancel);
}
