# Measures one trial window on a throwaway Windows runner: launch time, memory of the whole process tree,
# screenshots at start, after typing Hebrew, with a selection, and at 150% scaling if the runner takes it.
param([string]$Exe, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public struct RECT { public int Left, Top, Right, Bottom; }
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
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, int param, IntPtr v, uint ini);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  public static IntPtr Find(int pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => {
      uint owner; RECT r;
      GetWindowThreadProcessId(h, out owner);
      if (owner != pid || !IsWindowVisible(h) || !GetWindowRect(h, out r)) return true;
      if (r.Right - r.Left < 200 || r.Bottom - r.Top < 200) return true;
      found = h;
      return false;
    }, IntPtr.Zero);
    return found;
  }
  static void Send(ushort vk, ushort scan, uint flags) {
    var i = new INPUT[] { new INPUT { type = 1, vk = vk, scan = scan, flags = flags } };
    if (SendInput(1, i, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("SendInput failed");
  }
  // Unicode packets, so Hebrew needs no Hebrew keyboard layout on the runner.
  public static void Type(string s) {
    foreach (char c in s) { Send(0, c, 4); Send(0, c, 6); Thread.Sleep(30); }
  }
  // Arrows as extended keys, so Shift is not lost when NumLock is on.
  public static void Arrow(ushort vk, ushort scan, int times, bool shift) {
    if (shift) Send(0x10, 0x2A, 0);
    for (int n = 0; n < times; n++) { Send(vk, scan, 1); Send(vk, scan, 3); Thread.Sleep(50); }
    if (shift) Send(0x10, 0x2A, 2);
  }
}
'@
[Win]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
New-Item -ItemType Directory -Force $Out | Out-Null
$lines = @("exe_bytes=$((Get-Item $Exe).Length)")

function Start-Trial($name) {
  $log = "$Out/stdout-$name.txt"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process $Exe -PassThru -RedirectStandardOutput $log
  $h = [IntPtr]::Zero; $window = 0; $content = 0
  while (-not ($window -and $content)) {
    $p.Refresh()
    if ($p.HasExited) { throw "exited with $($p.ExitCode)" }
    if (-not $window) { $h = [Win]::Find($p.Id); if ($h -ne [IntPtr]::Zero) { $window = $sw.ElapsedMilliseconds } }
    if (-not $content -and (Select-String -Path $log -Pattern first_ui -Quiet)) { $content = $sw.ElapsedMilliseconds }
    if ($sw.ElapsedMilliseconds -gt 30000) { throw "no window or content after 30 s (window=$window content=$content)" }
    Start-Sleep -Milliseconds 5
  }
  [Win]::SetWindowPos($h, [IntPtr](-1), 20, 0, 0, 0, 0x41) | Out-Null
  [Win]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Seconds 5
  @{ p = $p; h = $h; window = $window; content = $content }
}

# The process and everything it started (WebView2 runs as child processes).
function Measure-Tree($root) {
  $all = Get-CimInstance Win32_Process
  $ids = @($root)
  for ($i = 0; $i -lt $ids.Count; $i++) {
    $ids += @($all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId)
  }
  $procs = Get-Process -Id $ids -ErrorAction SilentlyContinue
  $perf = Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess }
  "processes=$($procs.Count) working_set=$(($procs | Measure-Object WorkingSet64 -Sum).Sum) private_working_set=$(($perf | Measure-Object WorkingSetPrivate -Sum).Sum) private_bytes=$(($procs | Measure-Object PrivateMemorySize64 -Sum).Sum)"
}

function Save-Shot($h, $name) {
  $r = New-Object RECT
  if ([Win]::DwmGetWindowAttribute($h, 9, [ref]$r, 16) -ne 0) { throw "no window frame" }
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $w = [Math]::Min($r.Right, $screen.Width) - $r.Left
  $hh = [Math]::Min($r.Bottom, $screen.Height) - $r.Top
  $bmp = New-Object Drawing.Bitmap $w, $hh
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
  $bmp.Save("$Out/$name.png")
  # Notices hold about 30 KB per screenshot; a larger one goes as JPEG.
  if ((Get-Item "$Out/$name.png").Length -gt 29000) {
    $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
    foreach ($q in 90, 80, 65, 50) {
      $ep = New-Object Drawing.Imaging.EncoderParameters 1
      $ep.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), ([long]$q)
      $bmp.Save("$Out/$name.jpg", $codec, $ep)
      if ((Get-Item "$Out/$name.jpg").Length -le 29000) { break }
    }
    Remove-Item "$Out/$name.png"
  }
  $g.Dispose(); $bmp.Dispose()
}

function Stop-Trial($t) {
  Stop-Process -Id $t.p.Id
  $t.p.WaitForExit()
  Start-Sleep -Seconds 2
}

foreach ($run in 1..3) {
  $t = Start-Trial "run$run"
  $lines += "run=$run window_ms=$($t.window) content_ms=$($t.content) $(Measure-Tree $t.p.Id)"
  if ($run -eq 3) {
    Save-Shot $t.h '1-start'
    $lines += "foreground=$([Win]::GetForegroundWindow() -eq $t.h)"
    $heb = -join ([char[]](0x05D3, 0x05D5, 0x05D7, 0x20, 0x05E2, 0x05DC))
    $free = -join ([char[]](0x05E4, 0x05E0, 0x05D5, 0x05D9))
    [Win]::Type("$heb Windows 11: $free 85 GB")
    Start-Sleep -Seconds 1
    Save-Shot $t.h '2-typed'
    # Windows fields may move the caret visually and others logically, so go right first: either way
    # Shift+Left then has something to select.
    [Win]::Arrow(0x27, 0x4D, 10, $false)
    [Win]::Arrow(0x25, 0x4B, 6, $true)
    Start-Sleep -Milliseconds 200
    Save-Shot $t.h '3-selected'
  }
  Stop-Trial $t
}

# 150%: two steps above the recommended 100%. The runner's screen may allow less; GetDpiForWindow says what it took.
$set = [Win]::SystemParametersInfo(0x009F, 2, [IntPtr]::Zero, 1)
Start-Sleep -Seconds 5
$t = Start-Trial 'dpi150'
$dpi = [Win]::GetDpiForWindow($t.h)
$lines += "scale150_call=$set window_dpi=$dpi screen=$([Windows.Forms.Screen]::PrimaryScreen.Bounds.Size)"
if ($dpi -gt 96) { Save-Shot $t.h '4-scaled' }
Stop-Trial $t
[Win]::SystemParametersInfo(0x009F, 0, [IntPtr]::Zero, 1) | Out-Null
$lines | Tee-Object "$Out/measurements.txt"
