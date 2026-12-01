; Extra steps of KesherAI's Windows installer (electron-builder's NSIS include).

!macro customInstall
  ; Kesher Companion: a Start-menu shortcut. "Start with Windows" is the user's own choice (the Companion's tray menu).
  CreateShortCut "$SMPROGRAMS\Kesher Companion.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\resources\kesher-companion.vbs"' "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  ; The installer closes every KesherAI.exe, the Companion too: when the user chose to start it with Windows, start it again.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KesherCompanion"
  StrCmp $0 "" +2 0
  Exec '"$SYSDIR\wscript.exe" "$INSTDIR\resources\kesher-companion.vbs"'
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\Kesher Companion.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KesherCompanion"
!macroend
