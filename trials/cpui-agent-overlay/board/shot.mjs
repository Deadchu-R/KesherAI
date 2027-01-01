// Renders board.html to board.png with the repo's Electron: `electron board/shot.mjs` (under xvfb-run on a server).
import { app, BrowserWindow } from "electron";
import { writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { setTimeout } from "node:timers";

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 808, height: 560, show: true, frame: false, useContentSize: true });
  await w.loadFile(fileURLToPath(new URL("board.html", import.meta.url)));
  await new Promise((r) => setTimeout(r, 800));
  writeFileSync(fileURLToPath(new URL("board.png", import.meta.url)), (await w.webContents.capturePage()).toPNG());
  app.quit();
});
