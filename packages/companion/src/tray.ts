/**
 * The tray icon and its menu. No dependency and no second runtime: Windows' own PowerShell shows a NotifyIcon, and the
 * Companion talks to it in lines of JSON (menu and notices in, clicks out). The menu itself ({@link trayMenu}) is
 * plain data, so it is tested without a screen. If the tray cannot start, the Companion still runs (API and watchdog).
 *
 * Two trays speak that same protocol: the native one (`kesher-tray.exe`, Rust `tray-icon`, source in `../native`, a few
 * MB of memory instead of a .NET runtime, plus the quick-chat hotkey Ctrl+Alt+K) and the PowerShell one below, used when
 * the native file is missing, will not start or finds no tray ({@link pickTray}). `KESHER_TRAY=powershell` forces the
 * fallback. The native file is copied to the data folder before it runs, so a KesherAI update never finds it locked.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CompanionStatus } from "./types.js";

/** One menu line. `id` is what comes back on a click; no id means a label only. */
export interface TrayItem {
  id?: string;
  /** Hebrew and English together: `he · en` (the tray has no room for two lines). */
  label: string;
  disabled?: boolean;
  separator?: boolean;
}

/** The native tray's file name, next to the Companion's own files. */
export const NATIVE_TRAY_FILE = "kesher-tray.exe";
/** The quick-chat hotkey the native tray registers. */
export const QUICK_CHAT_HOTKEY = "Ctrl+Alt+K";

/** The icon's colour: green (running and answering), amber (running, not answering or low space), grey (closed). */
export type TrayState = "ok" | "warn" | "off";

const gb = (b?: number) => (b === undefined ? "?" : `${(b / 1024 ** 3).toFixed(0)} GB`);

/**
 * Builds the menu and icon state from the status.
 *
 * @param s - The current status.
 * @param opts - `hotkey`: the quick-chat hotkey to show next to its item (only when the tray registered it).
 * @returns The icon state, the tooltip (at most 60 characters: Windows cuts longer ones) and the items.
 */
export function trayMenu(s: CompanionStatus, opts: { hotkey?: string } = {}): { state: TrayState; tooltip: string; items: TrayItem[] } {
  const up = s.app.running;
  const answering = s.app.apiAnswering;
  const state: TrayState = !up ? "off" : answering && !s.disk.lowForUpdate ? "ok" : "warn";
  const head = !up ? "KesherAI סגור · closed" : answering ? `KesherAI רץ · running${s.app.version ? ` ${s.app.version}` : ""}` : "KesherAI לא עונה · not answering";
  const items: TrayItem[] = [
    { label: head, disabled: true },
    { label: `C: ${gb(s.disk.freeBytes)} ${"פנויים · free"}${s.disk.lowForUpdate ? " ⚠" : ""}`, disabled: true },
    ...(s.update.available ? [{ label: `עדכון זמין · update ${s.update.latest ?? ""}`.trim(), disabled: true }] : []),
    { separator: true, label: "" },
    { id: "open", label: "פתח את KesherAI · Open KesherAI" },
    { id: "restart", label: "הפעל מחדש · Restart", disabled: !up },
    { id: "stop", label: "סגור · Stop", disabled: !up },
    { id: "repair", label: "תקן · Repair" },
    { id: "update", label: "התקן עדכון · Install update", disabled: s.update.phase === "downloading" || s.update.phase === "installing" },
    { separator: true, label: "" },
    { id: "quick-chat", label: `צ'אט מהיר · Quick chat${opts.hotkey ? ` (${opts.hotkey})` : ""}` },
    { id: "status", label: "מצב מלא · Full status" },
    { id: s.autostart ? "autostart-off" : "autostart-on", label: `${s.autostart ? "✓ " : ""}התחל עם Windows · Start with Windows` },
    { id: "quit", label: "סגור את ה-Companion · Quit Companion" },
  ];
  return { state, tooltip: head.slice(0, 60), items };
}

