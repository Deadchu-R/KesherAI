# What KesherAI runs at start (Roee 18.12: "בעלייה רק מה שחייב")

The rule: at start only what the interface, the phone remote and the connector need. Everything else loads on first
use, or after the latest delay that still does its job. Models, the embedding cache and the Unity relay are task
r-20261218-37; this page covers the rest. Update this list when you add anything that runs at start.

## Runs at start, and why it must

| What | Where | Why it can't wait |
| --- | --- | --- |
| The HTTP/WebSocket server (Fastify) on the port, plus every route | server.ts `listen`, server/routes.ts | The interface, the phone and the connector all use it. |
| The web build server (port + 1) | server.ts `webBuilds.listen` | Only binds a port; it serves no files until a game build is opened. |
| Tailscale watch, the tunnel (only when "anywhere" is on), the link watch / beacon | server.ts `listen` | The phone remote must reach the PC from the first second. |
| Kesher Cloud hub client (`hub.start`), Telegram bot (`telegram.start`, only with a token) | server.ts, server/routes.ts | The phone and the bot are remotes; a paired PC must show "on". |
| The update guard (`updateGuard.onStart`) | server.ts | The self-check and the rollback after an update. |
| The GPU guard and the light profile (one look every 10 s) | server/start-engines.ts | They hold local work during a game. Without them a model can load into a busy card. |
| Closing left-over engines (5 s after start, one `nvidia-smi`) and the CPU pool's first reading (5 s) | start-engines.ts, build-cpu-pool.ts | An update or a crash leaves llama-server running. Closing it *frees* RAM and VRAM. |
| Unity Play file check (every 3 s, only with Unity projects set) | start-engines.ts `wirePlayStandby` | Reads one small file per project. It frees the card the moment Play starts. |
| Restoring downloads, resuming helpers and the "continue" card | server.ts | The user's own unfinished work. Paused downloads wait for Resume. |
| Task inbox and autonomy loop timers (5 min, only while the inbox is on) | build-inbox.ts | They are the inbox's own schedule. Off means no work is done. |
| Small housekeeping: free-space sample (statfs, 5 s / 10 min), low-disk check (1 min / 15 min), temp janitor, retention, chat tidy (1 min / day) | routes/health.ts, temp-janitor.ts, retention.ts, build-conversations.ts | Each is one cheap call. The low-disk warning came from a C: drive that filled in days. |
| The lead's catch-up (20 s after start) | server.ts `externalAgents.catchUp` | It reports runs that ended while KesherAI was off. |

## Loads only on use (never at start)

- Local models (llama-server), ComfyUI, sd.cpp, whisper, TTS: the guard starts them for the first job and unloads them
  when idle. The last chat model comes back at start only with "keep loaded" (unload after = 0).
- Heavy npm packages (`lazyImport`, HANDOFF "Core stays light"), LSP servers, terminals, Tor, Unity/Unreal bridges,
  remote desktop/browser, the Android phone tools: each starts when its page or tool is used.
- Plugins' processes and MCP servers: started when their tool is called.
- Downloads' 1 s busy look: only while a download needs it.
- The CPU pool's game watch (30 s): only while a CPU model is loaded or waiting.

## Changed by this task (r-20261218-38)

- **Disk scan** (routes/health.ts): a scan of up to 10 minutes ran 15 minutes after *every* start. Each update is a
  restart, so it ran several times a day. Now the timed scan is skipped while the saved scan is under 5 hours old.
  "Scan now" on the page still scans at once.
- **CPU pool reading** (server/build-cpu-pool.ts): with no CPU model loaded, a PowerShell process list ran every 5
  minutes, forever. Now it runs only when the last reading found a llama-server. A load, an unload, the 5 s start
  reading and the cards' own readings still look.

## Measuring (RAM and CPU 60 s after start)

On the PC, start KesherAI, wait 60 s, then in PowerShell:

```powershell
$p = Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'kesher' -and $_.Name -match 'node|electron|KesherAI|llama' }
$a = Get-Process -Id $p.ProcessId; Start-Sleep 10; $b = Get-Process -Id $p.ProcessId
"RAM MB: {0:N0}" -f (($b | Measure-Object WorkingSet64 -Sum).Sum / 1MB)
"CPU % (10 s): {0:N1}" -f ((($b | Measure-Object CPU -Sum).Sum - ($a | Measure-Object CPU -Sum).Sum) / 10 / [Environment]::ProcessorCount * 100)
```

| | RAM 60 s after start | CPU (avg over 10 s, at 60 s) |
| --- | --- | --- |
| Before (0.6.658) | not measured yet | not measured yet |
| After (this change) | not measured yet | not measured yet |

The agent that made this change could not start KesherAI: its worktree may not use the real port or data folder.
Roee or the release Claude should fill in the table on the PC.

What to expect: neither change runs in the first 60 s (the disk scan started at 15 min, the PowerShell reading every
5 min). So the 60 s numbers should not move. The savings come later: no 10-minute scan after each update, and no
PowerShell every 5 minutes while idle.
