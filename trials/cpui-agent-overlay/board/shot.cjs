// Renders board.html to board.png with the repo's Electron: `electron board/shot.cjs` (under xvfb-run on a server).
const { app, BrowserWindow } = require("electron");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 808, height: 560, show: true, frame: false, useContentSize: true });
  await w.loadFile(path.join(__dirname, "board.html"));
  await new Promise((r) => setTimeout(r, 800));
  writeFileSync(path.join(__dirname, "board.png"), (await w.webContents.capturePage()).toPNG());
  app.quit();
});
