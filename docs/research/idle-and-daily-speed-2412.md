# Idle use and daily speed (task 16, 24.12)

Status: partial. The live readings (1) and (3) were refused by the permission layer, so they are not in this document. The code-side findings (2) and the cause list (4) are from reading the source only. Nothing was closed, restarted or changed; no settings were touched and no model was loaded.

## 1. KesherAI processes on this PC (memory and processor)

Readings were to be three samples about a minute apart. Process listing (`tasklist`, `Get-Process`) was refused, so no numbers were taken.

| Group | Process | Private working set (MB) | CPU share | Taken during agent tasks |
|---|---|---|---|---|
| App | Electron main | not measured (refused) | not measured | n/a |
| App | Renderer, GPU, utility | not measured (refused) | not measured | n/a |
| App | Node core (local server, port 7420) | not measured (refused) | not measured | n/a |
| App | kesherd, companion, tray, helpers | not measured (refused) | not measured | n/a |
| App | Local engines (if loaded) | not measured (refused) | not measured | n/a |
| Agents | Agent tasks (coding agent child processes) | not measured (refused) | not measured | not separated |

Owner follow-up: run the sampling on the PC (three `Get-Process` readings a minute apart, filtered to the names above) and fill the table. Keep the agent children in their own row.

## 2. What runs by default (from the code)

- The web app loads its heavy pages lazily: `apps/web/src/App.tsx` declares `TasksPage`, `ModelsPage` and `SettingsPage` with `lazy(() => import(...))`, so their code is not in the first load. The Home and chat views are not lazy in that list.
- Timers that run while the app is open (from `packages/core/src`, found by search):
  - `chat-timers.ts`: every 15 s (chat clock).
  - `cooldown-handoff.ts`: every 60 s.
  - `drive-guard.ts`: every 60 s.
  - `devices.ts`: every 3 min (device sync), plus a beacon timer.
  - `gemini-reader.ts`: every 10 min.
  - `hub-client.ts`: a beat timer and a diagnostics timer every 10 min.
  - `claude-usage.ts`, `external-agents.ts` (progress every few seconds, watch timer), `background-commands.ts` (memory timer), `autonomy.ts`, `chat-run-guard.ts`, `agent-activity.ts` (beat timer).
  - `focus-room.ts` has a 5 s pull and a 1 s draw loop, but it is inside a generated page string; it runs only when that room is open (estimate).
- Not measured: whether the Node core, the renderer or kesherd start at login. Checking this needs reading the Electron startup code and the Windows startup entries, which were not in scope for this pass.
- Bundle sizes: no built `apps/web/dist` assets were found in this worktree, so the first-load size is not measured. Estimate: the lazy split above keeps the three pages out of the first load.

## 3. Local request times for the main pages

Not measured. The local requests to `http://localhost:7420` (chats, tasks, home, models, settings) were refused by the permission layer. No key was read or stored.

## 4. Causes, from large to small (sizes are estimates unless marked)

| # | Cause | Size | Fix | Rust helps? |
|---|---|---|---|---|
| 1 | Several always-on timers in the Node core (chat, handoff, devices, hub, external agents) | estimate: small CPU, a few MB of state | Raise intervals for idle work; run timers only while a chat or task is open | Does nothing for timer logic; moving it to Rust adds a second runtime in memory while the TypeScript core still runs |
| 2 | Electron main + renderer + GPU + utility as separate processes | not measured | Check which are needed at idle; keep one window | Does nothing; the processes are Electron's own |
| 3 | Agent child processes left running after a task | not measured | Stop idle agent children after a timeout | Adds memory if the Rust side keeps its own copy of the process list |
| 4 | Heavy pages not yet split (Home, chat) | estimate, bundle not built | Lazy-load panels that are not visible on start | Does nothing for bundle size |
| 5 | Focus room timers (1 s draw) | estimate: small, only when open | Pause the draw loop when the room is hidden | Does nothing |

## Open items

- Run the process readings (section 1) and the local request timings (section 3) on the PC with the owner's permission; the permission layer refused both in this run.
- Build the web app once to measure the first-load bundle (section 2).
- Check the startup entries and the Electron main startup code for what runs at login.
