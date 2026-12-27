/**
 * Which of the browser pane's tabs may be closed to free memory while the app window is out of sight. A closed user
 * tab is opened again when the window returns (browser-pane.ts); sign-ins live in the instance's storage and stay.
 * No Electron import here, so it is tested on its own.
 */
import type { TabOwner } from "./pane-tabs.js";

/** How long the window is out of sight, and a tab unused, before the tab is closed. */
export const PANE_IDLE_MS = 10 * 60_000;

/** What decides about one tab. */
export interface IdleTab {
  id: number;
  owner: TabOwner;
  /** In a private session: closing it would wipe what she signed in to. */
  private: boolean;
  /** The phone looks at it. */
  parked: boolean;
  /** The research reader drives it (it closes its own). */
  reader: boolean;
  audible: boolean;
  loading: boolean;
  /** When the phone or the model (or she) last acted in it. */
  lastUsed: number;
}

/** What decides about all of them. */
export interface IdleNow {
  now: number;
  /** Since when the app window is hidden or closed; undefined while it is on screen. */
  hiddenSince: number | undefined;
  /** The phone controls the browser. */
  phoneDriving: boolean;
  /** A chat is answering or waits for her: its model may come back to its tab. */
  chatsRunning: boolean;
}

/**
 * The tabs to close now.
 *
 * @param tabs - The open tabs.
 * @param s - The window, the phone and the chats.
 */
export function idleTabs(tabs: IdleTab[], s: IdleNow): number[] {
  if (s.phoneDriving || s.hiddenSince === undefined || s.now - s.hiddenSince < PANE_IDLE_MS) return [];
  return tabs
    .filter((t) => !t.private && !t.parked && !t.reader && !t.audible && !t.loading && s.now - t.lastUsed >= PANE_IDLE_MS && !(t.owner === "agent" && s.chatsRunning))
    .map((t) => t.id);
}
