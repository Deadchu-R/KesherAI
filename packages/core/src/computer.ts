import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, webcrypto } from "node:crypto";
import type { AgentTool } from "@kesher/agent";
import { InputHelper, comboCommands, comboKeys } from "./input-helper.js";
import { UiaWorker, powershellWorker, releaseHeld, type UiaClient } from "./uia-worker.js";
import { uiaTools, type UiaRef } from "./computer-uia-tools.js";
import { deletesFiles, isOwnApp, isSecureWindow, isSystemSettings } from "./computer-safety.js";
import { systemLinuxBackend } from "./computer-linux.js";
import { monitorOfWindow, type DisplayInfo } from "./displays.js";
import { withControlInfo } from "./control-gate.js";
import { PAUSED_MESSAGE } from "./browser-safety.js";
import { ESC_PASS_LEAD_MS, HUMAN_YIELD_REASON, HumanInputWatch, hasEsc } from "./human-yield.js";
import { CursorTrail } from "./cursor-trail.js";
import { computerFindTool } from "./vision-find-tools.js";
import { bestNameMatch } from "./vision-ground.js";
import type { Grounding } from "./vision-service.js";
import type { UiaNode, UiaWindow } from "./computer-uia-tools.js";
import { isFinalTitle, isSensitiveTitle } from "./takeover.js";

/**
 * Computer control: lets a model with vision look at the screen and click,
 * type and scroll, like a person at the keyboard.
 *
 * Safety, enforced here and not left to the model:
 * - Off until the user turns it on (Settings → Computer control).
 * - Per app: the model asks (`computer_use_app`, an approval card) before it
 *   may act in an app, per conversation. The app in front is checked before
 *   every action.
 * - Browsers are view-only (screenshots, no clicks or typing): websites go
 *   through the browser tools, where sign-ins stay the user's. Terminals and
 *   file managers are click-only (no typing), so commands go through
 *   run_command, which shows the exact command for approval.
 * - No typing in windows about passwords, sign-in, payment or banking.
 * - A Stop button and Ctrl+Alt+Esc (desktop app) stop every session at once,
 *   and the browser's Stop stops computer control too (one Stop for both).
 * - Every action is logged (`/api/computer/status`).
 * - Windows: a persistent UI Automation worker (uia-worker.ts) reads apps'
 *   controls and acts on them by ref; computer-safety.ts has its never and
 *   always-ask lists (UAC and system settings never; passwords, payments,
 *   deleting files and the clipboard asked every time). The worker is
 *   killed on Stop and when KesherAI exits, and never runs elevated.
 */

/**
 * What kind of app is in front, which decides what the model may do there (the per-app safety tiers):
 * `view-only` = browsers (websites go through the browser tools), `click-only` = terminals, file managers and
 * code editors / IDEs (clicks and navigation keys only, no typing: a keystroke there can run code or change files),
 * `full` = everything else (still asked per app, and never in password, sign-in or payment windows).
 */
export type AppKind = "full" | "view-only" | "click-only";

const BROWSERS =
  /^(chrome|msedge|firefox|brave|opera|vivaldi|safari|arc|chromium|iexplore|google chrome|microsoft edge|chromium-browse|firefox-bin|firefox-esr|librewolf|waterfox|zen|zen-bin|epiphany|vivaldi-bin|brave-browser|firefox\.real|qutebrowser|falkon|konqueror|midori)$/i;
const CLICK_ONLY =
  /^(cmd|powershell|pwsh|windowsterminal|wt|conhost|openconsole|terminal|iterm2|alacritty|wezterm|kitty|gnome-terminal|konsole|xterm|tilix|explorer|finder|nautilus|dolphin|thunar|regedit|taskmgr|mmc|code|code - insiders|cursor|windsurf|zed|devenv|idea|idea64|pycharm|pycharm64|webstorm|webstorm64|rider|rider64|clion|clion64|goland|goland64|rubymine64|phpstorm64|datagrip64|studio|studio64|eclipse|sublime_text|atom|nvim-qt|gvim|gnome-terminal-|xfce4-terminal|mate-terminal|lxterminal|qterminal|terminator|ptyxis|kgx|foot|footclient|st|urxvt|urxvtd|rxvt|ghostty|tilda|guake|yakuake|x-terminal-emul|nemo|caja|pcmanfm|pcmanfm-qt|codium|wezterm-gui|deepin-terminal|io\.elementary\.t|cosmic-term|sakura|roxterm|termite|uxterm|rio|contour|cool-retro-term|blackbox|krunner|rofi|dmenu|gmrun|xfce4-appfinder|ulauncher|albert)$/i;
const SENSITIVE =
  /(password|passcode|sign[ -]?in|log[ -]?in|2fa|two-factor|verification code|bank|payment|checkout|credit card|paypal|wallet|סיסמ|התחבר|כניסה לחשבון|תשלום|כרטיס אשראי|בנק)/i;

/**
 * @param app - Process name of the app in front (without `.exe`).
 * @returns What the model may do in it.
 */
export function appKind(app: string): AppKind {
  const name = app.replace(/\.exe$/i, "").trim();
  if (BROWSERS.test(name)) return "view-only";
  if (CLICK_ONLY.test(name)) return "click-only";
  return "full";
}

/**
 * @param title - The window title.
 * @returns Whether typing is refused there (passwords, sign-in, payment).
 */
export function isSensitiveWindow(title: string): boolean {
  return SENSITIVE.test(title);
}

/** The app and window in front. */
export interface Foreground {
  app: string;
  title: string;
}

/** A window's place on the desktop (the input code's units). */
export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Reads four whole numbers (x, y, width, height) from a command's output such as `100, 200, 800, 600` or
 * `100 200 800 600`; other text gives undefined.
 *
 * @param text - What the command printed.
 */
export function parseWindowRect(text: string): WindowRect | undefined {
  const n = text.trim().split(/[\s,]+/).map(Number);
  if (n.length < 4 || n.slice(0, 4).some((v) => !Number.isFinite(v))) return undefined;
  const [x, y, width, height] = n as [number, number, number, number];
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** Reads `KEY=number` lines (xdotool's `--shell` output) into a map. */
export function parseShellNumbers(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of text.matchAll(/^([A-Z]+)=(-?\d+)\s*$/gm)) out[m[1]!] = Number(m[2]);
  return out;
}

/** What a platform must do. Coordinates are physical screen pixels. */
export interface Backend {
  /** left/top: where the picture starts on the desktop (a monitor left of or above the main one makes them negative). */
  screenshot(
    maxWidth: number,
  ): Promise<{
    png: Buffer;
    scale: number;
    width: number;
    height: number;
    left?: number;
    top?: number;
  }>;
  /** A part of the screen (physical pixels) at up to maxWidth wide: small text and icons, readable. */
  zoom?(
    x: number,
    y: number,
    w: number,
    h: number,
    maxWidth: number,
  ): Promise<{ png: Buffer; width: number; height: number }>;
  drag?(x1: number, y1: number, x2: number, y2: number): Promise<void>;
  /** Brings an app to the front, starting it when it is not running. Returns false when it could not. */
  activate?(app: string): Promise<boolean>;
  /** A cheap hash of the current screen frame (e.g. a small thumbnail hash). Returns undefined when not supported. */
  frameHash?(): Promise<string | undefined>;
  foreground(): Promise<Foreground>;
  /** The window in front: its place (the input code's units) and whether it is maximized; absent for the desktop/taskbar or where unsupported. */
  foregroundRect?(): Promise<{ rect: WindowRect; maximized: boolean } | undefined>;
  /** Moves (and, when `maximize`, maximizes) the window in front to `rect`. Returns false when there was nothing to move. */
  placeForeground?(rect: WindowRect, maximize: boolean): Promise<boolean>;
  /** Where the mouse cursor is now (the input code's units), or undefined where it cannot be read. */
  cursor?(): Promise<[number, number] | undefined>;
  /** The cursor and milliseconds since the last mouse or keyboard input of any kind, in one read (human-yield.ts). */
  inputState?(): Promise<{ cursor?: [number, number]; idleMs?: number } | undefined>;
  click(
    x: number,
    y: number,
    button: "left" | "right",
    double: boolean,
  ): Promise<void>;
  move(x: number, y: number): Promise<void>;
  /** The left button down / up where the cursor is (a live drag from the phone); absent where the backend cannot hold it. */
  mouseDown?(): Promise<void>;
  mouseUp?(): Promise<void>;
  type(text: string): Promise<void>;
  key(combo: string): Promise<void>;
  scroll(x: number, y: number, amount: number): Promise<void>;
}

function run(cmd: string, args: string[], timeout = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err)
          reject(
            new Error(
              `${cmd} failed: ${(stderr || err.message).toString().trim().slice(0, 400)}`,
            ),
          );
        else resolve(stdout.toString());
      },
    );
  });
}

