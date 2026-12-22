' Waits outside KesherAI while an update installs silently (apps/desktop/src/install-watch.ts). When the app did not
' come back, it says so. Arguments: the note's file, seconds to wait, the box's title, the message.
If WScript.Arguments.Count < 4 Then WScript.Quit
mark = WScript.Arguments(0)
WScript.Sleep CLng(WScript.Arguments(1)) * 1000
Set fso = CreateObject("Scripting.FileSystemObject")
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
' A slow installer still running: give it more time (up to 20 minutes more).
For i = 1 To 40
  If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name LIKE 'KesherAI-Setup%'").Count = 0 Then Exit For
  WScript.Sleep 30000
Next
' The note is removed by the KesherAI that started (it tells by itself when it is still the old version).
If Not fso.FileExists(mark) Then WScript.Quit
' Kesher Companion is KesherAI.exe too, and does not count.
If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'KesherAI.exe' AND NOT CommandLine LIKE '%companion%'").Count > 0 Then WScript.Quit
MsgBox WScript.Arguments(3), 48 + 4096, WScript.Arguments(2)
