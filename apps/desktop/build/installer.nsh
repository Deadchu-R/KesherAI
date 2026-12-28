; Extra steps of KesherAI's Windows installer (electron-builder's NSIS include).

; The background service kesherd (docs/KESHERD.md) is its own program in resources\kesherd. When the app was ended by
; force, kesherd keeps running and holds its file, which blocks an update. So "close the running app" gets a second
; step, in the installer and the uninstaller: electron-builder's own check (_CHECK_APP_RUNNING), then kesherd.exe.
; The order matters: a running app starts kesherd again, so the app has to be closed first.

; With a customCheckAppRunning, electron-builder leaves out what its own check needs. customHeader adds it back.
!macro customHeader
  !include "getProcessInfo.nsh"
  Var pid
!macroend

!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING
  !insertmacro FIND_PROCESS "kesherd.exe" $R0
  ${if} $R0 == 0
    DetailPrint "Closing kesherd..."
    ; /f: kesherd has no window that could be asked to close. Only this user's processes, like the check above.
    nsExec::Exec `"$SYSDIR\cmd.exe" /c taskkill /f /im kesherd.exe /fi "USERNAME eq %USERNAME%"`
    Pop $R0
    ; Until Windows lets go of the file.
    Sleep 500
  ${endIf}
!macroend

!macro customInstall
  ; Kesher Companion: a Start-menu shortcut. "Start with Windows" is the user's own choice (the Companion's tray menu).
  CreateShortCut "$SMPROGRAMS\Kesher Companion.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\resources\kesher-companion.vbs"' "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  ; The installer closes every KesherAI.exe, the Companion too: when the user chose to start it with Windows, start it again.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KesherCompanion"
  StrCmp $0 "" +2 0
  Exec '"$SYSDIR\wscript.exe" "$INSTDIR\resources\kesher-companion.vbs"'

  ; The fast disk scan runs elevated (packages/core/src/disk-mft.ts). Its exe is pinned here, in Program Files (only
  ; administrators write there), with the SHA-256 of the signed installer's own copy. The core starts nothing else elevated.
  IfFileExists "$INSTDIR\resources\disk-scan\kesher-disk-scan.exe" 0 +5
  CreateDirectory "$PROGRAMFILES64\KesherAI\disk-scan"
  CopyFiles /SILENT "$INSTDIR\resources\disk-scan\kesher-disk-scan.exe" "$PROGRAMFILES64\KesherAI\disk-scan\kesher-disk-scan.exe"
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "(Get-FileHash -Algorithm SHA256 -LiteralPath '$INSTDIR\resources\disk-scan\kesher-disk-scan.exe').Hash.ToLower() | Set-Content -NoNewline -Encoding ascii -LiteralPath '$PROGRAMFILES64\KesherAI\disk-scan\kesher-disk-scan.sha256'"`
  Pop $R0
!macroend

!macro customUnInstall
  Delete "$PROGRAMFILES64\KesherAI\disk-scan\kesher-disk-scan.exe"
  Delete "$PROGRAMFILES64\KesherAI\disk-scan\kesher-disk-scan.sha256"
  RMDir "$PROGRAMFILES64\KesherAI\disk-scan"
  Delete "$SMPROGRAMS\Kesher Companion.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KesherCompanion"
!macroend
