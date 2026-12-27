/**
 * Frees the memory of a window that stays hidden: after `ms` out of sight it is destroyed, and whoever owns it makes it
 * again on the next use. A window that holds work (`canDestroy` says no, or cannot answer) is kept and asked again
 * after another `ms`. No Electron import here, so it is tested on its own.
 */

/** The part of a `BrowserWindow` this needs. */
export interface IdleWindow {
  on(event: "hide" | "show" | "closed", listener: () => void): unknown;
  isDestroyed(): boolean;
  isVisible(): boolean;
  destroy(): void;
}

/** How {@link destroyWhenIdle} decides. */
export interface IdleOptions {
  /** How long the window stays hidden before it is destroyed. */
  ms: number;
  /** Asked when the time is up; false or a failure keeps the window. */
  canDestroy?: () => boolean | Promise<boolean>;
  /** Runs right before the window is destroyed. */
  beforeDestroy?: () => void;
  /** Starts a timer (tests give a fake); returns a function that cancels it. */
  timer?: (run: () => void, ms: number) => () => void;
}

/**
 * Watches a window and destroys it once it stayed hidden for the idle time.
 *
 * @param win - The window.
 * @param o - The idle time and the checks.
 * @returns `touch`: the window is about to be used, so the idle time starts again.
 */
export function destroyWhenIdle(win: IdleWindow, o: IdleOptions): { touch(): void } {
  const start =
    o.timer ??
    ((run: () => void, ms: number) => {
      const t = setTimeout(run, ms);
      t.unref?.();
      return () => clearTimeout(t);
    });
  let cancel: (() => void) | undefined;
  // Grows with every show, hide and use: an answer that was asked before the latest one is stale.
  let round = 0;
  const disarm = () => {
    round++;
    cancel?.();
    cancel = undefined;
  };
  const arm = () => {
    disarm();
    const mine = round;
    cancel = start(() => void expire(mine), o.ms);
  };
  const expire = async (mine: number) => {
    const current = () => mine === round && !win.isDestroyed() && !win.isVisible();
    if (!current()) return;
    let ok = false;
    try {
      ok = o.canDestroy ? await o.canDestroy() : true;
    } catch {
      ok = false;
    }
    if (!current()) return;
    if (!ok) return arm();
    o.beforeDestroy?.();
    win.destroy();
  };
  win.on("hide", arm);
  win.on("show", disarm);
  win.on("closed", disarm);
  if (!win.isVisible()) arm();
  return {
    touch() {
      if (win.isDestroyed() || win.isVisible()) disarm();
      else arm();
    },
  };
}

/**
 * The page to open again in a new window: the address's `#/…` route (with a leading slash), or "".
 *
 * @param url - The window's address.
 */
export function routeOf(url: string): string {
  try {
    const { hash } = new URL(url);
    return hash.startsWith("#/") ? `/${hash}` : "";
  } catch {
    return "";
  }
}
