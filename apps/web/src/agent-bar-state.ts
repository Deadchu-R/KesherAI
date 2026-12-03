/**
 * The running-agents bar's minimized/expanded state (AgentOverlayBar.tsx): kept in localStorage so it stays as Roee
 * left it, read and written in try/catch (private mode, a full or blocked storage never breaks the bar).
 */

/** localStorage key of the bar's state ("1" = minimized, "0" = expanded). */
export const AGENT_BAR_MIN_KEY = "kesher.agentBar.min";

/** The part of `Storage` the helpers use (a fake in tests). */
type KV = Pick<Storage, "getItem" | "setItem">;

/** The page's localStorage, or undefined where there is none or it throws on access. */
function storage(): KV | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Whether the bar was left minimized. Nothing saved (or no storage): minimized, the bar starts as one thin row.
 *
 * @param kv - The storage to read (the page's localStorage when left out).
 */
export function readAgentBarMin(kv: KV | undefined = storage()): boolean {
  try {
    return kv?.getItem(AGENT_BAR_MIN_KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * Saves the bar's state; a storage error is ignored (the state then lasts only while the page is open).
 *
 * @param min - True for minimized.
 * @param kv - The storage to write (the page's localStorage when left out).
 */
export function writeAgentBarMin(min: boolean, kv: KV | undefined = storage()): void {
  try {
    kv?.setItem(AGENT_BAR_MIN_KEY, min ? "1" : "0");
  } catch {
    /* storage full or blocked: keep it in memory only */
  }
}

/** CSS selector of an open window or sheet (dialogs, bottom sheets, the app's modals). */
export const OPEN_WINDOW_SELECTOR = ".dialog-backdrop, .hsheet-wrap, [aria-modal=\"true\"], dialog[open]";

/**
 * How the bar shows: minimized while a window or sheet is open (it sits under it anyway), otherwise as saved.
 *
 * @param savedMin - The saved state ({@link readAgentBarMin}).
 * @param windowOpen - Whether a window or sheet is open on the page.
 */
export function agentBarMinimized(savedMin: boolean, windowOpen: boolean): boolean {
  return windowOpen || savedMin;
}
