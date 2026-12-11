/**
 * One factory for KesherAI's small windows (the game helper, the text helper, the screen lens and the dictation bar),
 * so the security setup is written once: secure web preferences, no new windows, and no navigation away from
 * KesherAI's own address (architecture audit Q6).
 */
import { BrowserWindow, shell } from "electron";
import { join } from "node:path";
import { appWindowOptions, staysInApp, type AppWindowSpec } from "./window-options.js";

/**
 * Makes a small window for one of KesherAI's own pages (not loaded yet).
 *
 * @param spec - The window's size, colour, icon and extra options, plus:
 *   `base`: KesherAI's local address (without a trailing slash); the window never navigates away from it.
 *   `openLinks`: whether a link the page opens in a new window goes to the user's browser (web addresses only);
 *   false denies it. Default true.
 * @returns The window; the caller loads its page and adds its own behaviour.
 */
export function appWindow(spec: AppWindowSpec & { base: string; openLinks?: boolean }): BrowserWindow {
  const win = new BrowserWindow(appWindowOptions(spec, join(import.meta.dirname, "preload.cjs")));
  const openLinks = spec.openLinks !== false;
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (openLinks && /^https?:\/\//.test(target)) void shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, target) => {
    if (!staysInApp(spec.base, target)) event.preventDefault();
  });
  return win;
}
