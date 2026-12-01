/**
 * One long-lived Windows input helper for the phone's remote control (remote-desktop.ts): a PowerShell process that
 * compiles a tiny C# class (user32: SetCursorPos, mouse_event, keybd_event) ONCE and then reads one command per line
 * from stdin. A cursor move is then a line written to a pipe (microseconds) instead of a new PowerShell process
 * (150-300 ms), so hover and drags follow the finger, the Windows key works and a drag is live (button down, moves,
 * button up).
 *
 * The protocol is whole numbers and fixed words only (see {@link helperLine}); nothing the phone sends is ever put into
 * the script text. The helper dies with KesherAI (its stdin closes). Where it cannot start, `send` returns false and
 * the caller uses the one-shot PowerShell path as before.
 */
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { UiaTransport } from "./uia-worker.js";

/** One command to the helper. */
export type HelperCmd =
  | { op: "move"; x: number; y: number }
  | { op: "button"; button: "left" | "right"; down: boolean }
  | { op: "wheel"; delta: number }
  | { op: "key"; vk: number; down: boolean };

/**
 * The line for one command: fixed words and integers only (anything else throws), so no text from outside reaches the
 * script.
 *
 * @param c - The command.
 * @returns The line, without its newline.
 */
export function helperLine(c: HelperCmd): string {
  const n = (v: number, lo: number, hi: number) => {
    if (!Number.isFinite(v)) throw new Error("Not a number.");
    return String(Math.max(lo, Math.min(hi, Math.round(v))));
  };
  switch (c.op) {
    case "move":
      return `move ${n(c.x, -100_000, 100_000)} ${n(c.y, -100_000, 100_000)}`;
    case "button":
      return `${c.down ? "down" : "up"} ${c.button === "right" ? "r" : "l"}`;
    case "wheel":
      return `wheel ${n(c.delta, -12_000, 12_000)}`;
    case "key":
      return `key ${n(c.vk, 1, 254)} ${c.down ? "d" : "u"}`;
  }
}

const NAMED: Record<string, number> = {
  backspace: 0x08, tab: 0x09, enter: 0x0d, return: 0x0d, esc: 0x1b, escape: 0x1b, space: 0x20,
  pageup: 0x21, pagedown: 0x22, end: 0x23, home: 0x24, left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  insert: 0x2d, delete: 0x2e, del: 0x2e,
};
const MODS: Record<string, number> = { ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, windows: 0x5b, meta: 0x5b, super: 0x5b, cmd: 0x5b };

/**
 * A key combo as virtual-key codes (modifiers first, the key last), or undefined for a name it does not know.
 *
 * @param combo - e.g. `win+left`, `ctrl+shift+t`, `win`.
 */
export function comboKeys(combo: string): number[] | undefined {
  const parts = combo.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  const keys: number[] = [];
  for (const [i, p] of parts.entries()) {
    const last = i === parts.length - 1;
    const vk = MODS[p] ?? (last ? NAMED[p] ?? (/^f([1-9]|1[0-2])$/.test(p) ? 0x6f + Number(p.slice(1)) : /^[a-z0-9]$/.test(p) ? p.toUpperCase().charCodeAt(0) : undefined) : undefined);
    if (vk === undefined) return undefined;
    keys.push(vk);
  }
  return keys;
}

/**
 * The commands that press a combo: modifiers down in order, the key down and up, the modifiers up in reverse.
 *
 * @param keys - From {@link comboKeys}.
 */
export function comboCommands(keys: readonly number[]): HelperCmd[] {
  const last = keys[keys.length - 1]!;
  const mods = keys.slice(0, -1);
  return [...mods.map((vk) => ({ op: "key", vk, down: true }) as const), { op: "key", vk: last, down: true }, { op: "key", vk: last, down: false }, ...[...mods].reverse().map((vk) => ({ op: "key", vk, down: false }) as const)];
}

