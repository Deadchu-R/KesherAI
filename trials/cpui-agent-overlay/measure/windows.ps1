# Checks the agent status window on a throwaway Windows runner, old (Electron) against new (CPUI), with Electron
# running in both: memory of the whole process tree, window flags, real mouse clicks, focus, capture protection,
# screenshots, Hebrew typing with the Windows Hebrew layout and mouse selection in the probe window.
param([string]$Electron, [string]$Exe, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public struct RECT { public int Left, Top, Right, Bottom; }
public struct POINT { public int X, Y; }
[StructLayout(LayoutKind.Explicit, Size = 40)]
public struct INPUT {
  [FieldOffset(0)] public uint type;
  [FieldOffset(8)] public ushort vk;
  [FieldOffset(10)] public ushort scan;
  [FieldOffset(12)] public uint flags;
}
public static class Win {
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, int param, IntPtr v, uint ini);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtrW(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, IntPtr extra);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadKeyboardLayoutW(string id, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  public static List<IntPtr> Visible(int[] pids) {
    var found = new List<IntPtr>();
    EnumWindows((h, p) => {
      uint owner; GetWindowThreadProcessId(h, out owner);
      if (Array.IndexOf(pids, (int)owner) >= 0 && IsWindowVisible(h)) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Title(IntPtr h) { var s = new StringBuilder(200); GetWindowTextW(h, s, 200); return s.ToString(); }
  static void Send(ushort vk, ushort scan, uint flags) {
    var i = new INPUT[] { new INPUT { type = 1, vk = vk, scan = scan, flags = flags } };
    if (SendInput(1, i, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("SendInput failed");
  }
  public static void Type(string s) { foreach (char c in s) { Send(0, c, 4); Send(0, c, 6); Thread.Sleep(40); } }
  // Physical key positions: the active keyboard layout turns them into characters, as a keyboard does.
  public static void Keys(ushort[] scans) { foreach (var s in scans) { Send(0, s, 8); Thread.Sleep(20); Send(0, s, 10); Thread.Sleep(60); } }
}
'@
[Win]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
New-Item -ItemType Directory -Force $Out | Out-Null
$app = Join-Path $PSScriptRoot 'app.mjs'
# Every line is written at once, so a run that stops still reports what it measured and where it stopped.
function Say($s) { Add-Content "$Out/measurements.txt" $s -Encoding utf8; Write-Host $s }
trap { Say "ERROR line=$($_.InvocationInfo.ScriptLineNumber) $($_.Exception.Message)"; break }
Say "exe_bytes=$((Get-Item $Exe).Length)"

function Start-App($state, $name, $shot) {
  $env:NUI1_STATE = $state
  $env:NUI1_SHOT = $shot
  $env:KESHER_CPUI_OVERLAY = $(if ($state -eq 'new') { $Exe } else { $null })
  $log = "$Out/app-$name.txt"
  $p = Start-Process $Electron -ArgumentList "`"$app`"" -PassThru -RedirectStandardOutput $log -RedirectStandardError "$Out/err-$name.txt"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Select-String -Path $log -Pattern '^up' -Quiet)) {
    if ($p.HasExited -or $sw.ElapsedMilliseconds -gt 60000) { Get-Content "$Out/err-$name.txt" | Select-Object -Last 20; throw "app did not start ($name)" }
    Start-Sleep -Milliseconds 200
  }
  Start-Sleep -Seconds 8
  @{ p = $p; log = $log }
}

function Get-Tree($root) {
  $all = Get-CimInstance Win32_Process
  $ids = @($root)
  for ($i = 0; $i -lt $ids.Count; $i++) {
    $ids += @($all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId)
  }
  [int[]]$ids
}

function Measure-Tree($root) {
  $ids = Get-Tree $root
  $procs = Get-Process -Id $ids -ErrorAction SilentlyContinue
  $perf = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess })
  $own = @($procs | Where-Object ProcessName -eq 'cpui-agent-overlay' | ForEach-Object Id)
  $ownPrivate = ($perf | Where-Object { $own -contains $_.IDProcess } | Measure-Object WorkingSetPrivate -Sum).Sum
  "processes=$($procs.Count) working_set=$(($procs | Measure-Object WorkingSet64 -Sum).Sum) private_working_set=$(($perf | Measure-Object WorkingSetPrivate -Sum).Sum) private_bytes=$(($procs | Measure-Object PrivateMemorySize64 -Sum).Sum) cpui_private_working_set=$([long]$ownPrivate)"
}

function Stop-App($a) {
  # Only the processes this script started.
  Get-Tree $a.p.Id | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3
}

# The status window: the only narrow visible window of the tree.
function Find-Overlay($a) {
  foreach ($h in [Win]::Visible((Get-Tree $a.p.Id))) {
    $r = New-Object RECT; [Win]::GetWindowRect($h, [ref]$r) | Out-Null
    $w = $r.Right - $r.Left
    if ($w -gt 20 -and $w -le 560 -and ($r.Bottom - $r.Top) -lt 320) { return @{ h = $h; r = $r } }
  }
  throw "no status window"
}

function Describe($o) {
  $ex = [Win]::GetWindowLongPtrW($o.h, -20).ToInt64()
  $a = [uint32]0; $got = [Win]::GetWindowDisplayAffinity($o.h, [ref]$a)
  "rect=$($o.r.Left),$($o.r.Top),$($o.r.Right - $o.r.Left)x$($o.r.Bottom - $o.r.Top) topmost=$([bool]($ex -band 0x8)) toolwindow=$([bool]($ex -band 0x80)) noactivate=$([bool]($ex -band 0x8000000)) clickthrough=$([bool]($ex -band 0x20)) affinity=$(if ($got) { '0x{0:X}' -f $a } else { 'unreadable' }) dpi=$([Win]::GetDpiForWindow($o.h))"
}

function Grab($r) {
  $bmp = New-Object Drawing.Bitmap ($r.Right - $r.Left), ($r.Bottom - $r.Top)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
  $g.Dispose()
  $bmp
}

function Click($x, $y) {
  [Win]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Seconds 1
  [Win]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 60
  [Win]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Seconds 1
}

# Memory: three runs each, Electron running in all three states.
foreach ($run in 1..3) {
  foreach ($state in 'base', 'old', 'new') {
    $a = Start-App $state "$state$run" ''
    Say "mem run=$run state=$state $(Measure-Tree $a.p.Id)"
    Stop-App $a
  }
}

# Window flags, clicks and focus, through the real switch.
$shots = [ordered]@{}
foreach ($state in 'old', 'new') {
  [Win]::SetCursorPos(5, 5) | Out-Null
  $a = Start-App $state "click-$state" ''
  $o = Find-Overlay $a
  Say "flags state=$state mouse=away $(Describe $o)"
  $shots["protected-$state"] = Grab $o.r
  $s = [Win]::GetDpiForWindow($o.h) / 96.0
  $before = [Win]::GetForegroundWindow()
  $w = $o.r.Right - $o.r.Left
  # The old page is left to right (Stop on the right, minimize at the far right); the new one is mirrored.
  $stopX = if ($state -eq 'new') { $o.r.Left + [int](45 * $s) } else { $o.r.Right - [int](45 * $s) }
  Click $stopX ($o.r.Top + [int](47 * $s))
  Say "click state=$state stop_pressed=$([bool](Select-String -Path $a.log -Pattern '^press stop task a' -Quiet)) foreground_unchanged=$([Win]::GetForegroundWindow() -eq $before)"
  Say "flags state=$state mouse=over $(Describe (Find-Overlay $a))"
  $minX = if ($state -eq 'new') { $o.r.Left + [int](22 * $s) } else { $o.r.Right - [int](22 * $s) }
  Click $minX ($o.r.Top + [int](19 * $s))
  [Win]::SetCursorPos(5, 5) | Out-Null
  Start-Sleep -Seconds 3
  $d = Find-Overlay $a
  Say "minimize state=$state saved=$([bool](Select-String -Path $a.log -Pattern '^press min true' -Quiet)) dot=$($d.r.Right - $d.r.Left)x$($d.r.Bottom - $d.r.Top) card_was_width=$w"
  Click ([int](($d.r.Left + $d.r.Right) / 2)) ([int](($d.r.Top + $d.r.Bottom) / 2))
  $c = Find-Overlay $a
  Say "open state=$state card_again=$(($c.r.Right - $c.r.Left) -eq $w)"
  Stop-App $a
}

# Screenshots: the old window with its protection lifted, the new one started directly with --capturable.
function Shot-Cards($tag) {
  [Win]::SetCursorPos(5, 5) | Out-Null
  $a = Start-App 'old' "shot-old-$tag" '1'
  $o = Find-Overlay $a
  $script:shots["old-$tag"] = Grab $o.r
  $r = $o.r
  Stop-App $a
  $si = New-Object Diagnostics.ProcessStartInfo $Exe
  $si.Arguments = '--capturable'; $si.UseShellExecute = $false
  $si.RedirectStandardInput = $true; $si.RedirectStandardOutput = $true
  $si.StandardInputEncoding = New-Object Text.UTF8Encoding $false
  # The same rows as app.mjs, so the two screenshots compare.
  $f = @('frame', 'full', $r.Left, $r.Top, ($r.Right - $r.Left), ($r.Bottom - $r.Top), 0, '5 סוכנים פועלים על המחשב', 2, 3,
    'task', 'a', 'תיקון כפתור השמירה בהגדרות', 'המודל המקומי', '1:02:17',
    'task', 'b', 'Fix the flaky updater test on Windows', 'Claude Code', '12:49',
    'task', 'c', 'לפתוח את Blender 4.2 ולייצא 3 קבצים…', 'Antigravity', '3:13') -join "`t"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = [Diagnostics.Process]::Start($si)
  $p.StandardInput.WriteLine($f); $p.StandardInput.Flush()
  $ready = $p.StandardOutput.ReadLine()
  Say "launch tag=$tag first=$ready after_ms=$($sw.ElapsedMilliseconds)"
  Start-Sleep -Seconds 2
  $p.StandardInput.WriteLine($f); $p.StandardInput.Flush()
  Start-Sleep -Seconds 2
  $h = [Win]::Visible([int[]]@($p.Id)) | Select-Object -First 1
  $n = New-Object RECT; [Win]::GetWindowRect($h, [ref]$n) | Out-Null
  Say "shot tag=$tag $(Describe @{ h = $h; r = $n })"
  $script:shots["new-$tag"] = Grab $n
  $p.StandardInput.Close()
  Say "stdin_closed tag=$tag exited=$($p.WaitForExit(5000))"
}
Shot-Cards '100'

# The probe window: Hebrew from the Windows Hebrew layout, mixed text, and selection with the mouse.
$hebrew = [Win]::LoadKeyboardLayoutW('0000040D', 1)
$p = Start-Process $Exe -ArgumentList '--probe' -PassThru -RedirectStandardOutput "$Out/probe.txt"
Start-Sleep -Seconds 4
$h = [Win]::Visible([int[]]@($p.Id)) | Where-Object { [Win]::Title($_) -eq 'KesherAI probe' } | Select-Object -First 1
[Win]::SetForegroundWindow($h) | Out-Null
$s = [Win]::GetDpiForWindow($h) / 96.0
$at = New-Object POINT; [Win]::ClientToScreen($h, [ref]$at) | Out-Null
$fieldY = $at.Y + [int](58 * $s)
Click ($at.X + [int](200 * $s)) $fieldY
[Win]::PostMessageW($h, 0x50, [IntPtr]::Zero, $hebrew) | Out-Null
Start-Sleep -Seconds 1
$pid_ = 0; $thread = [Win]::GetWindowThreadProcessId($h, [ref]$pid_)
Say ("probe layout=0x{0:X} foreground={1}" -f ([Win]::GetKeyboardLayout($thread).ToInt64() -band 0xFFFF), ([Win]::GetForegroundWindow() -eq $h))
function Last-Text { $l = Get-Content "$Out/probe.txt" -Encoding utf8 | Where-Object { $_ -like "text`t*" } | Select-Object -Last 1; if ($l) { $l.Substring(5) } else { '' } }
function Codes($t) { ($t.ToCharArray() | ForEach-Object { '{0:X4}' -f [int]$_ }) -join ' ' }
# Keys A, K, U, O: on the Hebrew layout they give shin, lamed, vav, final mem.
[Win]::Keys([uint16[]](0x1E, 0x25, 0x16, 0x18))
Start-Sleep -Seconds 1
Say "probe layout_typed=$(Codes (Last-Text)) expected=05E9 05DC 05D5 05DD"
[Win]::Type(" Windows 11 (85 GB)")
Start-Sleep -Seconds 1
Say "probe mixed_chars=$((Last-Text).Length) expected=23"
$shots['probe-typed'] = Grab ([RECT]@{ Left = $at.X; Top = $at.Y; Right = $at.X + [int](420 * $s); Bottom = $at.Y + [int](90 * $s) })
# Drag across the whole field, then type one letter: it must replace everything.
[Win]::SetCursorPos($at.X + [int](20 * $s), $fieldY) | Out-Null
Start-Sleep -Milliseconds 300
[Win]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
foreach ($x in 100, 200, 300, 404) { Start-Sleep -Milliseconds 100; [Win]::SetCursorPos($at.X + [int]($x * $s), $fieldY) | Out-Null }
Start-Sleep -Milliseconds 100
[Win]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Seconds 1
$shots['probe-selected'] = Grab ([RECT]@{ Left = $at.X; Top = $at.Y; Right = $at.X + [int](420 * $s); Bottom = $at.Y + [int](90 * $s) })
[Win]::Keys([uint16[]](0x14))
Start-Sleep -Seconds 1
Say "probe after_drag_and_one_key=$(Codes (Last-Text)) expected=05D0"
# The same drag over Hebrew alone: empty the field, type again, drag across it, one key.
[Win]::Keys([uint16[]](@(0x4F) + @(0x0E) * 40))
[Win]::Keys([uint16[]](0x1E, 0x25, 0x16, 0x18, 0x39, 0x1E, 0x25, 0x16, 0x18))
Start-Sleep -Seconds 1
Say "probe hebrew_only=$(Codes (Last-Text))"
[Win]::SetCursorPos($at.X + [int](20 * $s), $fieldY) | Out-Null
Start-Sleep -Milliseconds 600
[Win]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
foreach ($x in 100, 200, 300, 404) { Start-Sleep -Milliseconds 100; [Win]::SetCursorPos($at.X + [int]($x * $s), $fieldY) | Out-Null }
Start-Sleep -Milliseconds 100
[Win]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Seconds 1
[Win]::Keys([uint16[]](0x14))
Start-Sleep -Seconds 1
Say "probe hebrew_only_after_drag_and_one_key=$(Codes (Last-Text)) expected=05D0"
Stop-Process -Id $p.Id

# 150%: two steps above 100%. The runner's screen may allow less; the dpi in the lines says what it took.
# A 1024x768 runner screen stops at 125%, so ask for a larger one first.
try { Set-DisplayResolution -Width 1920 -Height 1080 -Force | Out-Null; Start-Sleep -Seconds 5 } catch { Say "resolution_not_changed=$($_.Exception.Message)" }
$set = [Win]::SystemParametersInfo(0x009F, 2, [IntPtr]::Zero, 1)
Say "scale150_call=$set screen=$([Windows.Forms.Screen]::PrimaryScreen.Bounds.Size)"
Start-Sleep -Seconds 5
Shot-Cards 'scaled'
[Win]::SystemParametersInfo(0x009F, 0, [IntPtr]::Zero, 1) | Out-Null

# Small sheets, each within for the run notices.
function Save-Sheet($names, $file) {
  $bitmaps = @($names | ForEach-Object { $script:shots[$_] })
  $w = ($bitmaps | Measure-Object Width -Maximum).Maximum
  $h = ($bitmaps | ForEach-Object { $_.Height + 22 } | Measure-Object -Sum).Sum
  $sheet = New-Object Drawing.Bitmap ([int]$w), ([int]$h)
  $g = [Drawing.Graphics]::FromImage($sheet)
  $g.Clear([Drawing.Color]::Gray)
  $font = New-Object Drawing.Font 'Segoe UI', 10
  $y = 0
  for ($i = 0; $i -lt $names.Count; $i++) {
    $g.DrawString($names[$i], $font, [Drawing.Brushes]::White, 4, $y + 2)
    $g.DrawImageUnscaled($bitmaps[$i], 0, $y + 22)
    $y += $bitmaps[$i].Height + 22
  }
  $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
  foreach ($q in 92, 85, 75, 65, 50, 35) {
    $ep = New-Object Drawing.Imaging.EncoderParameters 1
    $ep.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), ([long]$q)
    $sheet.Save("$Out/$file.jpg", $codec, $ep)
    if ((Get-Item "$Out/$file.jpg").Length -le 44000) { break }
  }
}
Save-Sheet @('old-100', 'new-100') 'sheet1'
Save-Sheet @('old-scaled', 'new-scaled') 'sheet2'
Save-Sheet @('protected-old', 'protected-new') 'sheet3'
Save-Sheet @('probe-typed', 'probe-selected') 'sheet4'
