#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

param(
    [ValidateSet('PC','Ally')]
    [string]$Preset,
    [switch]$Quick,
    [switch]$Pull
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$ConfigPath = Join-Path $ScriptDir 'config.json'
$LogDir = Join-Path $ScriptDir 'logs'
$BackupDir = Join-Path $ScriptDir 'backups'
$PresetsDir = Join-Path $ScriptDir 'presets'

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
if (-not (Test-Path $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir | Out-Null }

$LogFile = Join-Path $LogDir 'launcher.log'
function Write-Log {
    param([string]$Message)
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    "$ts  $Message" | Out-File -FilePath $LogFile -Append -Encoding UTF8
}

function Load-Config {
    if (-not (Test-Path $ConfigPath)) {
        throw "config.json not found at $ConfigPath"
    }
    Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
}

$Cfg = Load-Config

function Find-Rclone {
    if ($Cfg.rclonePath -and (Test-Path $Cfg.rclonePath)) { return $Cfg.rclonePath }
    $inPath = Get-Command rclone.exe -ErrorAction SilentlyContinue
    if ($inPath) { return $inPath.Source }
    $winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\rclone.exe'
    if (Test-Path $winget) { return $winget }
    return $null
}

function Show-Balloon {
    param([string]$Title, [string]$Text)
    try {
        $balloon = New-Object System.Windows.Forms.NotifyIcon
        $balloon.Icon = [System.Drawing.SystemIcons]::Information
        $balloon.BalloonTipTitle = $Title
        $balloon.BalloonTipText = $Text
        $balloon.Visible = $true
        $balloon.ShowBalloonTip(5000)
        Start-Sleep -Milliseconds 5500
        $balloon.Dispose()
    } catch {
        Write-Log "Balloon failed: $_"
    }
}

function Backup-Saves {
    param([string]$SavesFolder, [string]$DeviceTag)
    if (-not (Test-Path $SavesFolder)) {
        Write-Log "Saves folder missing: $SavesFolder"
        return $false
    }
    $rclone = Find-Rclone
    if (-not $rclone) {
        Write-Log 'rclone not found; backup skipped'
        return $false
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $zipName = "VI-saves_${stamp}_${DeviceTag}.zip"
    $zipPath = Join-Path $BackupDir $zipName
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    Compress-Archive -Path (Join-Path $SavesFolder '*') -DestinationPath $zipPath -Force
    Write-Log "Backup zip created: $zipPath"
    & $rclone copy $zipPath 'vi-gdrive:VI-Saves/' --log-level ERROR 2>&1 | Out-Null
    Write-Log "Uploaded $zipName to Drive"
    # Retention: keep newest 20 on Drive, 10 locally
    $remote = & $rclone lsf 'vi-gdrive:VI-Saves/' --files-only 2>$null
    if ($remote) {
        $sorted = $remote | Sort-Object -Descending
        if ($sorted.Count -gt 20) {
            $sorted | Select-Object -Skip 20 | ForEach-Object {
                & $rclone delete "vi-gdrive:VI-Saves/$_" --log-level ERROR 2>&1 | Out-Null
            }
        }
    }
    $localZips = Get-ChildItem -Path $BackupDir -Filter 'VI-saves_*.zip' | Sort-Object LastWriteTime -Descending
    if ($localZips.Count -gt 10) {
        $localZips | Select-Object -Skip 10 | Remove-Item -Force
    }
    return $true
}

function Pull-Saves {
    param([string]$SavesFolder, [string]$ProcessName)
    if (Get-Process -Name $ProcessName -ErrorAction SilentlyContinue) {
        [System.Windows.Forms.MessageBox]::Show("Close $ProcessName before pulling saves.", 'VI Launcher', 'OK', 'Warning') | Out-Null
        return
    }
    $rclone = Find-Rclone
    if (-not $rclone) {
        [System.Windows.Forms.MessageBox]::Show('rclone not found. Install it or set rclonePath in config.json.', 'VI Launcher', 'OK', 'Warning') | Out-Null
        return
    }
    $list = & $rclone lsf 'vi-gdrive:VI-Saves/' --files-only 2>$null
    if (-not $list) {
        [System.Windows.Forms.MessageBox]::Show('No backups found on Drive.', 'VI Launcher', 'OK', 'Information') | Out-Null
        return
    }
    $newest = $list | Sort-Object -Descending | Select-Object -First 1
    $confirm = [System.Windows.Forms.MessageBox]::Show("Pull newest backup?`n$newest", 'VI Launcher', 'YesNo', 'Question')
    if ($confirm -ne 'Yes') { return }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $prePullZip = Join-Path $BackupDir "before-pull_$stamp.zip"
    if (Test-Path $SavesFolder) {
        Compress-Archive -Path (Join-Path $SavesFolder '*') -DestinationPath $prePullZip -Force
    }
    $tmpZip = Join-Path $BackupDir "pull-$stamp.zip"
    & $rclone copy "vi-gdrive:VI-Saves/$newest" $BackupDir --log-level ERROR 2>&1 | Out-Null
    $pulledZip = Join-Path $BackupDir $newest
    if (-not (Test-Path $pulledZip)) {
        Write-Log "Pull failed: $newest not downloaded"
        return
    }
    if (Test-Path $SavesFolder) { Remove-Item $SavesFolder -Recurse -Force }
    New-Item -ItemType Directory -Path $SavesFolder | Out-Null
    Expand-Archive -Path $pulledZip -DestinationPath $SavesFolder -Force
    Remove-Item $pulledZip -Force
    Write-Log "Pulled $newest into $SavesFolder"
    Show-Balloon 'VI Launcher' "Pulled $newest"
}

function Apply-Preset {
    param([string]$Name)
    Write-Log "Applying preset: $Name"
    if ($Name -eq 'PC') {
        $vodkaData = Join-Path $env:APPDATA 'app.skuza.vodka\data\7952987A'
        $settingsTarget = Join-Path $vodkaData 'settings.ini'
        $presetIni = Join-Path $PresetsDir 'pc-settings.ini'
        if (Test-Path $settingsTarget) {
            Copy-Item $settingsTarget "$settingsTarget.bak" -Force
        }
        if (Test-Path $presetIni) {
            Copy-Item $presetIni $settingsTarget -Force
            Write-Log 'Copied pc-settings.ini'
        }
        $vodkaExe = $Cfg.pc.vodkaExe
        $gameDir = $Cfg.pc.gameDir
        if (-not (Test-Path $vodkaExe)) { throw "vodka.exe not found: $vodkaExe" }
        $envVars = @{}
        if ($Cfg.pc.env) {
            $Cfg.pc.env.PSObject.Properties | ForEach-Object { $envVars[$_.Name] = $_.Value }
        }
        $oldEnv = @{}
        foreach ($k in $envVars.Keys) {
            $oldEnv[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
            [Environment]::SetEnvironmentVariable($k, $envVars[$k], 'Process')
        }
        $args = "run `"$gameDir\game_scarlett_master.exe`" --execute --console series-x"
        Write-Log "Starting vodka.exe: $args"
        $proc = Start-Process -FilePath $vodkaExe -ArgumentList $args -WorkingDirectory (Split-Path $vodkaExe) -PassThru
        if ($Quick) {
            $proc.WaitForExit()
            foreach ($k in $oldEnv.Keys) { [Environment]::SetEnvironmentVariable($k, $oldEnv[$k], 'Process') }
            Backup-Saves -SavesFolder (Join-Path $vodkaData 'saves') -DeviceTag 'PC' | Out-Null
            Show-Balloon 'VI Launcher' 'PC session ended; saves backed up.'
            exit 0
        }
        return $proc
    } elseif ($Name -eq 'Ally') {
        $larpDir = $Cfg.ally.larpDir
        $optionsIni = Join-Path $larpDir 'options.ini'
        if ((Test-Path $optionsIni) -and $Cfg.ally.frameRate) {
            $content = Get-Content -Raw $optionsIni
            $content = $content -replace '(?m)^frame_rate\s*=.*', "frame_rate = $($Cfg.ally.frameRate)"
            Set-Content -Path $optionsIni -Value $content -Encoding UTF8
            Write-Log "Set frame_rate = $($Cfg.ally.frameRate)"
        }
        $allyData = Join-Path $larpDir 'data\7952987A'
        $settingsTarget = Join-Path $allyData 'settings.ini'
        $presetIni = Join-Path $PresetsDir 'ally-settings.ini'
        if (Test-Path $settingsTarget) {
            Copy-Item $settingsTarget "$settingsTarget.bak" -Force
        }
        if (Test-Path $presetIni) {
            Copy-Item $presetIni $settingsTarget -Force
            Write-Log 'Copied ally-settings.ini'
        }
        $launchPs = Join-Path $larpDir 'bin\launch.ps1'
        if (-not (Test-Path $launchPs)) { throw "launch.ps1 not found: $launchPs" }
        Write-Log 'Starting launch.ps1 -SeriesS'
        $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$launchPs`" -SeriesS" -WorkingDirectory $larpDir -PassThru
        if ($Quick) {
            $proc.WaitForExit()
            Backup-Saves -SavesFolder (Join-Path $allyData 'saves') -DeviceTag 'Ally' | Out-Null
            Show-Balloon 'VI Launcher' 'Ally session ended; saves backed up.'
            exit 0
        }
        return $proc
    }
}

if ($Pull) {
    $pcSaves = Join-Path $env:APPDATA 'app.skuza.vodka\data\7952987A\saves'
    Pull-Saves -SavesFolder $pcSaves -ProcessName 'vodka'
    exit 0
}

if ($Preset -and $Quick) {
    try {
        Apply-Preset -Name $Preset
    } catch {
        Write-Log "Quick launch error: $_"
        Show-Balloon 'VI Launcher' "Error: $_"
        exit 1
    }
    exit 0
}

# === WinForms UI ===
$form = New-Object System.Windows.Forms.Form
$form.Text = 'VI Launcher v2'
$form.Size = New-Object System.Drawing.Size(640, 480)
$form.StartPosition = 'CenterScreen'
$form.BackColor = [System.Drawing.Color]::FromArgb(24, 26, 32)
$form.ForeColor = [System.Drawing.Color]::WhiteSmoke
$form.Font = New-Object System.Drawing.Font('Segoe UI', 11)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false

$buttons = @()
function Add-Button {
    param([string]$Text, [int]$Top, [scriptblock]$OnClick)
    $btn = New-Object System.Windows.Forms.Button
    $btn.Text = $Text
    $btn.Size = New-Object System.Drawing.Size(260, 48)
    $btn.Location = New-Object System.Drawing.Point(180, $Top)
    $btn.FlatStyle = 'Flat'
    $btn.FlatAppearance.BorderSize = 0
    $btn.BackColor = [System.Drawing.Color]::FromArgb(45, 50, 65)
    $btn.ForeColor = [System.Drawing.Color]::WhiteSmoke
    $btn.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
    $btn.Tag = $buttons.Count
    $btn.Add_Click($OnClick)
    $btn.Add_GotFocus({ $this.BackColor = [System.Drawing.Color]::FromArgb(80, 120, 200) })
    $btn.Add_LostFocus({ $this.BackColor = [System.Drawing.Color]::FromArgb(45, 50, 65) })
    $form.Controls.Add($btn)
    $script:buttons += $btn
}

Add-Button -Text 'PC (VODKA)' -Top 30 -OnClick { Apply-Preset -Name 'PC' }
Add-Button -Text 'Ally (LarpCity AMD)' -Top 90 -OnClick { Apply-Preset -Name 'Ally' }
Add-Button -Text 'Pull newest save' -Top 160 -OnClick {
    $pcSaves = Join-Path $env:APPDATA 'app.skuza.vodka\data\7952987A\saves'
    Pull-Saves -SavesFolder $pcSaves -ProcessName 'vodka'
}
Add-Button -Text 'Back up now' -Top 220 -OnClick {
    $pcSaves = Join-Path $env:APPDATA 'app.skuza.vodka\data\7952987A\saves'
    if (Backup-Saves -SavesFolder $pcSaves -DeviceTag 'PC') {
        Show-Balloon 'VI Launcher' 'PC saves backed up.'
    }
}
Add-Button -Text 'Connect Google Drive' -Top 280 -OnClick {
    $rclone = Find-Rclone
    if (-not $rclone) {
        Start-Process 'https://rclone.org/downloads/'
        return
    }
    Start-Process -FilePath $rclone -ArgumentList 'config create vi-gdrive drive scope=drive.file' -Wait
    Show-Balloon 'VI Launcher' 'Drive remote configured.'
}
Add-Button -Text 'Create shortcuts' -Top 340 -OnClick {
    $shell = New-Object -ComObject WScript.Shell
    $desktop = [Environment]::GetFolderPath('Desktop')
    $startMenu = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\VI Launcher'
    if (-not (Test-Path $startMenu)) { New-Item -ItemType Directory -Path $startMenu | Out-Null }
    foreach ($pair in @(
        @('VI PC', '-Preset PC -Quick'),
        @('VI Ally', '-Preset Ally -Quick'),
        @('VI Launcher', ''),
        @('VI Pull Save', '-Pull')
    )) {
        $name = $pair[0]; $args = $pair[1]
        $exe = Join-Path $ScriptDir "$name.exe"
        if (-not (Test-Path $exe)) { continue }
        foreach ($folder in @($desktop, $startMenu)) {
            $lnk = Join-Path $folder "$name.lnk"
            $sc = $shell.CreateShortcut($lnk)
            $sc.TargetPath = $exe
            $sc.WorkingDirectory = $ScriptDir
            $sc.Save()
        }
    }
    Show-Balloon 'VI Launcher' 'Shortcuts created.'
}
Add-Button -Text 'Settings' -Top 400 -OnClick {
    Start-Process notepad.exe $ConfigPath
}

# Gamepad polling (XInput)
$xinputDll = $null
foreach ($dll in @('xinput1_4.dll', 'xinput9_1_0.dll')) {
    try {
        Add-Type -MemberDefinition @"
[DllImport("$dll", EntryPoint="XInputGetState")]
public static extern int XInputGetState(int dwUserIndex, ref System.IntPtr pState);
"@ -Name XInputHelper -Namespace VI -PassThru | Out-Null
        $xinputDll = $dll
        break
    } catch { }
}

$focusIndex = 0
$lastPadButtons = 0
$repeatDelay = [DateTime]::MinValue
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 50
$timer.Add_Tick({
    if (-not $xinputDll) { return }
    $state = [System.IntPtr]::Zero
    $res = [VI.XInputHelper]::XInputGetState(0, [ref]$state)
    if ($res -ne 0) { return }
    $buttons = [System.Runtime.InteropServices.Marshal]::ReadInt16($state, 2)
    $lx = [System.Runtime.InteropServices.Marshal]::ReadInt16($state, 4)
    $ly = [System.Runtime.InteropServices.Marshal]::ReadInt16($state, 6)
    $dpadUp    = ($buttons -band 0x0001) -ne 0
    $dpadDown  = ($buttons -band 0x0002) -ne 0
    $dpadLeft  = ($buttons -band 0x0004) -ne 0
    $dpadRight = ($buttons -band 0x0008) -ne 0
    $btnA      = ($buttons -band 0x1000) -ne 0
    $btnB      = ($buttons -band 0x2000) -ne 0
    $btnStart  = ($buttons -band 0x0010) -ne 0
    $stickUp   = $ly -gt 16000
    $stickDown = $ly -lt -16000
    $stickLeft = $lx -lt -16000
    $stickRight= $lx -gt 16000

    $now = [DateTime]::Now
    if ($now -lt $script:repeatDelay) { return }

    $moved = $false
    if ($dpadUp -or $stickUp) {
        $script:focusIndex = [Math]::Max(0, $script:focusIndex - 1); $moved = $true
    } elseif ($dpadDown -or $stickDown) {
        $script:focusIndex = [Math]::Min($script:buttons.Count - 1, $script:focusIndex + 1); $moved = $true
    }
    if ($moved) {
        $script:buttons[$script:focusIndex].Focus()
        $script:repeatDelay = $now.AddMilliseconds(200)
    }
    if ($btnA -and ($lastPadButtons -band 0x1000) -eq 0) {
        $script:buttons[$script:focusIndex].PerformClick()
        $script:repeatDelay = $now.AddMilliseconds(300)
    }
    if ($btnB -and ($lastPadButtons -band 0x2000) -eq 0) {
        $form.Close()
    }
    if ($btnStart -and ($lastPadButtons -band 0x0010) -eq 0) {
        Apply-Preset -Name 'PC'
    }
    $script:lastPadButtons = $buttons
})
$timer.Start()

$form.Add_FormClosed({ $timer.Stop() })
[void]$form.ShowDialog()