/** The helper's script: compiled once, then one command per stdin line. */
export const HELPER_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class H {
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int awareness);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint fl, UIntPtr e);
}
'@
[H]::SetProcessDpiAwareness(2) | Out-Null
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($null -ne ($l = [Console]::In.ReadLine())) {
  $p = $l.Split(' ')
  try {
    switch ($p[0]) {
      'move' { [H]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null }
      'down' { [H]::mouse_event($(if ($p[1] -eq 'r') { 8 } else { 2 }), 0, 0, 0, [UIntPtr]::Zero) }
      'up' { [H]::mouse_event($(if ($p[1] -eq 'r') { 16 } else { 4 }), 0, 0, 0, [UIntPtr]::Zero) }
      'wheel' { [H]::mouse_event(0x800, 0, 0, [int]$p[1], [UIntPtr]::Zero) }
      'key' {
        $vk = [int]$p[1]
        $fl = 0
        if (($vk -ge 0x21 -and $vk -le 0x28) -or $vk -eq 0x2D -or $vk -eq 0x2E -or $vk -eq 0x5B) { $fl = 1 }
        if ($p[2] -eq 'u') { $fl = $fl -bor 2 }
        [H]::keybd_event([byte]$vk, 0, $fl, [UIntPtr]::Zero)
      }
    }
  } catch { }
}
`;

/** Starts the helper process (Windows PowerShell with {@link HELPER_SCRIPT}). */
export function powershellInputHelper(): UiaTransport {
  const file = join(tmpdir(), `kesher-input-${randomUUID()}.ps1`);
  writeFileSync(file, HELPER_SCRIPT, { encoding: "utf8", mode: 0o600 });
  const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-2000);
  });
  const cleanup = () => rmSync(file, { force: true });
  const lines = createInterface({ input: child.stdout });
  child.stdin.on("error", () => undefined);
  return {
    write: (line) => void child.stdin.write(line),
    onLine: (fn) => void lines.on("line", (l) => (cleanup(), fn(l))),
    onExit: (fn) => {
      child.once("error", (e) => (cleanup(), fn(null, e.message)));
      child.once("exit", (code) => (cleanup(), fn(code, stderr)));
    },
    kill: () => (child.kill(), cleanup()),
  };
}

/**
 * The helper as the Windows backend uses it: started on the first command, started again if it ends, and given up
 * on for good if it cannot start (a compile error, no PowerShell) so the caller falls back.
 */
export class InputHelper {
  private proc: { t: UiaTransport; ready: Promise<boolean> } | undefined;
  private broken = false;

  /** @param spawnHelper - Starts one helper process (a fake in tests). */
  constructor(private readonly spawnHelper: () => UiaTransport = powershellInputHelper) {}

  private start(): { t: UiaTransport; ready: Promise<boolean> } {
    if (this.proc) return this.proc;
    const t = this.spawnHelper();
    let ok = false;
    const ready = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 10_000);
      t.onLine((l) => {
        if (l.trim() === "ready" && !ok) {
          ok = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
      t.onExit(() => {
        clearTimeout(timer);
        if (this.proc?.t === t) this.proc = undefined;
        // Ended before it was ready: it cannot start here.
        if (!ok) this.broken = true;
        resolve(false);
      });
    });
    this.proc = { t, ready };
    return this.proc;
  }

  /**
   * Sends commands in order.
   *
   * @returns False when the helper is not available (nothing was sent); the caller uses its other way.
   */
  async send(...cmds: HelperCmd[]): Promise<boolean> {
    if (this.broken) return false;
    const p = this.start();
    if (!(await p.ready)) {
      this.broken = true;
      p.t.kill();
      return false;
    }
    p.t.write(`${cmds.map(helperLine).join("\n")}\n`);
    return true;
  }

  /** Ends the helper (it starts again on the next command). */
  close(): void {
    this.proc?.t.kill();
    this.proc = undefined;
  }
}
