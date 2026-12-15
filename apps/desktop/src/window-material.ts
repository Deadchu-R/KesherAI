import { createRequire } from "node:module";
import { join } from "node:path";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

/**
 * Selects a native material for the main window on supported OS builds.
 *
 * @param platform - The host platform.
 * @param release - The OS kernel release, including the Windows build number.
 */
export function windowMaterialOptions(platform: string, release: string): BrowserWindowConstructorOptions {
  const [major = 0, , build = 0] = release.split(".").map(Number);
  if (platform === "win32" && major === 10 && build >= 22621) {
    return { backgroundColor: "#00000000", backgroundMaterial: "mica" };
  }
  if (platform === "darwin" && major >= 25) {
    // Electron defaults to disabled vibrancy. The AppKit view owns the glass.
    return { backgroundColor: "#00000000", transparent: true };
  }
  return {};
}

/**
 * Loads the AppKit bridge before creating a transparent main window.
 *
 * @param packaged - Whether to resolve the addon from the installed app resources.
 * @returns A function that attaches glass to an Electron window, if the addon is available.
 */
export function loadWindowGlass(packaged: boolean): ((win: BrowserWindow) => boolean) | undefined {
  const require = createRequire(import.meta.url);
  const path = packaged
    ? join(process.resourcesPath, "native", "window-glass.node")
    : join(import.meta.dirname, "..", "native", "window-glass.node");
  try {
    const addon = require(path) as { attach: (handle: Buffer) => boolean };
    return (win) => addon.attach(win.getNativeWindowHandle());
  } catch {
    return undefined;
  }
}
