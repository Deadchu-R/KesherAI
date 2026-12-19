/**
 * The owner taking over a computer task on this PC (r-20261219-39, Freefall's "Esc twice stops, your own mouse or keyboard
 * pauses"): while a task runs, a small PowerShell child with a Windows low-level keyboard and mouse hook reports two
 * kinds of event on its output: `esc` (the Esc key) and `input` (any other key, a click, a wheel or a mouse move). It
 * never reports which key: no key codes, no text, nothing kept. Events the task itself made (keybd_event, mouse_event,
 * SendKeys: flagged as injected by Windows) are skipped, so the task does not pause itself. No new dependency: the
 * hook is C# compiled by PowerShell's Add-Type. Windows only; elsewhere it does nothing.
 */
import { spawn, type ChildProcess } from "node:child_process";

/** The hook script: prints `ready`, then one `esc` per real Esc press and at most two `input` lines a second. */
export const HOOK_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class KesherTakeOver {
  delegate IntPtr Proc(int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Proc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint a, uint b);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string n);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x; public int y; }
  static Proc kb = KeyHook, ms = MouseHook;
  static long lastInput = 0;
  static void Say(string s) { Console.WriteLine(s); Console.Out.Flush(); }
  static void Input() {
    long now = Stopwatch.GetTimestamp() / (Stopwatch.Frequency / 1000);
    if (now - lastInput < 500) return;
    lastInput = now;
    Say("input");
  }
  static IntPtr KeyHook(int code, IntPtr w, IntPtr l) {
    // WM_KEYDOWN or WM_SYSKEYDOWN, not injected (LLKHF_INJECTED = 0x10).
    if (code >= 0 && (w.ToInt32() == 0x100 || w.ToInt32() == 0x104) && (Marshal.ReadInt32(l, 8) & 0x10) == 0) {
      if (Marshal.ReadInt32(l, 0) == 0x1B) Say("esc"); else Input();
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }
  static IntPtr MouseHook(int code, IntPtr w, IntPtr l) {
    // Not injected (LLMHF_INJECTED = 0x01); flags sit after the point (8 bytes) and mouseData (4 bytes).
    if (code >= 0 && (Marshal.ReadInt32(l, 12) & 0x01) == 0) Input();
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }
  public static void Run() {
    IntPtr mod = GetModuleHandle(null);
    SetWindowsHookEx(13, kb, mod, 0);
    SetWindowsHookEx(14, ms, mod, 0);
    Say("ready");
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
  }
}
'@
[KesherTakeOver]::Run()
`;

/**
 * Reads the hook's output lines into events (anything else is ignored).
 *
 * @param chunk - Text from the child's output.
 * @param emit - Called with each event.
 */
export function readHookLines(chunk: string, emit: (kind: "esc" | "input") => void): void {
  for (const line of chunk.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "esc" || t === "input") emit(t);
  }
}

/** Starts and stops the hook child while a computer task runs. */
export class UserInputWatch {
  private child?: ChildProcess;

  /**
   * @param onEvent - Gets each event (computer tasks' `takeOverEvent`).
   * @param platform - The OS (tests).
   * @param start - Starts the child (tests pass a fake).
   */
  constructor(
    private readonly onEvent: (kind: "esc" | "input") => void,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly start: () => ChildProcess = () =>
      spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", HOOK_SCRIPT], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }),
  ) {}

  /**
   * Turns the watch on (a task started) or off (it ended).
   *
   * @param on - Whether a task runs.
   */
  set(on: boolean): void {
    if (!on) {
      this.child?.kill();
      this.child = undefined;
      return;
    }
    if (this.child || this.platform !== "win32") return;
    try {
      const c = this.start();
      this.child = c;
      // A hook must never outlive KesherAI (a Windows child is not ended with its parent).
      const end = () => c.kill();
      process.once("exit", end);
      c.on("exit", () => process.off("exit", end));
      c.stdout?.setEncoding("utf8");
      c.stdout?.on("data", (d: string) => readHookLines(d, this.onEvent));
      c.on("exit", () => {
        if (this.child === c) this.child = undefined;
      });
      c.on("error", () => {
        if (this.child === c) this.child = undefined;
      });
    } catch {
      this.child = undefined;
    }
  }

  /** Whether the hook child runs now. */
  get running(): boolean {
    return !!this.child;
  }
}
