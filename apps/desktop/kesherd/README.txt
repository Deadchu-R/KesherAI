The background service kesherd (kesherd.exe on Windows, kesherd on Linux; apps/kesherd) is built here by the release
workflow. The app starts it only when the setting kesherd.enabled is on (off by default); without the file it shows
"kesherd: not running" (docs/KESHERD.md).