/** The PowerShell that shows the icon. It reads one JSON line at a time from its input. */
export const TRAY_SCRIPT = String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::InputEncoding = [Text.Encoding]::UTF8
$ni = New-Object System.Windows.Forms.NotifyIcon
$ni.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.RightToLeft = 'Yes'
$ni.ContextMenuStrip = $menu
$queue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
function Make-Icon($color) {
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($color))), 1, 1, 14, 14)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{ ok = (Make-Icon '#2e9e5b'); warn = (Make-Icon '#e0a030'); off = (Make-Icon '#8a8f98') }
$ni.Icon = $icons['off']
$ni.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { [Console]::Out.WriteLine('click:status'); [Console]::Out.Flush() } })
# A second thread reads the input (a blocking read in the window's thread would freeze the icon).
$rs = [runspacefactory]::CreateRunspace(); $rs.Open(); $rs.SessionStateProxy.SetVariable('queue', $queue)
$ps = [powershell]::Create(); $ps.Runspace = $rs
[void]$ps.AddScript({ while ($true) { $l = [Console]::In.ReadLine(); if ($null -eq $l) { $queue.Enqueue('{"type":"exit"}'); break }; $queue.Enqueue($l) } })
[void]$ps.BeginInvoke()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 300
$timer.add_Tick({
  $line = $null
  while ($queue.TryDequeue([ref]$line)) {
    $m = $line | ConvertFrom-Json
    if ($m.type -eq 'exit') { $ni.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }
    if ($m.type -eq 'menu') {
      $ni.Icon = $icons[$m.state]
      $ni.Text = $m.tooltip
      $menu.Items.Clear()
      foreach ($i in $m.items) {
        if ($i.separator) { [void]$menu.Items.Add('-'); continue }
        $it = New-Object System.Windows.Forms.ToolStripMenuItem $i.label
        $it.Enabled = -not $i.disabled
        if ($i.id) { $id = $i.id; $it.add_Click({ [Console]::Out.WriteLine('click:' + $this.Tag); [Console]::Out.Flush() }.GetNewClosure()); $it.Tag = $i.id }
        [void]$menu.Items.Add($it)
      }
    }
    if ($m.type -eq 'balloon') { $ni.ShowBalloonTip(8000, $m.title, $m.text, 'Info') }
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
`;

/** A running tray: send it the menu and notices; it calls back on a click. */
export interface Tray {
  /** Which tray runs: the native one or the PowerShell fallback. */
  kind: "native" | "powershell";
  menu(s: CompanionStatus): void;
  balloon(title: string, text: string): void;
  close(): void;
}

/** Which tray to start. */
export type TrayChoice = { kind: "native"; bin: string } | { kind: "powershell" } | undefined;

/**
 * Picks the tray: the first native file that exists, else the PowerShell one; none off Windows (the native tray could
 * run on macOS and Linux too, the process finder works there now, autostart works there too, the installer is still Windows-only).
 *
 * @param o - `platform` (process.platform), `candidates` (native file paths, in order), `exists` (a file check) and
 *   `force` (the KESHER_TRAY setting: `powershell` skips the native tray).
 */
export async function pickTray(o: { platform: string; candidates: string[]; exists: (p: string) => Promise<boolean>; force?: string }): Promise<TrayChoice> {
  if (o.platform !== "win32") return undefined;
  if (o.force !== "powershell") {
    for (const bin of o.candidates) if (await o.exists(bin)) return { kind: "native", bin };
  }
  return { kind: "powershell" };
}

/** Handles the tray's output lines: `click:<id>` goes to `onClick`, `info:<what>` to `onInfo`, anything else is ignored. */
export function lineReader(onClick: (id: string) => void, onInfo: (what: string) => void = () => undefined): (chunk: string) => void {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    if (buf.length > 64 * 1024) buf = buf.slice(-1024);
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith("click:")) onClick(line.slice(6));
      else if (line.startsWith("info:")) onInfo(line.slice(5));
    }
  };
}

/** A started tray process, before it is known to stay up. */
interface Running {
  child: ChildProcess;
  /** Resolves true when it ended (or said it found no tray), false when it is still up after `ms`. */
  failedWithin(ms: number): Promise<boolean>;
  write(o: unknown): void;
  hotkey(): boolean;
}

function run(cmd: string, args: string[], onClick: (id: string) => void): Running | undefined {
  let child: ChildProcess;
  try {
    child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  } catch {
    return undefined;
  }
  let dead = false;
  let hotkey = false;
  let failed: () => void = () => undefined;
  const fail = () => {
    dead = true;
    failed();
  };
  child.on("error", fail);
  child.on("exit", fail);
  child.stdin?.on("error", fail);
  child.stdout?.setEncoding("utf8");
  child.stdout?.on(
    "data",
    lineReader(onClick, (what) => {
      if (what === "hotkey-on") hotkey = true;
      if (what === "tray-failed") fail();
    }),
  );
  return {
    child,
    failedWithin: (ms) =>
      dead
        ? Promise.resolve(true)
        : new Promise((resolve) => {
            const t = setTimeout(() => resolve(false), ms);
            failed = () => {
              clearTimeout(t);
              resolve(true);
            };
          }),
    write: (o) => {
      if (!dead) child.stdin?.write(`${JSON.stringify(o)}\n`);
    },
    hotkey: () => hotkey,
  };
}

function asTray(kind: Tray["kind"], r: Running): Tray {
  return {
    kind,
    menu: (s) => r.write({ type: "menu", ...trayMenu(s, r.hotkey() ? { hotkey: QUICK_CHAT_HOTKEY } : {}) }),
    balloon: (title, text) => r.write({ type: "balloon", title, text }),
    close: () => {
      r.write({ type: "exit" });
      setTimeout(() => r.child.kill(), 1000).unref();
    },
  };
}

/** Copies the native tray to `folder` when it is missing or differs in size or time there, and returns the copy. */
async function nativeCopy(bin: string, folder: string): Promise<string> {
  const dest = join(folder, NATIVE_TRAY_FILE);
  const [a, b] = await Promise.all([stat(bin), stat(dest).catch(() => undefined)]);
  if (!b || a.size !== b.size || a.mtimeMs > b.mtimeMs) await copyFile(bin, dest);
  return dest;
}

/**
 * Starts the tray (Windows only): the native one when its file is there and it stays up, else the PowerShell one.
 *
 * @param folder - A folder in KesherAI's data folder for the script and the native tray's copy.
 * @param onClick - Called with the id of the clicked item (`quick-chat` also for the hotkey).
 * @param nativeCandidates - Where the native tray may be, in order.
 * @returns The tray, or undefined when this is not Windows or no tray started.
 */
export async function startTray(folder: string, onClick: (id: string) => void, nativeCandidates: string[] = []): Promise<Tray | undefined> {
  const choice = await pickTray({
    platform: process.platform,
    candidates: nativeCandidates,
    exists: async (p) => (await stat(p).catch(() => undefined))?.isFile() === true,
    force: process.env.KESHER_TRAY,
  });
  if (!choice) return undefined;
  await mkdir(folder, { recursive: true });
  if (choice.kind === "native") {
    const bin = await nativeCopy(choice.bin, folder).catch(() => undefined);
    const r = bin ? run(bin, [], onClick) : undefined;
    // Up for 3 seconds with an icon: keep it. Otherwise fall back (a click in those seconds still works).
    if (r && !(await r.failedWithin(3000))) return asTray("native", r);
    r?.child.kill();
  }
  const script = join(folder, "tray.ps1");
  // UTF-8 with a mark, so PowerShell 5 reads the Hebrew correctly.
  await writeFile(script, `\uFEFF${TRAY_SCRIPT}`, "utf8");
  const r = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-STA", "-ExecutionPolicy", "Bypass", "-File", script], onClick);
  return r ? asTray("powershell", r) : undefined;
}
