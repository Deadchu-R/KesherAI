// Stands for the running desktop app: one ordinary window, plus the real agentOverlay() fed like the tray poll does.
// `NUI1_STATE=base` shows no status window; otherwise KESHER_CPUI_OVERLAY (unset = old) chooses who draws it.
// `NUI1_SHOT=1` lets screen pictures see the old window, for the side-by-side screenshot only.
// Build first: `pnpm -w build:packages && pnpm --filter @kesher/desktop build`.
import process from "node:process";
import { setInterval, setTimeout } from "node:timers";
import { app, BrowserWindow } from "electron";
import { agentOverlayView } from "../../../packages/shared/dist/agent-overlay.js";
import { agentOverlay } from "../../../apps/desktop/dist/agent-overlay.js";

const say = (line) => process.stdout.write(`${line}\n`);
const started = Date.now();
const run = (id, title, executor, ago) => ({ kind: "task", id, title, executor, startedAt: started - ago * 1000 });
const runs = [
  run("a", "תיקון כפתור השמירה בהגדרות", "המודל המקומי", 3729),
  run("b", "Fix the flaky updater test on Windows", "Claude Code", 761),
  run("c", "לפתוח את Blender 4.2 ולייצא 3 קבצים ואז לשלוח אותם", "Antigravity", 185),
  run("d", "משימה רביעית", "Claude Code", 60),
  run("e", "משימה חמישית", "Claude Code", 30),
];
let pcMin = false;
const actions = {
  stop: (kind, id) => say(`press stop ${kind} ${id}`),
  pause: () => say("press pause"),
  setMin: (min) => { pcMin = min; say(`press min ${min}`); },
};

app.whenReady().then(async () => {
  const main = new BrowserWindow({ x: 0, y: 0, width: 500, height: 360, title: "NUI1 main" });
  await main.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent("<!doctype html><body dir=rtl style='font:16px system-ui'>חלון ראשי לדוגמה")}`);
  if (process.env.NUI1_STATE !== "base") {
    const poll = () => agentOverlay(agentOverlayView({ enabled: true, paused: false, runs, pcMin }, Date.now()), actions);
    poll();
    setInterval(poll, 2000);
    if (process.env.NUI1_SHOT) setTimeout(() => BrowserWindow.getAllWindows().filter((w) => w !== main).forEach((w) => w.setContentProtection(false)), 1500);
  }
  say("up");
});
app.on("window-all-closed", () => app.quit());
