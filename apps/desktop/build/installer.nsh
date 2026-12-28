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
!macroend

!macro customUnInstall
  ; The kesherd that outlives the app (kesherd-bg.exe, a copy in the data folder) keeps running through an update;
  ; uninstalling ends it, for this user.
  ${ifNot} ${isUpdated}
    nsExec::Exec `"$SYSDIR\cmd.exe" /c taskkill /f /t /im kesherd-bg.exe /fi "USERNAME eq %USERNAME%"`
    Pop $R0
  ${endIf}
  Delete "$SMPROGRAMS\Kesher Companion.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KesherCompanion"
!macroend