// ---------- Windows: PowerShell + user32, no extra software ----------
const WIN_PRELUDE = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class K {
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int awareness);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R4 r);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out P2 p);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII p);
  public static long Idle() { LII l = new LII(); l.cbSize = 8; if (!GetLastInputInfo(ref l)) return -1; return (long)unchecked((uint)Environment.TickCount - l.dwTime); }
}
public struct R4 { public int L, T, R, B; }
public struct P2 { public int X, Y; }
public struct LII { public uint cbSize; public uint dwTime; }
'@
[K]::SetProcessDpiAwareness(2) | Out-Null
`;
const ps = (script: string) =>
  run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    WIN_PRELUDE + script,
  ]);
/**
 * Runs a step that writes a temporary picture, deleting the picture when the step fails (a cut-off PowerShell or
 * screencapture otherwise left it in the temp folder; the frame hash runs every few seconds).
 *
 * @param file - The temporary file the step writes.
 * @param step - The running step.
 * @returns The step's result.
 */
async function cleanOnFail<T>(file: string, step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (e) {
    await rm(file, { force: true });
    throw e;
  }
}
const psStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Turns text into SendKeys syntax (special characters wrapped in braces). */
export function sendKeysText(text: string): string {
  return text
    .replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`)
    .replace(/\r?\n/g, "{ENTER}")
    .replace(/\t/g, "{TAB}");
}

const SENDKEYS_NAMES: Record<string, string> = {
  enter: "{ENTER}",
  return: "{ENTER}",
  tab: "{TAB}",
  esc: "{ESC}",
  escape: "{ESC}",
  backspace: "{BACKSPACE}",
  delete: "{DELETE}",
  del: "{DELETE}",
  up: "{UP}",
  down: "{DOWN}",
  left: "{LEFT}",
  right: "{RIGHT}",
  home: "{HOME}",
  end: "{END}",
  pageup: "{PGUP}",
  pagedown: "{PGDN}",
  space: " ",
  f1: "{F1}",
  f2: "{F2}",
  f3: "{F3}",
  f4: "{F4}",
  f5: "{F5}",
  f6: "{F6}",
  f7: "{F7}",
  f8: "{F8}",
  f9: "{F9}",
  f10: "{F10}",
  f11: "{F11}",
  f12: "{F12}",
};

/** Refuses the whole combination: pressing it without the modifier would type the bare key into the window in front. */
function unknownModifier(combo: string, modifier: string): never {
  throw new Error(`Cannot press "${combo}": "${modifier}" is not a modifier that can be sent here. Nothing was pressed.`);
}

/**
 * @param combo - e.g. `ctrl+s`, `alt+f4`, `enter`, `ctrl+shift+t`.
 * @returns SendKeys syntax, e.g. `^s`.
 * @throws For a modifier SendKeys has no sign for, such as `win`.
 */
export function sendKeysCombo(combo: string): string {
  const parts = combo
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  const key = parts.pop() ?? "";
  const mods = parts
    .map((m) =>
      m === "ctrl" || m === "control"
        ? "^"
        : m === "shift"
          ? "+"
          : m === "alt"
            ? "%"
            : unknownModifier(combo, m),
    )
    .join("");
  const k =
    SENDKEYS_NAMES[key] ??
    (key.length === 1 ? sendKeysText(key) : `{${key.toUpperCase()}}`);
  return mods + k;
}

/** The one long-lived input helper of this process (input-helper.ts); the one-shot PowerShell is the fallback. */
const inputHelper = new InputHelper();
const round = Math.round;

