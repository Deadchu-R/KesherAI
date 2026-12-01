/**
 * The tray icon and its menu. No dependency and no second runtime: Windows' own PowerShell shows a NotifyIcon, and the
 * Companion talks to it in lines of JSON (menu and notices in, clicks out). The menu itself ({@link trayMenu}) is
 * plain data, so it is tested without a screen. If the tray cannot start, the Companion still runs (API and watchdog).
 * Later (task in WORK_LIST 0a): a native tray (Rust `tray-icon`) replaces the PowerShell part, the menu stays.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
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

/** The icon's colour: green (running and answering), amber (running, not answering or low space), grey (closed). */
export type TrayState = "ok" | "warn" | "off";

const gb = (b?: number) => (b === undefined ? "?" : `${(b / 1024 ** 3).toFixed(0)} GB`);

/**
 * Builds the menu and icon state from the status.
 *
 * @param s - The current status.
 * @returns The icon state, the tooltip (at most 60 characters: Windows cuts longer ones) and the items.
 */
export function trayMenu(s: CompanionStatus): { state: TrayState; tooltip: string; items: TrayItem[] } {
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
  menu(s: CompanionStatus): void;
  balloon(title: string, text: string): void;
  close(): void;
}

/**
 * Starts the tray (Windows only).
 *
 * @param folder - A folder in KesherAI's data folder for the script file.
 * @param onClick - Called with the id of the clicked item.
 * @returns The tray, or undefined when this is not Windows or PowerShell did not start.
 */
export async function startTray(folder: string, onClick: (id: string) => void): Promise<Tray | undefined> {
  if (process.platform !== "win32") return undefined;
  await mkdir(folder, { recursive: true });
  const script = join(folder, "tray.ps1");
  // UTF-8 with a mark, so PowerShell 5 reads the Hebrew correctly.
  await writeFile(script, `\uFEFF${TRAY_SCRIPT}`, "utf8");
  let child: ChildProcess;
  try {
    child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-STA", "-ExecutionPolicy", "Bypass", "-File", script], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  } catch {
    return undefined;
  }
  let dead = false;
  child.on("error", () => (dead = true));
  child.on("exit", () => (dead = true));
  child.stdin?.on("error", () => (dead = true));
  let buf = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith("click:")) onClick(line.slice(6));
    }
  });
  const write = (o: unknown) => {
    if (!dead) child.stdin?.write(`${JSON.stringify(o)}\n`);
  };
  return {
    menu: (s) => write({ type: "menu", ...trayMenu(s) }),
    balloon: (title, text) => write({ type: "balloon", title, text }),
    close: () => {
      write({ type: "exit" });
      setTimeout(() => child.kill(), 1000).unref();
    },
  };
}
