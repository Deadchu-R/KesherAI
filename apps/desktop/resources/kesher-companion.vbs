' Starts Kesher Companion with no window: KesherAI's own program file run as Node (so no second runtime is shipped).
' Used by the Start-menu shortcut, the "Start with Windows" entry and the installer (which starts it again after an update).
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
resources = fso.GetParentFolderName(WScript.ScriptFullName)
exe = fso.GetParentFolderName(resources) & "\KesherAI.exe"
shell.Environment("Process")("ELECTRON_RUN_AS_NODE") = "1"
shell.Run """" & exe & """ """ & resources & "\companion\main.js""", 0, False