const windows: Backend = {
  async screenshot(maxWidth) {
    const file = join(tmpdir(), `kesher-shot-${randomUUID()}.png`);
    const out = await cleanOnFail(file, ps(`
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size); $g.Dispose()
$scale = [Math]::Min(1.0, ${maxWidth} / $b.Width)
$w = [int]($b.Width * $scale); $h = [int]($b.Height * $scale)
$small = New-Object System.Drawing.Bitmap $bmp, $w, $h
$small.Save(${psStr(file)}, [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output "$scale $w $h $($b.Left) $($b.Top)"`));
    const [scale, w, h, left, top] = out.trim().split(/\s+/).map(Number);
    const png = await readFile(file);
    await rm(file, { force: true });
    return {
      png,
      scale: scale || 1,
      width: w || 0,
      height: h || 0,
      left: left || 0,
      top: top || 0,
    };
  },
  async frameHash() {
    // Capture a tiny 32x32 thumbnail and return a hex hash of its PNG bytes — cheap enough to call every throttle cycle.
    const file = join(tmpdir(), `kesher-hash-${randomUUID()}.png`);
    await cleanOnFail(file, ps(`
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size); $g.Dispose()
  $small = New-Object System.Drawing.Bitmap $bmp, 32, 32
  $small.Save(${psStr(file)}, [System.Drawing.Imaging.ImageFormat]::Png)`));
    const png = await readFile(file);
    await rm(file, { force: true });
    const hash = await webcrypto.subtle.digest('SHA-1', png);
    return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
  },
  async zoom(x, y, w, h, maxWidth) {
    const file = join(tmpdir(), `kesher-zoom-${randomUUID()}.png`);
    const [X, Y, W, H] = [x, y, w, h].map((n) => Math.round(n));
    const out = await cleanOnFail(file, ps(`
$bmp = New-Object System.Drawing.Bitmap ${W}, ${H}
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(${X}, ${Y}, 0, 0, $bmp.Size); $g.Dispose()
$s = [Math]::Min(2.0, ${maxWidth} / ${W}); $w = [int](${W} * $s); $h = [int](${H} * $s)
$big = New-Object System.Drawing.Bitmap $bmp, $w, $h
$big.Save(${psStr(file)}, [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output "$w $h"`));
    const [width = 0, height = 0] = out.trim().split(/\s+/).map(Number);
    const png = await readFile(file);
    await rm(file, { force: true });
    return { png, width, height };
  },
  async drag(x1, y1, x2, y2) {
    const steps = [0.25, 0.5, 0.75, 1]
      .map(
        (t) =>
          `[K]::SetCursorPos(${Math.round(x1 + (x2 - x1) * t)}, ${Math.round(y1 + (y2 - y1) * t)}) | Out-Null; Start-Sleep -Milliseconds 40`,
      )
      .join("; ");
    await ps(
      `[K]::SetCursorPos(${Math.round(x1)}, ${Math.round(y1)}) | Out-Null; Start-Sleep -Milliseconds 60; [K]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80; ${steps}; [K]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)`,
    );
  },
  async activate(app) {
    // The newest window of a running process with that name; else start the app by name (Start menu's App Paths).
    const out = await ps(`
$p = Get-Process -Name ${psStr(app)} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) { [K]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null; [K]::SetForegroundWindow($p.MainWindowHandle) | Out-Null; Write-Output "front" }
else { try { Start-Process ${psStr(app)}; Start-Sleep -Milliseconds 1500; Write-Output "started" } catch { Write-Output "none" } }`).catch(
      () => "none",
    );
    return /front|started/.test(out);
  },
  async foreground() {
    const out = await ps(`
$h = [K]::GetForegroundWindow(); $sb = New-Object System.Text.StringBuilder 512; [K]::GetWindowText($h, $sb, 512) | Out-Null
$p = 0; [K]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
$name = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName
Write-Output "$name"; Write-Output $sb.ToString()`);
    const [app = "", ...title] = out.split(/\r?\n/);
    return { app: app.trim(), title: title.join(" ").trim() };
  },
  async foregroundRect() {
    // Not the desktop or the taskbar (they are not windows the user means).
    const out = await ps(`
$h = [K]::GetForegroundWindow(); if ($h -eq [IntPtr]::Zero) { exit 0 }
$c = New-Object System.Text.StringBuilder 128; [K]::GetClassName($h, $c, 128) | Out-Null
if ($c.ToString() -match '^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd)$') { exit 0 }
$r = New-Object R4; [K]::GetWindowRect($h, [ref]$r) | Out-Null
Write-Output "$($r.L) $($r.T) $($r.R - $r.L) $($r.B - $r.T) $([int][K]::IsZoomed($h))"`);
    const rect = parseWindowRect(out);
    return rect ? { rect, maximized: out.trim().split(/\s+/).pop() === "1" } : undefined;
  },
  async placeForeground(r, maximize) {
    const [x, y, w, h] = [r.x, r.y, r.width, r.height].map((n) => Math.round(n));
    const out = await ps(`
$h = [K]::GetForegroundWindow(); if ($h -eq [IntPtr]::Zero) { Write-Output "none"; exit 0 }
[K]::ShowWindowAsync($h, 9) | Out-Null; Start-Sleep -Milliseconds 80
[K]::SetWindowPos($h, [IntPtr]::Zero, ${x}, ${y}, ${w}, ${h}, 0x0014) | Out-Null
${maximize ? "Start-Sleep -Milliseconds 80; [K]::ShowWindowAsync($h, 3) | Out-Null" : ""}
Write-Output "moved"`);
    return /moved/.test(out);
  },
  async cursor() {
    const out = await ps(`$p = New-Object P2; [K]::GetCursorPos([ref]$p) | Out-Null; Write-Output "$($p.X) $($p.Y)"`);
    const [x, y] = out.trim().split(/\s+/).map(Number);
    return Number.isFinite(x) && Number.isFinite(y) ? [x!, y!] : undefined;
  },
  async inputState() {
    const out = await ps(`$p = New-Object P2; [K]::GetCursorPos([ref]$p) | Out-Null; Write-Output "$($p.X) $($p.Y) $([K]::Idle())"`);
    const [x, y, idle] = out.trim().split(/\s+/).map(Number);
    return {
      ...(Number.isFinite(x) && Number.isFinite(y) ? { cursor: [x!, y!] as [number, number] } : {}),
      ...(Number.isFinite(idle) && idle! >= 0 ? { idleMs: idle! } : {}),
    };
  },
  async click(x, y, button, double) {
    const b = button === "right" ? "right" : "left";
    const press = [{ op: "button", button: b, down: true }, { op: "button", button: b, down: false }] as const;
    if (await inputHelper.send({ op: "move", x: round(x), y: round(y) })) {
      await new Promise((r) => setTimeout(r, 40));
      await inputHelper.send(...press);
      if (double) {
        await new Promise((r) => setTimeout(r, 90));
        await inputHelper.send(...press);
      }
      return;
    }
    const [down, up] = button === "right" ? [0x0008, 0x0010] : [0x0002, 0x0004];
    const once = `[K]::mouse_event(${down},0,0,0,[UIntPtr]::Zero); [K]::mouse_event(${up},0,0,0,[UIntPtr]::Zero)`;
    await ps(
      `[K]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null; Start-Sleep -Milliseconds 60; ${once}${double ? `; Start-Sleep -Milliseconds 90; ${once}` : ""}`,
    );
  },
  async move(x, y) {
    if (await inputHelper.send({ op: "move", x: round(x), y: round(y) })) return;
    await ps(
      `[K]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null`,
    );
  },
  async mouseDown() {
    if (!(await inputHelper.send({ op: "button", button: "left", down: true }))) await ps("[K]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)");
  },
  async mouseUp() {
    if (!(await inputHelper.send({ op: "button", button: "left", down: false }))) await ps("[K]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)");
  },
  async type(text) {
    await ps(
      `[System.Windows.Forms.SendKeys]::SendWait(${psStr(sendKeysText(text))})`,
    );
  },
  async key(combo) {
    // The Windows key (SendKeys cannot press it) and every combo with it go through the helper's real key events.
    const keys = /\b(win|windows|meta|super|cmd)\b/i.test(combo) ? comboKeys(combo) : undefined;
    if (keys && (await inputHelper.send(...comboCommands(keys)))) return;
    await ps(
      `[System.Windows.Forms.SendKeys]::SendWait(${psStr(sendKeysCombo(combo))})`,
    );
  },
  async scroll(x, y, amount) {
    if (await inputHelper.send({ op: "move", x: round(x), y: round(y) }, { op: "wheel", delta: round(-amount * 120) })) return;
    await ps(
      `[K]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null; [K]::mouse_event(0x0800,0,0,${Math.round(-amount * 120)},[UIntPtr]::Zero)`,
    );
  },
};

// ---------- macOS: screencapture + System Events (needs Accessibility and Screen Recording permission) ----------
const osa = (script: string) => run("osascript", ["-e", script]);
/**
 * @param combo - The whole combination, for the refusal.
 * @param parts - Its modifiers, lower case.
 * @returns The modifiers as AppleScript names them.
 * @throws For a modifier macOS has no name for here, such as `win`.
 */
export function macModifiers(combo: string, parts: readonly string[]): string[] {
  return parts
    .filter(Boolean)
    .map((m) =>
      m === "ctrl" || m === "control"
        ? "control down"
        : m === "cmd" || m === "command" || m === "meta"
          ? "command down"
          : m === "shift"
            ? "shift down"
            : m === "alt" || m === "option"
              ? "option down"
              : unknownModifier(combo, m),
    );
}

const mac: Backend = {
  async screenshot(maxWidth) {
    const file = join(tmpdir(), `kesher-shot-${randomUUID()}.png`);
    await cleanOnFail(file, run("screencapture", ["-x", "-C", file]));
    const info = await run("sips", [
      "-g",
      "pixelWidth",
      "-g",
      "pixelHeight",
      file,
    ]);
    const width = Number(/pixelWidth: (\d+)/.exec(info)?.[1] ?? 0);
    const height = Number(/pixelHeight: (\d+)/.exec(info)?.[1] ?? 0);
    const scale = width > maxWidth ? maxWidth / width : 1;
    if (scale < 1)
      await run("sips", ["--resampleWidth", String(maxWidth), file]);
    const png = await readFile(file);
    await rm(file, { force: true });
    // System Events uses points; Retina screenshots are in pixels (usually 2×).
    const points = Number(
      (
        await osa(
          'tell application "Finder" to get bounds of window of desktop',
        )
      ).split(",")[2] ?? width,
    );
    return {
      png,
      scale: scale * (points ? width / points : 1),
      width: Math.round(width * scale),
      height: Math.round(height * scale),
    };
  },
  async foreground() {
    const out = await osa(
      'tell application "System Events" to set p to first application process whose frontmost is true\ntell application "System Events" to return (name of p) & "\\n" & (name of front window of p)',
    ).catch(() => "");
    const [app = "", title = ""] = out.split("\n");
    return { app: app.trim(), title: title.trim() };
  },
  async foregroundRect() {
    const out = await osa(
      'tell application "System Events" to tell (first application process whose frontmost is true) to get {position, size} of front window',
    ).catch(() => "");
    const rect = parseWindowRect(out);
    return rect ? { rect, maximized: false } : undefined;
  },
  async placeForeground(r) {
    const [x, y, w, h] = [r.x, r.y, r.width, r.height].map((n) => Math.round(n));
    await osa(
      `tell application "System Events" to tell (first application process whose frontmost is true) to tell front window to set {position, size} to {{${x}, ${y}}, {${w}, ${h}}}`,
    );
    return true;
  },
  async click(x, y, button, double) {
    const what =
      button === "right" ? "right click" : double ? "double click" : "click";
    // `cliclick` is precise when installed; System Events otherwise.
    try {
      await run("cliclick", [
        `${button === "right" ? "rc" : double ? "dc" : "c"}:${Math.round(x)},${Math.round(y)}`,
      ]);
    } catch {
      await osa(
        `tell application "System Events" to ${what.replace("right click", "click")} at {${Math.round(x)}, ${Math.round(y)}}`,
      );
    }
  },
  async move(x, y) {
    await run("cliclick", [`m:${Math.round(x)},${Math.round(y)}`]).catch(
      () => undefined,
    );
  },
  async type(text) {
    await osa(
      `tell application "System Events" to keystroke ${JSON.stringify(text)}`,
    );
  },
  async key(combo) {
    const parts = combo
      .toLowerCase()
      .split("+")
      .map((p) => p.trim());
    const key = parts.pop() ?? "";
    const mods = macModifiers(combo, parts);
    const codes: Record<string, number> = {
      enter: 36,
      return: 36,
      tab: 48,
      space: 49,
      backspace: 51,
      delete: 117,
      esc: 53,
      escape: 53,
      left: 123,
      right: 124,
      down: 125,
      up: 126,
      home: 115,
      end: 119,
      pageup: 116,
      pagedown: 121,
    };
    const using = mods.length ? ` using {${mods.join(", ")}}` : "";
    await osa(
      codes[key] !== undefined
        ? `tell application "System Events" to key code ${codes[key]}${using}`
        : `tell application "System Events" to keystroke ${JSON.stringify(key)}${using}`,
    );
  },
  async activate(app) {
    return osa(`tell application ${JSON.stringify(app)} to activate`).then(
      () => true,
      () => false,
    );
  },
  async drag(x1, y1, x2, y2) {
    await run("cliclick", [
      `dd:${Math.round(x1)},${Math.round(y1)}`,
      `du:${Math.round(x2)},${Math.round(y2)}`,
    ]);
  },
  async scroll(x, y, amount) {
    await this.move(x, y);
    await osa(
      `tell application "System Events" to key code ${amount > 0 ? 121 : 116}`,
    );
  },
};

