import type { OverlayMode } from "@kesher/shared";

/**
 * The running-agents bar's size (card, thin row or dot) (AgentOverlayBar.tsx): kept in localStorage so it stays as Roee
 * left it, read and written in try/catch (private mode, a full or blocked storage never breaks the bar).
 */

/** localStorage key of the bar's state ("0" = card, "1" = thin row, "2" = small dot). */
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

/**
 * The size the bar was left at. Nothing saved (or no storage): the thin row.
 *
 * @param kv - The storage to read (the page's localStorage when left out).
 */
export function readAgentBarMode(kv: KV | undefined = storage()): OverlayMode {
  try {
    const v = kv?.getItem(AGENT_BAR_MIN_KEY);
    return v === "0" ? "full" : v === "2" ? "dot" : "row";
  } catch {
    return "row";
  }
}

/**
 * Saves the bar's size; a storage error is ignored (the size then lasts only while the page is open).
 *
 * @param mode - The size.
 * @param kv - The storage to write (the page's localStorage when left out).
 */
export function writeAgentBarMode(mode: OverlayMode, kv: KV | undefined = storage()): void {
  try {
    kv?.setItem(AGENT_BAR_MIN_KEY, mode === "full" ? "0" : mode === "dot" ? "2" : "1");
  } catch {
    /* storage full or blocked: keep it in memory only */
  }
}

/** CSS selector of an open window or sheet (dialogs, bottom sheets, the app's modals). */
export const OPEN_WINDOW_SELECTOR = ".dialog-backdrop, .hsheet-wrap, [aria-modal=\"true\"], dialog[open]";
