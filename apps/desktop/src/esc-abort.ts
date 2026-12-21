/**
 * The Esc abort (r-20261201-216): while computer control is acting, plain Esc is a global key that stops the run (the
 * same Stop as Ctrl+Alt+Esc). It is held only then, so Esc belongs to the person's apps the rest of the time, and it is
 * let go while the agent presses Esc itself (`escPass`), so the agent's own key reaches the app.
 *
 * The decision is pure; Electron's globalShortcut is passed in.
 */

/** The accelerator held while computer control acts. */
export const ESC_ACCELERATOR = "Escape";

/** What computer control says in its status: whether it acted in the last seconds, and whether its Esc is coming. */
export interface EscStatus {
  active?: boolean;
  escPass?: boolean;
}

/**
 * What to do with the Esc key after a status read. Pure.
 *
 * @param armed - Whether Esc is held now.
 * @param s - Computer control's status (undefined when it could not be read: let go).
 * @returns `arm`, `disarm` or `keep`.
 */
export function escHotkeyAction(armed: boolean, s: EscStatus | undefined): "arm" | "disarm" | "keep" {
  const want = !!s?.active && !s.escPass;
  if (want === armed) return "keep";
  return want ? "arm" : "disarm";
}

/** The part of Electron's globalShortcut this needs. */
export interface ShortcutHost {
  isRegistered(accelerator: string): boolean;
  register(accelerator: string, fn: () => void): boolean;
  unregister(accelerator: string): void;
}

/**
 * Holds or lets go of Esc to match computer control's status.
 *
 * @param keys - Electron's globalShortcut (tests pass a fake).
 * @param s - The status just read.
 * @param onEsc - What Esc does (asks the core to stop).
 * @returns Whether Esc is held afterwards.
 */
export function syncEscHotkey(keys: ShortcutHost, s: EscStatus | undefined, onEsc: () => void): boolean {
  const armed = keys.isRegistered(ESC_ACCELERATOR);
  const act = escHotkeyAction(armed, s);
  if (act === "arm") {
    try {
      return keys.register(ESC_ACCELERATOR, onEsc);
    } catch {
      return false;
    }
  }
  if (act === "disarm") keys.unregister(ESC_ACCELERATOR);
  return act === "keep" ? armed : false;
}