// Linux (X11) is in computer-linux.ts; made on first use.
let linux: Backend | undefined;

/** The full screen and input backend (the person's own remote control from the phone, remote-desktop.ts). */
export function screenControl(): Backend {
  return backend();
}

/** The screen backend for this platform (also used by the journal). */
export function screenBackend(): Pick<Backend, "screenshot" | "foreground"> {
  return backend();
}

function backend(): Backend {
  return process.platform === "win32"
    ? windows
    : process.platform === "darwin"
      ? mac
      : (linux ??= systemLinuxBackend(run));
}

/** One logged action. */
export interface ComputerAction {
  at: string;
  conversationId: string;
  action: string;
  app: string;
  ok: boolean;
  note?: string;
}

/** How long a press at a point waits for the name of the control under it (the first one also starts the worker). */
const POINT_NAME_MS = 3000;

/** Actions per conversation before the model must ask the user (reset by the user's next message or a pause). */
export const MAX_ACTIONS_PER_TURN = 15;

/**
 * A short eased cursor path (slow start, fast middle, slow end) so the move is visible and human-paced.
 * @param from - Where the cursor is.
 * @param to - Where it goes.
 * @param n - Number of waypoints (4-6); the last one is `to`.
 * @returns The waypoints, in screen pixels.
 */
export function easedPath(from: { x: number; y: number }, to: { x: number; y: number }, n = 5): Array<{ x: number; y: number }> {
  const count = Math.max(4, Math.min(6, Math.round(n)));
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    out.push({ x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e) });
  }
  return out;
}

/**
 * The backend with its input noted in a HumanInputWatch: where the agent leaves the cursor and when it typed, so the
 * person's own input can be told apart (human-yield.ts). The agent's own Esc is announced first and waits a moment, so
 * the desktop app lets go of its Esc stop key and the key reaches the app.
 *
 * @param be - The backend.
 * @param w - The watch.
 * @returns The same backend, noting its input.
 */
export function watchedBackend(be: Backend, w: HumanInputWatch): Backend {
  const out: Backend = Object.create(be) as Backend;
  out.click = async (x, y, button, double) => { await be.click(x, y, button, double); w.agentMoved(x, y); };
  out.move = async (x, y) => { await be.move(x, y); w.agentMoved(x, y); };
  out.scroll = async (x, y, amount) => { await be.scroll(x, y, amount); w.agentMoved(x, y); };
  out.type = async (text) => { await be.type(text); w.agentKeys(); };
  out.key = async (combo) => {
    if (hasEsc(combo)) {
      w.escComing();
      await new Promise((r) => setTimeout(r, ESC_PASS_LEAD_MS));
    }
    await be.key(combo);
    w.agentKeys();
  };
  if (be.drag) out.drag = async (x1, y1, x2, y2) => { await be.drag!(x1, y1, x2, y2); w.agentMoved(x2, y2); };
  if (be.mouseDown) out.mouseDown = async () => { await be.mouseDown!(); w.agentKeys(); };
  if (be.mouseUp) out.mouseUp = async () => { await be.mouseUp!(); w.agentKeys(); };
  return out;
}

/**
 * Why nothing is ever clicked or typed into the window in front, whatever the person allowed.
 *
 * @param fg - The window in front.
 * @param typing - Whether text or keys would go to it.
 * @returns The refusal, or undefined.
 */
export function windowRefusal(fg: Foreground, typing: boolean): string | undefined {
  const kind = appKind(fg.app);
  if (isSecureWindow(fg.app, fg.title))
    return `"${fg.title || fg.app}" is a Windows security or sign-in window. KesherAI never touches it: ask the user to answer it.`;
  if (isSystemSettings(fg.app, fg.title))
    return `${fg.app} ("${fg.title}") holds system or security settings. KesherAI never changes them: tell the user what to change.`;
  if (isOwnApp(fg.app))
    return "KesherAI itself is in front: the model never clicks or types in it (its approvals are the user's). Bring the app you work in to the front.";
  if (kind === "view-only")
    return `${fg.app} is a web browser: KesherAI only looks at browsers, it does not click or type in them. Use the web tools (web_fetch, web_search), or ask the user.`;
  if (typing && kind === "click-only")
    return `${fg.app} is a terminal or file manager: typing there is not allowed. Run commands with run_command (the user sees and approves them).`;
  if (typing && isSensitiveWindow(fg.title))
    return `The window "${fg.title}" looks like a password, sign-in or payment screen. KesherAI never types there: ask the user to do this part.`;
  return undefined;
}

/** Keeps per-conversation app approvals, the stop switch and the action log. */
export class ComputerControl {
  /** The agent's own input, to tell the person's apart (human-yield.ts): yield to them, and the Esc stop key. */
  readonly human = new HumanInputWatch();
  /** The model cursor's recent paths, for the desktop app to draw (cursor-trail.ts). */
  readonly trail = new CursorTrail();
  /** Per conversation: actions since the user's last message or a pause of 60 s or more. */
  private readonly steps = new Map<string, { n: number; at: number; x?: number; y?: number }>();
  private readonly allowed = new Map<string, Set<string>>();
  /** Per conversation: how the last screenshot maps to the desktop (scale, and where it starts). */
  private readonly scales = new Map<
    string,
    { scale: number; left: number; top: number; width: number; height: number }
  >();
  private readonly log: ComputerAction[] = [];
  private stoppedAt = 0;
  private lastActionAt = 0;
  /** When the person last wrote: a Stop before this no longer holds back kesherd's input. */
  private releasedAt = 0;
  /** The person took over while kesherd drove: its input waits for Continue. */
  private hostYielded = false;

  /**
   * The user wrote in a conversation: its count of actions in a row starts again.
   *
   * @param conversationId - The conversation.
   */
  userSpoke(conversationId: string): void {
    this.releasedAt = Date.now();
    const st = this.steps.get(conversationId);
    if (st) st.n = 0;
  }
  private lastApp = "";
  /** Windows UI Automation (undefined elsewhere): started on the first UIA call. */
  private readonly uia: UiaClient | undefined;
  /** The browser's Stop, shared: either Stop stops both. */
  private readonly peer: { stoppedAt(): number; stop(): void; paused?(): boolean } | undefined;
  /** Per conversation: UI Automation refs from its last computer_tree. */
  private readonly uiaRefs = new Map<string, Map<string, UiaRef>>();
  /** Per conversation: the app in front as last seen (for rules that must answer at once). */
  private readonly front = new Map<string, Foreground>();
  /** The local vision models for computer_find (Phase 6); set later by the server when it has them. */
  vision: (() => Grounding | undefined) | undefined;
  private monitors: (() => DisplayInfo[]) | undefined;

