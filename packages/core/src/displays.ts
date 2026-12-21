/**
 * The computer's monitors, for remote control from the phone (several monitors: pick one, switch, drive it).
 *
 * The desktop app gives the list and the pictures (Electron's `screen` and `desktopCapturer`, see
 * apps/desktop/src/displays.ts); the core only maps a tap on a monitor's picture to the desktop. Research:
 * docs/research/gemini/gemini-2026-11-30-remote-control-of-a-pc-with-se.md (one monitor at a time on the phone, like
 * RustDesk and Parsec; the phone sends a point on the picture plus the monitor, never desktop pixels).
 */
import { createHash } from "node:crypto";

/** A rectangle on the desktop. A monitor left of or above the main one has a negative x or y. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One monitor. */
export interface DisplayInfo {
  /** The system's id for it (Electron's display id), as text. */
  id: string;
  /** 1, 2, 3…: left to right, then top to bottom (what the phone shows on the monitor's button). */
  index: number;
  /** A short name, e.g. "2560×1440". */
  label: string;
  /** Where it is, in the system's logical units (DIP). */
  bounds: Rect;
  /** Where it is in the units the input code uses (physical pixels on Windows, points on macOS). */
  input: Rect;
  /** Its DPI scale (1.5 for 150 %). */
  scaleFactor: number;
  primary: boolean;
}

/** One monitor's picture. */
export interface DisplayShot {
  id: string;
  image: Buffer;
  type: "image/jpeg" | "image/png";
  width: number;
  height: number;
  /**
   * The picture is all black (one flat, near-black colour): the monitor is probably asleep or off, or the computer is
   * locked (Windows does not let an app capture the sign-in screen). The phone shows a note and a "Wake" button.
   */
  dark?: boolean;
}

/** The monitors, from the desktop app. */
export interface DisplaySource {
  /** The monitors now (read on each call, so a monitor plugged in or moved shows at once). */
  list(): DisplayInfo[];
  /**
   * Pictures of monitors, each at most `maxWidth` wide.
   *
   * @param ids - Only these monitors (all when absent).
   */
  capture(maxWidth: number, ids?: string[]): Promise<DisplayShot[]>;
  /**
   * Called on every picture the phone gets, so the desktop app keeps the monitors awake while someone watches
   * (monitors off: docs/REMOTE_CAPTURE.md).
   */
  viewing?(): void;
}

/**
 * A short key that changes whenever a monitor is added, removed, moved, resized or rescaled (the phone compares it
 * with the one it has and asks for the list again).
 */
export function topologyKey(list: DisplayInfo[]): string {
  const text = list.map((d) => `${d.id}:${d.bounds.x},${d.bounds.y},${d.bounds.width},${d.bounds.height},${d.input.x},${d.input.y},${d.input.width},${d.input.height},${d.scaleFactor},${d.primary ? 1 : 0}`).join("|");
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

/**
 * A point on a monitor's picture to the desktop point for the input code: (x / picture width) of the monitor's
 * width from its left edge (negative edges included), kept inside the monitor.
 *
 * @param rect - The monitor in the input code's units (`DisplayInfo.input`).
 * @param picW - The picture's width the point was taken on.
 * @param picH - The picture's height.
 */
export function pictureToDesktop(rect: Rect, picW: number, picH: number, x: number, y: number): [number, number] {
  const u = Math.min(1, Math.max(0, picW > 0 ? x / picW : 0));
  const v = Math.min(1, Math.max(0, picH > 0 ? y / picH : 0));
  const right = rect.x + Math.max(0, rect.width - 1);
  const bottom = rect.y + Math.max(0, rect.height - 1);
  return [Math.min(right, Math.round(rect.x + u * rect.width)), Math.min(bottom, Math.round(rect.y + v * rect.height))];
}

/**
 * The monitor a desktop point is on, in the input code's units (where the cursor is, for "follow the cursor").
 *
 * @param list - The monitors now.
 * @returns The monitor, or undefined when the point is on none (between monitors).
 */
export function displayAt(list: readonly DisplayInfo[], x: number, y: number): DisplayInfo | undefined {
  return list.find((d) => x >= d.input.x && x < d.input.x + d.input.width && y >= d.input.y && y < d.input.y + d.input.height);
}

/**
 * The monitor a window is on: the one under the window's middle, else the one it overlaps most (a window half off the
 * screen or between monitors). Both in the input code's units (`DisplayInfo.input`).
 *
 * @returns The monitor, or undefined when the list is empty or the window touches none.
 */
export function monitorOfWindow(list: readonly DisplayInfo[], win: Rect): DisplayInfo | undefined {
  const mid = displayAt(list, Math.round(win.x + win.width / 2), Math.round(win.y + win.height / 2));
  if (mid) return mid;
  let best: DisplayInfo | undefined;
  let area = 0;
  for (const d of list) {
    const w = Math.min(win.x + win.width, d.input.x + d.input.width) - Math.max(win.x, d.input.x);
    const h = Math.min(win.y + win.height, d.input.y + d.input.height) - Math.max(win.y, d.input.y);
    if (w > 0 && h > 0 && w * h > area) {
      area = w * h;
      best = d;
    }
  }
  return best;
}

/**
 * Where a window goes when it is pulled to a monitor: the same size (never bigger than the monitor) in the monitor's
 * middle. A window whose middle is already on that monitor stays where it is. A maximized window takes the whole monitor.
 *
 * @param win - The window now.
 * @param target - The monitor (`DisplayInfo.input`).
 * @param maximized - The window is maximized.
 * @returns The new place, or undefined when the window is already on that monitor.
 */
export function placeWindow(win: Rect, target: Rect, maximized = false): Rect | undefined {
  const cx = win.x + win.width / 2;
  const cy = win.y + win.height / 2;
  if (cx >= target.x && cx < target.x + target.width && cy >= target.y && cy < target.y + target.height) return undefined;
  if (maximized) return { ...target };
  const width = Math.min(win.width, target.width);
  const height = Math.min(win.height, target.height);
  return { x: Math.round(target.x + (target.width - width) / 2), y: Math.round(target.y + (target.height - height) / 2), width, height };
}

/** The id pattern of a monitor (and of the `remoteDesktop.defaultMonitor` setting besides "primary" and "all"). */
export const MONITOR_ID = /^[\w.-]{1,40}$/;

/**
 * The monitor the phone shows first: the saved default if that monitor is still there, else the main one.
 *
 * @param setting - `remoteDesktop.defaultMonitor`: a monitor id, "primary" or "all".
 * @returns "all", a monitor id, or "" when there is no monitor at all.
 */
export function resolveDefaultMonitor(list: readonly DisplayInfo[], setting: string | undefined): string {
  if (setting === "all") return "all";
  const found = setting && setting !== "primary" ? list.find((d) => d.id === setting) : undefined;
  return (found ?? list.find((d) => d.primary) ?? list[0])?.id ?? "";
}
