/**
 * The options and link rules shared by KesherAI's small windows: the game helper, the text helper, the screen lens and
 * the dictation bar (window-factory.ts makes them). Kept free of Electron at run time so the tests can check them.
 */
import type { BrowserWindowConstructorOptions, WebPreferences } from "electron";

/** What differs between the small windows; everything else is the same for all of them. */
export interface AppWindowSpec {
  /** Where the window opens and its size. */
  bounds: { x: number; y: number; width: number; height: number };
  /** The colour shown before the page paints. */
  backgroundColor: string;
  /** The window's icon (a file path). */
  icon?: string;
  /** Any other window options this one needs (resizable, movable, focusable…); webPreferences cannot be changed. */
  extra?: Omit<BrowserWindowConstructorOptions, "webPreferences">;
}

/**
 * The web preferences of every window that shows KesherAI's own pages: isolated, sandboxed, no Node, only the preload's
 * bridge.
 *
 * @param preload - The preload script's path (preload.cjs).
 */
export function secureWebPreferences(preload: string): WebPreferences {
  return { contextIsolation: true, sandbox: true, nodeIntegration: false, preload };
}

/**
 * The BrowserWindow options of a small window: frameless, out of the taskbar, on top, hidden until shown, with the
 * secure web preferences.
 *
 * @param spec - The window's own size, colour, icon and extra options.
 * @param preload - The preload script's path (preload.cjs).
 */
export function appWindowOptions(spec: AppWindowSpec, preload: string): BrowserWindowConstructorOptions {
  return {
    ...spec.bounds,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: spec.backgroundColor,
    show: false,
    icon: spec.icon,
    ...spec.extra,
    webPreferences: secureWebPreferences(preload),
  };
}

/**
 * Whether a small window may navigate to an address: only within KesherAI's own address.
 *
 * @param base - KesherAI's local address, without a trailing slash.
 * @param target - The address the page wants to go to.
 */
export function staysInApp(base: string, target: string): boolean {
  return target.startsWith(`${base}/`);
}