  /**
   * @param enabled - Whether the user turned computer control on.
   * @param onStop - Stops the conversations that used it.
   * @param be - Platform backend (tests pass a fake).
   * @param opts.uia - The UI Automation worker (default: PowerShell on Windows, none elsewhere; tests pass a fake).
   * @param opts.peer - The browser's Stop (its time, and how to press it), so one Stop ends both, and its Pause.
   * @param opts.vision - The local vision models (computer_find), when the app has them.
   */
  constructor(
    private readonly enabled: () => boolean,
    private readonly onStop: (conversationIds: string[]) => void,
    private readonly be: Backend = backend(),
    opts: { uia?: UiaClient | null; peer?: { stoppedAt(): number; stop(): void; paused?(): boolean }; vision?: () => Grounding | undefined; monitors?: () => DisplayInfo[] } = {},
  ) {
    this.vision = opts.vision;
    this.monitors = opts.monitors;
    this.uia =
      opts.uia === null
        ? undefined
        : (opts.uia ?? (process.platform === "win32" ? new UiaWorker(powershellWorker, { release: releaseHeld }) : undefined));
    this.peer = opts.peer;
    this.be = watchedBackend(be, this.human);
  }

  /** For the desktop app's Esc stop key: whether computer control acted in the last seconds, and whether its own Esc is coming. */
  escState(): { active: boolean; escPass: boolean } {
    // After a Stop, Esc goes back to the person at once (the Stop's own log line is not an action).
    const acted = Date.now() - this.lastActionAt < 15_000 && this.lastActionAt - this.stoppedAt > 1000;
    return { active: acted, escPass: this.human.escPass() };
  }

  /**
   * Esc on the desktop app: stops like Stop, unless it is the agent's own Esc (then it is ignored).
   *
   * @returns Whether it stopped.
   */
  escStop(): boolean {
    if (this.human.escPass()) return false;
    this.stop();
    return true;
  }

  /** The person gave the computer back (Continue): their next input counts again. */
  humanResume(): void {
    this.hostYielded = false;
    this.human.resume();
  }

  /**
   * Whether the person used the mouse or keyboard since the agent's last input (read now; false when it cannot tell).
   */
  async humanActive(): Promise<boolean> {
    if (!this.human.acting()) return false;
    const at = Date.now();
    const s: { cursor?: [number, number] | undefined; idleMs?: number | undefined } | undefined = this.be.inputState
      ? await this.be.inputState().catch(() => undefined)
      : { cursor: await this.be.cursor?.().catch(() => undefined) };
    return !!s && this.human.humanActive({ cursor: s.cursor, idleMs: s.idleMs, at });
  }

  /** @returns The screen, input and worker that kesherd's calls use (kesherd-computer.ts): the input is watched. */
  hostParts(): { backend: Backend; uia: UiaClient | undefined } {
    return { backend: this.be, uia: this.uia };
  }

  /** @returns Whether the person has the computer, for kesherd: once yes, until Continue. */
  async hostPersonActive(): Promise<boolean> {
    if (!this.hostYielded && (await this.humanActive())) this.hostYielded = true;
    return this.hostYielded;
  }

  /**
   * Why a call of kesherd's is refused now; the last check before it runs. Input is also refused after a Stop until
   * the person writes again (kesherd's chats are not stopped from here), and while the person has the computer.
   *
   * @param input - Whether it moves, clicks, types or changes something.
   * @returns The refusal, or undefined.
   */
  async hostRefusal(input: boolean): Promise<string | undefined> {
    if (input) await this.hostPersonActive();
    if (!this.enabled()) return "Computer control is off. The user can turn it on in Settings → Computer control.";
    const stopped = Math.max(this.stoppedAt, this.peer?.stoppedAt() ?? 0);
    if (stopped > 0 && (Date.now() - stopped < 10_000 || (input && stopped >= this.releasedAt)))
      return "The user pressed Stop. Do not continue controlling the computer; tell the user what you were doing.";
    if (this.peer?.paused?.()) return PAUSED_MESSAGE;
    if (input && this.hostYielded) return HUMAN_YIELD_REASON;
    return undefined;
  }

  /**
   * An input of kesherd's: logged, and counted as acting, so the desktop's Esc stops it.
   *
   * @param action - What, without the typed text.
   * @param app - The app in front, when it was read.
   * @param ok - Whether it worked; undefined when it is only starting.
   */
  hostActed(action: string, app: string, ok?: boolean): void {
    if (ok === undefined) this.lastActionAt = Date.now();
    else this.record({ conversationId: "-", action, app, ok });
  }

  /** @returns Whether it is on, whether it acted in the last 15 s, the app, and the last 30 actions. */
  status(): {
    enabled: boolean;
    active: boolean;
    app: string;
    log: ComputerAction[];
    uia: "none" | "idle" | "running";
  } {
    return {
      enabled: this.enabled(),
      active: Date.now() - this.lastActionAt < 15_000,
      app: this.lastApp,
      log: this.log.slice(-30),
      uia: !this.uia ? "none" : this.uia.running() ? "running" : "idle",
    };
  }

  /**
   * A picture of the screen for the user to watch (from the phone, say),
   * only while computer control is on.
   *
   * @param maxWidth - Width at most.
   * @returns PNG bytes.
   */
  async watch(maxWidth = 960): Promise<Buffer> {
    if (!this.enabled()) throw new Error("Computer control is off.");
    if (Date.now() - this.lastWatch < 400)
      return this.lastShot ?? (await this.be.screenshot(maxWidth)).png;
    this.lastWatch = Date.now();
    this.lastShot = (
      await this.be.screenshot(Math.min(1600, Math.max(320, maxWidth)))
    ).png;
    return this.lastShot;
  }

  /**
   * The app and window in front now (computer tasks check it before each step: UAC, allowed apps).
   *
   * @returns The process name and title; empty strings when it cannot be read.
   */
  async foregroundNow(): Promise<Foreground> {
    return this.be.foreground().catch(() => ({ app: "", title: "" }));
  }

  private lastWatch = 0;
  private lastShot?: Buffer;

  /**
   * Stops every conversation that controls the computer, ends the UI Automation worker, and refuses actions for 10
   * seconds.
   *
   * @param shared - Also press the browser's Stop (the default: one Stop for both). Turning the switch off does not.
   */
  stop(shared = true): void {
    this.stoppedAt = Date.now();
    this.uia?.kill("The user pressed Stop.");
    if (shared) this.peer?.stop();
    const ids = [
      ...new Set(
        this.log
          .filter((a) => Date.now() - Date.parse(a.at) < 10 * 60_000)
          .map((a) => a.conversationId),
      ),
    ];
    this.onStop(ids);
    this.record({
      conversationId: "-",
      action: "stop",
      app: "",
      ok: true,
      note: "Stopped by the user",
    });
  }

  /**
   * Allows a conversation to act in an app (after the user approved it).
   *
   * @param conversationId - Conversation.
   * @param app - Process name, e.g. `notepad`.
   */
  allow(conversationId: string, app: string): void {
    const set = this.allowed.get(conversationId) ?? new Set<string>();
    set.add(app.replace(/\.exe$/i, "").toLowerCase());
    this.allowed.set(conversationId, set);
  }

  private record(a: Omit<ComputerAction, "at">): void {
    this.log.push({ at: new Date().toISOString(), ...a });
    if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    this.lastActionAt = Date.now();
    if (a.app) this.lastApp = a.app;
  }

  private gate(conversationId: string): void {
    if (!this.enabled())
      throw new Error(
        "Computer control is off. The user can turn it on in Settings → Computer control.",
      );
    const peerAt = this.peer?.stoppedAt() ?? 0;
    if (Date.now() - Math.max(this.stoppedAt, peerAt) < 10_000) {
      // The browser's Stop counts too: end the worker as well.
      if (peerAt > this.stoppedAt) this.uia?.kill("The user pressed Stop.");
      throw new Error(
        "The user pressed Stop. Do not continue controlling the computer; tell the user what you were doing.",
      );
    }
    // The user's Pause (the phone's live view, the banner) holds the browser and the computer alike.
    if (this.peer?.paused?.())
      throw new Error(PAUSED_MESSAGE);
    if (!this.allowed.get(conversationId)?.size)
      throw new Error(
        "First ask the user which app you may use: call computer_use_app with its name.",
      );
  }

