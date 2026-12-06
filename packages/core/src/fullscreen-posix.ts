/**
 * Full-screen app detection for the light profile on macOS and Linux (the Windows reader is in heavy-app.ts). The
 * parsing is pure and tested with sample output; the readers take a `run` function so tests pass fakes. On any failure
 * (a tool is missing, Wayland, no window, a permission not given) they answer undefined, never throw.
 * macOS: `osascript` asks System Events for the frontmost window and Finder for the desktop's bounds (needs the
 * Accessibility permission for KesherAI; without it the answer is empty). Linux (X11): `xprop` reads the active window's
 * `_NET_WM_STATE` for `_NET_WM_STATE_FULLSCREEN`; Wayland has no such tool, so it stays undefined there.
 */
import { execFile } from "node:child_process";

/** The platforms a full-screen reader exists for; the setting `fullscreenOff` lists those switched off. */
export type FullscreenPlatform = "windows" | "macos" | "linux";

/** All of them, for validation. */
export const FULLSCREEN_PLATFORMS: readonly FullscreenPlatform[] = ["windows", "macos", "linux"];

/**
 * Which full-screen reader a Node platform uses.
 *
 * @param p - `process.platform`.
 * @returns The reader's platform, or undefined where there is none (other systems).
 */
export function fullscreenPlatformOf(p: NodeJS.Platform): FullscreenPlatform | undefined {
  return p === "win32" ? "windows" : p === "darwin" ? "macos" : p === "linux" ? "linux" : undefined;
}

/** Runs a program and answers its output (empty on any failure). */
export type RunTool = (cmd: string, args: string[]) => Promise<string>;

/**
 * The real {@link RunTool}: no shell, a short timeout, output capped.
 *
 * @param cmd - The program.
 * @param args - Its arguments.
 */
export const runTool: RunTool = (cmd, args) =>
  new Promise((ok) => execFile(cmd, args, { timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true }, (e, out) => ok(e ? "" : String(out ?? ""))));

/** The AppleScript behind the macOS reader: `Name|x,y,w,h|left,top,right,bottom` of the frontmost window and the desktop. */
export const MAC_FRONT_SCRIPT = `
tell application "Finder" to set b to bounds of window of desktop
tell application "System Events"
  set p to first application process whose frontmost is true
  set n to name of p
  try
    set w to first window of p
    set pos to position of w
    set sz to size of w
  on error
    return ""
  end try
end tell
return n & "|" & (item 1 of pos) & "," & (item 2 of pos) & "," & (item 1 of sz) & "," & (item 2 of sz) & "|" & (item 1 of b) & "," & (item 2 of b) & "," & (item 3 of b) & "," & (item 4 of b)
`;

/**
 * Reads the macOS script's answer: the app's name when its window covers the whole desktop.
 *
 * @param out - The script's output, `Name|x,y,w,h|left,top,right,bottom`.
 * @returns The app's name, or undefined (windowed, or the output is not in that form).
 */
export function parseMacFront(out: string): string | undefined {
  const parts = out.trim().split("|");
  if (parts.length < 3) return undefined;
  const nums = (s: string): number[] => s.split(",").map((x) => Number(x.trim()));
  const [x, y, w, h] = nums(parts.at(-2)!);
  const [l, t, r, b] = nums(parts.at(-1)!);
  const name = parts.slice(0, -2).join("|").trim();
  if (!name || [x, y, w, h, l, t, r, b].some((n) => n === undefined || !Number.isFinite(n))) return undefined;
  return x! <= l! && y! <= t! && x! + w! >= r! && y! + h! >= b! && w! > 0 && h! > 0 ? name : undefined;
}

/**
 * The window id in `xprop -root _NET_ACTIVE_WINDOW` output.
 *
 * @param out - E.g. `_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007`.
 * @returns The id (`0x3a00007`), or undefined when nothing is active (id 0x0).
 */
export function parseActiveWindowId(out: string): string | undefined {
  const id = /#\s*(0x[0-9a-f]+)/i.exec(out)?.[1];
  return id && /^0x0+$/i.test(id) ? undefined : id;
}

/**
 * The app's name from `xprop -id <id> _NET_WM_STATE WM_CLASS` output, when the window is full screen.
 *
 * @param out - The output: a `_NET_WM_STATE(ATOM) = ...` line and a `WM_CLASS(STRING) = "instance", "Class"` line.
 * @returns The window class in lower case, or undefined (not full screen, or no class).
 */
export function parseXpropFullscreen(out: string): string | undefined {
  const state = /_NET_WM_STATE\(ATOM\)\s*=\s*(.*)/.exec(out)?.[1] ?? "";
  if (!state.includes("_NET_WM_STATE_FULLSCREEN")) return undefined;
  const names = [...(/WM_CLASS\(STRING\)\s*=\s*(.*)/.exec(out)?.[1] ?? "").matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
  return (names.at(-1) || names[0])?.toLowerCase() || undefined;
}

/**
 * macOS: the frontmost app's name when it covers the whole desktop.
 *
 * @param run - Runs a program (tests pass a fake).
 */
export async function readMacFullscreen(run: RunTool = runTool): Promise<string | undefined> {
  return parseMacFront(await run("osascript", ["-e", MAC_FRONT_SCRIPT]));
}

/**
 * Linux (X11): the active window's class when it is full screen.
 *
 * @param run - Runs a program (tests pass a fake).
 */
export async function readLinuxFullscreen(run: RunTool = runTool): Promise<string | undefined> {
  const id = parseActiveWindowId(await run("xprop", ["-root", "_NET_ACTIVE_WINDOW"]));
  return id ? parseXpropFullscreen(await run("xprop", ["-id", id, "_NET_WM_STATE", "WM_CLASS"])) : undefined;
}
