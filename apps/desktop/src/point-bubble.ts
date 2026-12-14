import { app, BrowserWindow, screen } from "electron";
import type { AgentOverlayFrame } from "@kesher/shared";

let current: { id: string; win: BrowserWindow } | undefined;

/** Shows the pending engine question near its physical pixel. Reports one answer with its question id. */
export function pointBubble(point: AgentOverlayFrame["point"], answer: (id: string, yes: boolean) => void): void {
  if (current?.id === point?.id) return;
  current?.win.destroy();
  if (!point || point.expires <= Date.now()) return;
  const p = screen.screenToDipPoint({ x: point.x, y: point.y });
  const b = screen.getDisplayNearestPoint(p).bounds;
  if (p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height) return;
  const width = 300, height = 106;
  const x = Math.max(b.x, Math.min(p.x - width / 2, b.x + b.width - width));
  const y = p.y >= b.y + height + 6 ? p.y - height - 6 : p.y + 6;
  const win = new BrowserWindow({ x, y, width, height, show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, webPreferences: { sandbox: true } });
  current = { id: point.id, win };
  const timer = setTimeout(() => win.destroy(), point.expires - Date.now());
  win.once("closed", () => {
    clearTimeout(timer);
    if (current?.win === win) current = undefined;
  });
  const finish = (yes: boolean) => {
    if (current?.win !== win || !win.isVisible()) return;
    win.hide();
    answer(point.id, yes);
  };
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat || !["Enter", "Escape"].includes(input.key)) return;
    event.preventDefault();
    finish(input.key === "Enter");
  });
  win.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url === "answer:yes" || url === "answer:no") finish(url === "answer:yes");
  });
  const he = app.getLocale().startsWith("he");
  const target = point.target.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>body{background:#152535;color:white;text-align:center;font:16px system-ui}div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:10px}a{display:inline-block;color:white;background:#245576;padding:6px 12px;border-radius:8px;text-decoration:none}</style>
    <body dir="${he ? "rtl" : "ltr"}">${he ? "זה האובייקט?" : "Is this the object?"}<div>${target}</div>
    <a href="answer:yes">${he ? "כן" : "Yes"} (Enter)</a> <a href="answer:no">${he ? "לא" : "No"} (Esc)</a>`;
  win.once("ready-to-show", () => win.show());
  void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => win.destroy());
}