  /**
   * Checks the app in front before an action.
   *
   * @returns The app and what may be done there.
   * @throws Error if the app is not allowed for this conversation or the action is not allowed in it.
   */
  private async check(
    conversationId: string,
    need: "click" | "type",
  ): Promise<Foreground> {
    this.gate(conversationId);
    const fg = await this.be.foreground();
    this.front.set(conversationId, fg);
    const key = fg.app.replace(/\.exe$/i, "").toLowerCase();
    const refused = windowRefusal(fg, need === "type");
    if (refused) throw new Error(refused);
    if (!this.allowed.get(conversationId)?.has(key))
      throw new Error(
        `The app in front is ${fg.app || "unknown"} ("${fg.title}"), which the user has not allowed. Call computer_use_app for it, or bring an allowed app to the front.`,
      );
    return fg;
  }

  /**
   * The computer-control tools for one conversation.
   *
   * @param conversationId - Conversation.
   * @returns Tools; empty when computer control is off.
   */
  tools(conversationId: string): AgentTool[] {
    if (!this.enabled()) return [];
    const view = () =>
      this.scales.get(conversationId) ?? {
        scale: 1,
        left: 0,
        top: 0,
        width: 0,
        height: 0,
      };
    // Screenshot pixels → desktop pixels: undo the shrink, then add where the picture starts (other monitors).
    type CoordFormat = 'shot' | 'rel1000' | 'abs28';
    /** Screenshot point (in the given coordinate format) to a desktop point; throws when it is outside the picture. */
    const toScreenPoint = (x: unknown, y: unknown, format: CoordFormat = 'shot') => {
      const X = Number(x), Y = Number(y);
      if (!Number.isFinite(X) || !Number.isFinite(Y))
        throw new Error("Give x and y in screenshot pixels (from the last computer_screenshot).");
      const v = view();
      if (!v.width || !v.height) return { x: Math.round(X), y: Math.round(Y) };

      let xShot = X, yShot = Y;
      if (format === 'rel1000') {
        xShot = (X / 1000) * v.width;
        yShot = (Y / 1000) * v.height;
      } else if (format === 'abs28') {
        xShot = X * v.scale;
        yShot = Y * v.scale;
      }

      // A point outside the picture is an error the model can fix, not a click at the edge (clamping hid wrong coordinates).
      if (xShot < 0 || yShot < 0 || xShot > v.width || yShot > v.height)
        throw new Error(`(${X},${Y}) is outside the last screenshot (${v.width}×${v.height}).`);
      let xDesk = xShot / v.scale + v.left;
      let yDesk = yShot / v.scale + v.top;

      const vWidth = v.left + v.width / v.scale;
      const vHeight = v.top + v.height / v.scale;
      xDesk = Math.max(v.left, Math.min(vWidth, xDesk));
      yDesk = Math.max(v.top, Math.min(vHeight, yDesk));

      return { x: Math.round(xDesk), y: Math.round(yDesk) };
    };
    const toScreen = (x: unknown, y: unknown) => toScreenPoint(x, y, 'shot');
    const pt = (input: Record<string, unknown>, format: CoordFormat = 'shot') => toScreenPoint(input.x, input.y, format);
    const shoot = async () => {
      const shot = await this.be.screenshot(1280);
      this.scales.set(conversationId, {
        scale: shot.scale,
        left: shot.left ?? 0,
        top: shot.top ?? 0,
        width: shot.width,
        height: shot.height,
      });
      const fg = await this.be
        .foreground()
        .catch(() => ({ app: "", title: "" }));
      if (fg.app) this.front.set(conversationId, fg);
      return { shot, fg };
    };
    let inBatch = false;
    const act = async (
      name: string,
      need: "click" | "type",
      input: Record<string, unknown>,
      fn: () => Promise<void>,
      describe: string,
      to?: { x: number; y: number },
      /** A drag: where it lets go (`to` is then where it presses). */
      drop?: { x: number; y: number },
    ) => {
      let fg: Foreground = { app: "", title: "" };
      try {
        fg = await this.check(conversationId, need);
        // A batch step names no control, so every click, key and drag re-reads the window in front: a sign-in, payment
        // or final-step (confirm, delete, buy…) window stops the batch here (only ever stricter than a single call).
        if (inBatch && name !== "scroll" && !(name === "key" && need === "click") && (isSensitiveTitle(fg.title) || isFinalTitle(fg.title)))
          throw new Error(
            `The window "${fg.title}" looks like a sign-in, payment or final-step (confirm, delete, buy, submit) screen. A batch never clicks or presses keys there: ask the user to do this part, or use single computer_click steps.`,
          );
        const now = Date.now();
        const st = this.steps.get(conversationId) ?? { n: 0, at: now };
        if (now - st.at > 60_000) st.n = 0;
        if (st.n >= MAX_ACTIONS_PER_TURN) {
          st.n = 0;
          st.at = now;
          this.steps.set(conversationId, st);
          throw new Error(
            `${MAX_ACTIONS_PER_TURN} actions in a row: stop and ask the user whether to continue. / בוצעו ${MAX_ACTIONS_PER_TURN} פעולות ברצף: עצור ושאל את המשתמש אם להמשיך.`,
          );
        }
        st.n++;
        st.at = now;
        this.steps.set(conversationId, st);
        if (to) {
          const cur = (await this.be.cursor?.().catch(() => undefined)) ?? (st.x === undefined ? undefined : [st.x, st.y!] as [number, number]);
          if (cur) {
            const way = easedPath({ x: cur[0], y: cur[1] }, to);
            for (const w of way) {
              await this.be.move(w.x, w.y);
              await new Promise((r) => setTimeout(r, 16));
            }
            this.trail.add("move", [{ x: cur[0], y: cur[1] }, ...way]);
          }
          st.x = to.x;
          st.y = to.y;
        }
        await fn();
        if (to && drop) {
          this.trail.add("drag", [to, drop]);
          st.x = drop.x;
          st.y = drop.y;
        }
        this.record({
          conversationId,
          action: describe,
          app: fg.app,
          ok: true,
        });
        await new Promise((r) => setTimeout(r, 350));
        return {
          output: `Done: ${describe} in ${fg.app}. Take a screenshot to see the result.`,
        };
      } catch (err) {
        this.record({
          conversationId,
          action: describe,
          app: fg.app,
          ok: false,
          note: (err as Error).message,
        });
        throw err;
      }
    };
    const xy = {
      x: {
        type: "integer",
        description: "From the left, in screenshot pixels.",
      },
      y: {
        type: "integer",
        description: "From the top, in screenshot pixels.",
      },
    };
    const list: AgentTool[] = [
      {
        risk: "exec",
        spec: {
          name: "computer_use_app",
          description:
            "Ask the user to let you see the screen and control one app (by its name, e.g. Notepad, Excel, Unity, Blender). Needed once per app per conversation before clicking or typing. Browsers can only be looked at; terminals and file managers only clicked.",
          inputSchema: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description:
                  "The app's name or process name, e.g. notepad, excel, unity.",
              },
              why: {
                type: "string",
                description:
                  "One sentence for the user: what you will do there.",
              },
            },
            required: ["app"],
          },
        },
        preview: async (input) =>
          `Let the model see your screen and control ${String(input.app)}.${input.why ? `\n${String(input.why)}` : ""}\n\nStop at any time with the Stop button or Ctrl+Alt+Esc. It never types passwords or payment details.`,
        run: async (input) => {
          const app = String(input.app ?? "").trim();
          if (!app) throw new Error("Name the app.");
          if (isOwnApp(app)) throw new Error("KesherAI itself cannot be controlled (its approvals are the user's).");
          this.allow(conversationId, app);
          this.record({
            conversationId,
            action: `allowed ${app}`,
            app,
            ok: true,
          });
          return {
            output: `The user allowed ${app}. Bring it to the front if needed (it must be the active window), take a screenshot, then act.`,
          };
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_screenshot",
          description:
            "See the screen now. Returns a picture; coordinates in it are what click/scroll/move use.",
          inputSchema: { type: "object", properties: {} },
        },
        run: async () => {
          this.gate(conversationId);
          const { shot, fg } = await shoot();
          this.record({
            conversationId,
            action: "screenshot",
            app: fg.app,
            ok: true,
          });
          return {
            output: `Screenshot ${shot.width}×${shot.height}. In front: ${fg.app} "${fg.title}" (${appKind(fg.app)}).`,
            images: [
              { mimeType: "image/png", data: shot.png.toString("base64") },
            ],
          };
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_click",
          description: "Click at a point of the last screenshot.",
          inputSchema: {
            type: "object",
            properties: {
              ...xy,
              button: { type: "string", enum: ["left", "right"] },
              double: { type: "boolean" },
            },
            required: ["x", "y"],
          },
        },
        run: async (input) => {
          const p = pt(input);
          return act(
            "click",
            "click",
            input,
            () =>
              this.be.click(
                p.x,
                p.y,
                input.button === "right" ? "right" : "left",
                input.double === true,
              ),
            `${input.double ? "double-" : ""}${input.button === "right" ? "right-" : ""}click at ${input.x},${input.y}`,
            p,
          );
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_type",
          description: "Type text into the focused field of the app in front.",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
        },
        run: async (input) => {
          const text = String(input.text ?? "");
          return act(
            "type",
            "type",
            input,
            () => this.be.type(text),
            `typed ${text.length} characters`,
          );
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_key",
          description:
            "Press a key or shortcut, e.g. enter, tab, esc, ctrl+s, ctrl+shift+n, alt+tab.",
          inputSchema: {
            type: "object",
            properties: { keys: { type: "string" } },
            required: ["keys"],
          },
        },
        // Deleting files (Shift+Delete, Delete in a file manager) is asked every time.
        askFirst: (input) =>
          deletesFiles(
            String(input.keys ?? ""),
            this.front.get(conversationId)?.app ?? "",
          )
            ? "These keys delete files, so they are asked every time."
            : undefined,
        run: async (input) => {
          const keys = String(input.keys ?? "");
          // Shortcuts are typing as far as safety goes (they can paste, save, run).
          return act(
            "key",
            /^(up|down|left|right|tab|esc|escape|pageup|pagedown|home|end)$/i.test(
              keys,
            )
              ? "click"
              : "type",
            input,
            () => this.be.key(keys),
            `pressed ${keys}`,
          );
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_scroll",
          description:
            "Scroll at a point: positive amount = down, negative = up (in notches).",
          inputSchema: {
            type: "object",
            properties: { ...xy, amount: { type: "integer" } },
            required: ["x", "y", "amount"],
          },
        },
        run: async (input) => {
          const p = pt(input);
          return act(
            "scroll",
            "click",
            input,
            () => this.be.scroll(p.x, p.y, Number(input.amount ?? 3)),
            `scrolled ${input.amount} at ${input.x},${input.y}`,
          );
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_open_app",
          description:
            "Bring an app the user already allowed (computer_use_app) to the front, starting it if it is not running. Use it instead of clicking the taskbar or alt+tab.",
          inputSchema: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description:
                  "The allowed app's process name, e.g. notepad, Unity.",
              },
            },
            required: ["app"],
          },
        },
        run: async (input) => {
          this.gate(conversationId);
          const app = String(input.app ?? "")
            .trim()
            .replace(/\.exe$/i, "");
          if (!/^[A-Za-z0-9 ._-]{1,60}$/.test(app))
            throw new Error(
              "Give the app's name (letters, digits, spaces, . _ -).",
            );
          if (!this.allowed.get(conversationId)?.has(app.toLowerCase()))
            throw new Error(
              `${app} is not allowed yet: call computer_use_app for it first.`,
            );
          if (appKind(app) === "view-only")
            throw new Error(
              `${app} is a web browser: use the browser tools for websites.`,
            );
          if (!this.be.activate)
            throw new Error(
              "Bringing apps to the front is not supported on this computer: ask the user to.",
            );
          const ok = await this.be.activate(app);
          this.record({ conversationId, action: `opened ${app}`, app, ok });
          return {
            output: ok
              ? `${app} is in front (or starting). Take a screenshot.`
              : `Could not find or start ${app}. Ask the user to open it.`,
          };
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_zoom",
          description:
            "See a part of the last screenshot larger, for small text or icons. x, y, width, height are in screenshot pixels. Coordinates for clicking stay those of the full screenshot.",
          inputSchema: {
            type: "object",
            properties: {
              ...xy,
              width: { type: "integer" },
              height: { type: "integer" },
            },
            required: ["x", "y", "width", "height"],
          },
        },
        run: async (input) => {
          this.gate(conversationId);
          if (!this.be.zoom)
            throw new Error(
              "Zoom is not supported on this computer; take a screenshot instead.",
            );
          const a = toScreen(input.x, input.y);
          const v = view();
          const w = Math.max(8, Number(input.width) / v.scale),
            h = Math.max(8, Number(input.height) / v.scale);
          if (!Number.isFinite(w) || !Number.isFinite(h))
            throw new Error("Give width and height.");
          const z = await this.be.zoom(a.x, a.y, w, h, 1280);
          this.record({
            conversationId,
            action: `zoom ${input.x},${input.y} ${input.width}×${input.height}`,
            app: "",
            ok: true,
          });
          return {
            output: `Zoomed ${input.width}×${input.height} at ${input.x},${input.y} → ${z.width}×${z.height}.`,
            images: [{ mimeType: "image/png", data: z.png.toString("base64") }],
          };
        },
      },
      {
        risk: "read",
        spec: {
          name: "computer_batch",
          description:
            "Do several actions in a row, then get ONE screenshot at the end: fewer steps and tokens than one tool call per action. Use it when you can predict the steps (e.g. click a field, type, press enter). Each action is checked like the single tools; it stops at the first one that fails. Actions: {action:'click',x,y,button?,double?}, {action:'type',text}, {action:'key',keys}, {action:'scroll',x,y,amount}, {action:'drag',x,y,to_x,to_y}, {action:'wait',seconds}.",
          inputSchema: {
            type: "object",
            properties: {
              actions: {
                type: "array",
                items: { type: "object" },
                maxItems: 20,
              },
            },
            required: ["actions"],
          },
        },
        run: async (input) => {
          const list = Array.isArray(input.actions)
            ? (input.actions as Array<Record<string, unknown>>).slice(0, 20)
            : [];
          if (!list.length) throw new Error("Give the actions.");
          const done: string[] = [];
          let failed = "";
          inBatch = true;
          for (const a of list) {
            try {
              const kind = String(a.action ?? "");
              if (kind === "click") {
                const p = pt(a);
                await act(
                  "click",
                  "click",
                  a,
                  () =>
                    this.be.click(
                      p.x,
                      p.y,
                      a.button === "right" ? "right" : "left",
                      a.double === true,
                    ),
                  `${a.double ? "double-" : ""}click at ${a.x},${a.y}`,
                  p,
                );
              } else if (kind === "type") {
                const text = String(a.text ?? "");
                await act(
                  "type",
                  "type",
                  a,
                  () => this.be.type(text),
                  `typed ${text.length} characters`,
                );
              } else if (kind === "key") {
                const keys = String(a.keys ?? "");
                await act(
                  "key",
                  /^(up|down|left|right|tab|esc|escape|pageup|pagedown|home|end)$/i.test(
                    keys,
                  )
                    ? "click"
                    : "type",
                  a,
                  () => this.be.key(keys),
                  `pressed ${keys}`,
                );
              } else if (kind === "scroll") {
                const p = pt(a);
                await act(
                  "scroll",
                  "click",
                  a,
                  () => this.be.scroll(p.x, p.y, Number(a.amount ?? 3)),
                  `scrolled ${a.amount} at ${a.x},${a.y}`,
                );
              } else if (kind === "drag") {
                const p = pt(a),
                  q = toScreen(a.to_x, a.to_y);
                if (!this.be.drag)
                  throw new Error(
                    "Dragging is not supported on this computer.",
                  );
                await act(
                  "drag",
                  "type",
                  a,
                  () => this.be.drag!(p.x, p.y, q.x, q.y),
                  `dragged ${a.x},${a.y} → ${a.to_x},${a.to_y}`,
                  p,
                  q,
                );
              } else if (kind === "wait") {
                this.gate(conversationId);
                await new Promise((r) =>
                  setTimeout(
                    r,
                    Math.min(Math.max(Number(a.seconds) || 1, 0.1), 10) * 1000,
                  ),
                );
              } else throw new Error(`Unknown action "${kind}".`);
              done.push(kind);
            } catch (err) {
              failed = `Action ${done.length + 1} (${String(a.action)}) failed: ${(err as Error).message}`;
              break;
            }
          }
          inBatch = false;
          if (/pressed Stop|is off/.test(failed))
            return {
              output: `${done.length} of ${list.length} actions done. ${failed}`,
              isError: true,
            };
          const { shot, fg } = await shoot();
          return {
            output: `${done.length} of ${list.length} actions done.${failed ? ` ${failed}` : ""} Screenshot ${shot.width}×${shot.height}. In front: ${fg.app} "${fg.title}".`,
            isError: !!failed,
            images: [
              { mimeType: "image/png", data: shot.png.toString("base64") },
            ],
          };
        },
      },
    ];
    const uia = this.uia;
    if (uia) {
      const refs = this.uiaRefs.get(conversationId) ?? new Map<string, UiaRef>();
      this.uiaRefs.set(conversationId, refs);
      list.push(
        ...uiaTools({
          conversationId,
          uia,
          gate: () => this.gate(conversationId),
          check: (need) => this.check(conversationId, need),
          allows: (app) => !!this.allowed.get(conversationId)?.has(app.replace(/\.exe$/i, "").toLowerCase()),
          record: (action, app, ok, note) => this.record({ conversationId, action, app, ok, ...(note ? { note } : {}) }),
          toScreen,
          toShot: (x, y) => {
            const v = view();
            return v.width ? { x: (x - v.left) * v.scale, y: (y - v.top) * v.scale } : undefined;
          },
          refs,
          lastFront: () => this.front.get(conversationId),
          ...(this.be.zoom ? { zoom: this.be.zoom.bind(this.be) } : {}),
        }),
      );
    }
    // computer_find (Phase 6): the window's controls first, then the local vision model on a screenshot.
    const zoomFn = this.be.zoom?.bind(this.be);
    list.push(
      computerFindTool({
        gate: () => this.gate(conversationId),
        shoot: async () => (await shoot()).shot,
        ...(uia
          ? {
              treeMatch: async (query: string, signal?: AbortSignal) => {
                const r = await uia.call<{ window: UiaWindow; nodes: UiaNode[] }>("tree", { scope: conversationId.slice(0, 64), depth: 10, max: 400 }, { ...(signal ? { signal } : {}), timeoutMs: 25_000 });
                // Only an app the user allowed, never a sign-in or UAC window (computer_tree's rule).
                if (!this.allowed.get(conversationId)?.has(r.window.app.replace(/\.exe$/i, "").toLowerCase()) || isSecureWindow(r.window.app, r.window.title)) return undefined;
                const n = bestNameMatch(query, r.nodes.filter((x) => x.rect && x.rect[2] > 1 && x.rect[3] > 1 && !x.offscreen));
                if (!n?.rect) return undefined;
                await shoot();
                const v = view();
                const refs = this.uiaRefs.get(conversationId) ?? new Map<string, UiaRef>();
                this.uiaRefs.set(conversationId, refs);
                refs.set(n.ref, { node: n, window: r.window });
                const cx = n.rect[0] + n.rect[2] / 2, cy = n.rect[1] + n.rect[3] / 2;
                return { x: Math.round((cx - v.left) * v.scale), y: Math.round((cy - v.top) * v.scale), label: `${n.type} "${n.name.slice(0, 80)}"`, ref: n.ref };
              },
            }
          : {}),
        ...(zoomFn
          ? {
              around: async (x: number, y: number) => {
                const p = toScreen(x, y);
                return (await zoomFn(Math.max(0, p.x - 120), Math.max(0, p.y - 75), 240, 150, 320)).png;
              },
            }
          : {}),
        record: (action, ok, note) => this.record({ conversationId, action, app: this.front.get(conversationId)?.app ?? "", ok, ...(note ? { note } : {}) }),
        vision: () => this.vision?.(),
      }),
    );
    // Where each call acts, for safety v2's gate and approval card v2: the app, its window, the control and its picture.
    const refsOf = this.uiaRefs.get(conversationId);
    const where = async (tool: string, input: Record<string, unknown>) => {
      const fg = this.front.get(conversationId);
      const appKey = (name: string) => name.replace(/\.exe$/i, "").toLowerCase();
      const allows = (name: string) => !!this.allowed.get(conversationId)?.has(appKey(name));
      // The control: by its ref, or (a press at a point) what is under that point now, so "Pay" pressed by its place
      // is known like "Pay" pressed by its ref. Only in an app the user allowed; no answer in time: no name.
      const presses = (tool === "computer_click" && input.button !== "right") || (tool === "computer_mouse" && (input.action === "down" || input.action === "triple_click"));
      const under = presses && uia
        ? await (async () => {
            this.gate(conversationId);
            const at = uia.call<{ node?: Pick<UiaNode, "type" | "name"> | null; window?: UiaWindow }>("at", toScreen(input.x, input.y)).catch(() => undefined);
            // A short wait here, not a time limit of the call: that would end the worker, and with it the model's refs.
            const wait = new AbortController();
            const hit = await Promise.race([at, sleep(POINT_NAME_MS, undefined, { signal: wait.signal }).catch(() => undefined)]);
            wait.abort();
            return hit?.node?.name && hit.window && allows(hit.window.app) ? { node: hit.node, window: hit.window } : undefined;
          })().catch(() => undefined)
        : undefined;
      const ref = input.ref !== undefined ? refsOf?.get(String(input.ref).trim()) : undefined;
      const r = ref ?? under;
      const app = (typeof input.app === "string" && input.app.trim() ? input.app.trim() : r?.window.app ?? fg?.app ?? "").replace(/\.exe$/i, "");
      // A batch runs many steps after one gate check: read the window in front now, not the one seen last time, so a
      // sign-in or payment window pauses the whole batch.
      const live = Array.isArray(input.actions) ? await this.be.foreground().catch(() => undefined) : undefined;
      const startApp = appKey(r?.window.app ?? live?.app ?? fg?.app ?? "");
      const rect = ref?.node.rect;
      const zoom = this.be.zoom?.bind(this.be);
      return {
        ...(app ? { app } : {}),
        ...(r ? { window: r.window.title } : live?.title ? { window: live.title } : fg?.title ? { window: fg.title } : {}),
        ...(r ? { target: `${r.node.type} "${r.node.name.slice(0, 80)}"` } : {}),
        // Which monitor the window in front is on (the take-over card names it); only with 2+ monitors.
        monitor: async () => {
          const list = this.monitors?.() ?? [];
          const fgr = list.length > 1 ? await this.be.foregroundRect?.().catch(() => undefined) : undefined;
          if (!fgr) return undefined;
          return monitorOfWindow(list, fgr.rect)?.index;
        },
        // The title counts only while the same app is in front: the user opening KesherAI to read the card (or any
        // other app) is not "the window moved on".
        peek: async () => {
          const now = await this.be.foreground().catch(() => undefined);
          return now && appKey(now.app) === startApp ? now.title : undefined;
        },
        // The button itself, for a final step that keeps the window's title. Its own scope: the model's refs stay.
        ...(r && uia && r.node.name
          ? { present: async () => (await uia.call<{ met: boolean }>("wait", { scope: "takeover-watch", window: r.window.handle, name: r.node.name, type: r.node.type, gone: false, timeoutMs: 100 }, { timeoutMs: 10_000 })).met }
          : {}),
        // The person took the mouse or keyboard during the run: the gate yields to them (human-yield.ts).
        human: () => this.humanActive(),
        humanResume: () => this.human.resume(),
        granted: !!app && allows(app),
        ...(typeof input.text === "string" ? { typedChars: input.text.length } : typeof input.value === "string" ? { typedChars: input.value.length } : {}),
        // A little around the control, at most 320 px wide: only made when a card is shown.
        ...(rect && zoom && rect[2] > 2 && rect[3] > 2
          ? { crop: async () => (await zoom(Math.max(0, rect[0] - 8), Math.max(0, rect[1] - 8), rect[2] + 16, rect[3] + 16, 320)).png }
          : // A click at a point (computer_find's answer, a screenshot point): the area around it, so the card shows what is hit.
            !ref && zoom && typeof input.x === "number" && typeof input.y === "number"
            ? { crop: async () => { const p = toScreen(input.x, input.y); return (await zoom(Math.max(0, p.x - 120), Math.max(0, p.y - 75), 240, 150, 320)).png; } }
            : {}),
      };
    };
    return list.map((t) => withControlInfo(t, (input) => where(t.spec.name, input)));
  }
}
