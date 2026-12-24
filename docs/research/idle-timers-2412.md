# Idle timers and background checks

The baseline is a running desktop app with its normal renderer, no active task, and optional integrations unconfigured. An open saved conversation adds the work listed under Chat. This is a source audit of `packages/core/src`, `apps/desktop`, and `apps/web`. Cadences are nominal. Expected savings are based on the operations and their frequency.

## Desktop main process

These paths are relative to `apps/desktop/src/`. The main process keeps running when the renderer is hidden. The timers below have no game pause.

| File and line | Cadence | Default and work |
| --- | --- | --- |
| `main-log.ts:69` | 1 s | Default for the primary instance. Samples process and system memory and asynchronously writes the last-alive file. Skips a write while the previous one is pending. |
| `main-log.ts:161`, `:169`, `heap-report.ts:44` | 5 min and 1 s | Default when the inspector initializes. The former fetches a sampled heap profile and logs memory and the top holder. The latter reads heap usage until its one-time threshold report. Both share the sampling session. |
| `main.ts:1266` | 1.5 s idle, 250 ms during remote control or while Escape is registered, after each reply | Default with the tray. GETs local `/api/computer/esc` and synchronizes the system shortcut. |
| `main.ts:1261` | 4 s | Default with the tray. Six local GETs for activity, downloads, conversations, journal, remote desktop and agent overlay, plus a core state refresh. Rebuilds the menu and tooltip on each successful pass. Hidden or unfocused windows affect notifications, so this keeps running. |
| `main.ts:1411` | 5 s | Default. Refreshes core state and checks whether the app or displays need to stay awake. |
| `server-child.ts:278`, `:284` | 5 s and 15 s | Default when desktop owns the separate server. Samples system idle time and displays, then app process metrics, and sends them over IPC. |
| `server-supervisor.ts:86`, `:277` | 10 s | Default with the separate server. Local health request and restart on sustained failure. |
| `main.ts:356`, `:361` | 4 s | When attached to another core and outside dev URL mode. Health probe that takes ownership and reloads the windows if the old core goes away. |
| `auto-update.ts:61`, `:62` | First at 1 min, every 4 h | Default for packaged copies unless disabled. Checks update manifests and may download/stage updates. |
| `agent-overlay.ts:39`, `:60` | 250 ms | Only while the overlay's mouse peek is needed. Reads cursor position and window bounds and changes hit testing or redraws on transitions. |
| `background-host.ts:21`, `:159` | 1 min | Only with a background host window. Checks use and closes the host once idle. |
| `worker.ts:130` | 1 min | Self-work worker only. Checks power-save state while jobs are running. |
| `kesherd-launch.ts:319`, `:329` | Crash backoff | After an eligible helper exit. Attempts a relaunch, stopping after the crash limit. |
| `apps/desktop/resources/kesher-install-watch.vbs:11` | 30 s | During Windows update installation only. Detached installer watchdog checks the installation until completion or timeout, including after the app closes. |

## Core startup timers

Paths are relative to `packages/core/src/`. Every row here is armed by startup or route registration under the stated conditions, even when its callback often returns early. None is tied to renderer visibility. The last column describes the effect of a game. “Continues” means the listed timer has no game pause.

| File and line | Cadence | Default and work | Game |
| --- | --- | --- | --- |
| `server/start-engines.ts:76`, `heavy-app.ts:465`, `game-watch.ts:62` | 10 s loop, 30 s process-cache age, 10 min game-list cache age | Light Profile defaults on. Checks running and installed games, fullscreen and resource thresholds. Windows checks can start helper processes. Per-process GPU probe is backed off toward once a minute when calm and nothing local is loaded. The timer still wakes with the profile disabled. | Continues to detect start, end and resources to release. |
| `gpu-guard.ts:515`, `:540` | 15 s idle, 3 s with work, a queue or resource hold, after each check | Default engine startup. Reads GPU via `nvidia-smi` where available, samples system memory/CPU and applicable temperature, applies protection and unloads idle models. | Continues. New local work is held separately. |
| `server/start-engines.ts:222` | 3 s | Default timer. Checks Unity Play state only with a known project and applicable Free for Play state. Unreal Play comes from bridge events. | Continues to track Play exits. |
| `perf-monitor.ts:102–105`, `server.ts:274` | 20 ms monitor resolution, 5 s reporting | Main server. Native event-loop delay histogram stays enabled. The reporting timer reads and resets it and logs significant stalls. | Continues. |
| `chat-timers.ts:153` | 15 s | Default. Checks loaded timers, reminders and scheduled chats, fires due items and persists their state. | Continues. |
| `devices.ts:247` | 15 s, UDP broadcast every 60 s or when interfaces change | Default unless the beacon is disabled or binding fails. Enumerates network interfaces and broadcasts the device ID on LAN. | Continues. |
| `phone-push.ts:183`, `server.ts:617` | 20 s | Default at construction. Iterates live phone streams and writes an SSE ping to each. Empty iteration without clients. | Continues. |
| `agent-activity.ts:99` | 25 s | Default timer. In-memory activity heartbeat, sends only with reporting enabled and runs to report. | Continues. |
| `memory-watchdog.ts:154` | 30 s | Default per process. Checks heap and free RAM and acts on memory pressure. | Continues. |
| `routines.ts:279` | 30 s | Default. Checks due routines and starts eligible actions, possibly spawning work or notifying. | Keeps checking. Busy/held rules defer applicable work. |
| `server/build-cpu-pool.ts:540`, `:548` | 60 s wake, sample every 60 s active or 5 min idle. Game check every 30 s while the pool is active. | Default CPU pool setup. Samples local processes and memory, enforces the pool budget and reaps orphan workers. The 30 s callback skips the process lookup if the pool is inactive. | Continues to enforce resource limits and avoid competing with a game. |
| `drive-guard.ts:83` | 1 min | Default. Reads system-drive free space, holds agents at low space and can trigger cleanup and notification. | Continues. |
| `pc-alive.ts:73` | 1 min | Main server. Writes a heartbeat file for downtime detection. | Continues. |
| `spawn-stats.ts:161` | 1 min | Main server. Aggregates and logs child-process counts and slow spawns. | Continues. |
| `lead-session.ts:137` | 1 min | Main server. Checks whether a lead session went idle or expired and releases its hold. | Continues. |
| `self-work-watchdog.ts:125`, `routes/self-work.ts:368` | 1 min | Main server with task inbox service. Checks queued local work and self-work state, may contact or restart the worker. | Keeps ticking. Busy/game check can defer restart. |
| `cooldown-handoff.ts:313`, `routes/self-work.ts:267` | 1 min | Handoff route starts the timer. Reads handoff state, usually returns while idle. Can assign work and start self-work when configured and in cooldown. | Timer continues. Local starts remain subject to game holds. |
| `night-build.ts:426`, `routes/night-builds.ts:53` | 1 min | Route starts a due-build check. Projects opt in. Eligible checks read settings, editor/process state and Git changes before building. | Checks continue. Guard/Play state defers a build. |
| `watch-status-push.ts:96` | 1 min | Default. Checks the schedule and status changes and sends changed snapshots to subscribed watches. | Continues. |
| `routes/study.ts:71` | 1 min | Route starts deadline reminders. Reads study state and can notify when due. | Continues. |
| `routes/engine-conversion.ts:126` | 1 min | Timer and auto-install check are on by default with the inbox service present. Reads completed conversion tasks and, if eligible, project and editor state before installing. | Timer continues. Open Unreal projects are skipped. |
| `routes/git.ts:273`, `:298` | 90 s | Default timer. Scans conversation summaries for PR watches. With a watched idle code chat and connected GitHub, reads branch/PR/check status and may apply configured follow-up actions. | Continues. |
| `devices.ts:195` | 3 min | Default. Syncs shared device state and checks known peers. Drive and peer requests depend on configuration. Missing known peers trigger 20/40/80 s retry delays at `devices.ts:323`. | Continues. |
| `autonomy.ts:437`, `server/build-inbox.ts:586` | 5 min | Task inbox service starts the outer timer. Checks that inbox is on, unpaused and within autonomous hours before acting. | Timer continues. |
| `lead-morning.ts:84` | 5 min | Default. Checks whether the morning brief is due and can read work state and send a notice. | Continues. |
| `server.ts:1991`, `inbox-runner.ts:4480` | 5 min | Default. Reads cached Claude quota and records estimates when observation is wired. | Continues. |
| `routes/engine.ts:355` | 5 min | Default timer. A consented model-size budget enables quiet-time auto setup/download. | Keeps checking, with a game veto on setup. |
| `gemini-reader.ts:1584` | 10 min | Default timer. Checks due research. Browser requests run only for eligible configured work. | Continues. |
| `travel/watches.ts:417` | 10 min | Default timer. Checks saved trip watches and polls outside sources only when due. | Continues. |
| `routes/health.ts:155`, `:189` | 10 min and 15 min | Default. Records drive free-space samples and checks for low space. A low-space transition can notify, start a disk scan or clean worktrees. | Continues. The pressure-triggered scan has a separate path from the scheduled scan. |
| `routes/logs.ts:287`, `log-alerts.ts:16` | 10 min | Default timer. Opt-in log alert path reads recent logs, deduplicates matches and can send an alert. | Continues. |
| `tailscale-watch.ts:48` | 10 min | Main server with the remote feature. Refreshes addresses through Tailscale when available. | Continues. |
| `night-self-check.ts:121`, `:162` | 20 min | Main server, enabled by default unless explicitly disabled. Checks night window before looking for stuck tasks or preparing a report. | Timer continues. Local model checks can skip or release on game hold. |
| `claude-usage.ts:133`, `:115` | 30 min, first at 1 min | Default. Reads cached quota and checks CLI presence/login. With a signed-in subscription and stale quota, starts a Claude CLI request. | Continues. |
| `server/build-remote.ts:74` | 30 min, first at 1 min | Checks model-drive space and can notify. | Continues. |
| `routes/disk-manager.ts:265` | 30 min | Default timer. Auto-clean eligibility check. Enabled rules can inspect and clean disk. | Timer continues. |
| `temp-janitor.ts:326`, `retention.ts:200`, `:201` | 1 h, 1 h and 24 h respectively | Main server. Walks relevant temp/data folders and removes expired files. Retention does a narrower temp pass hourly and broader cleanup daily. | Continues. |
| `routes/ideas.ts:92` | 1 h | Route starts expired idea-audio cleanup. Reads storage and deletes eligible files. | Continues. |
| `checkpoint-tidy.ts:41` | 1 h, daily work gate | Default conversation setup. Checks cleanup due time and prunes old checkpoints. | Continues. |
| `plugin-auto-update.ts:119` | 1 h wake, configured update interval | Default timer, plugin auto-update defaults off. Enabled passes inspect installed marketplace plugins and may fetch updates. | Continues. |
| `night-lead-watchdog.ts:116` | 2 h by default | Main server. Checks the night window and the lead auto-resume opt-in before restarting a stale lead session. | Timer continues. |
| `whisper.ts:324`, `server.ts:587` | 6 h, first at 2 min | Default on Windows. Rechecks hardware fit for Whisper and refreshes the cached recommendation. | Continues. |
| `routes/health.ts:88`, `:160` | 6 h each | Default. Health digest checks saved state and samples hardware. Big-folder scan walks the disk via a helper and saves the result. | Digest continues. Timed folder scan waits for the game to end before starting. |
| `server.ts:485`, `:1281`, `routes/disk-manager.ts:133` | 24 h each | Default. Prunes expired lecture recordings, archives old run chats and cleans logs/worktrees, and purges old disk-manager trash. | Continues. |
| `link-watch.ts:29`, `link-beacon-post.ts:62` | 1 min and 5 min | Main server with the remote feature. Checks current tunnel URL. Changed addresses can notify, and a configured link beacon can publish to the hub or notification service. | Continues. |
| `install-when-free.ts:243`, `routes/library.ts:1447` | 30 s | Default for installed copies unless opted out. Source runs need enabled inbox or explicit opt-in. Checks update readiness and idle/drain conditions and applies a pending update when free. | Timer continues. Busy conditions can defer application. |

## Renderer at idle

Paths are relative to `apps/web/src/`. Raw function intervals of at least 1.5 s skip their callback while the document is hidden after the wrapper is installed at `main.tsx:41–43`. The intervals remain armed. `startPolling` uses a self-renewing timeout and non-overlapping reads at `poll.ts:70–102`. “Pause” means no next poll while hidden, with a refresh on show. A timeout already armed before hiding can fire once. “Slow” gives the hidden minimum, and slow/unreachable servers add backoff. These renderer paths have no explicit game pause. A game can hide the renderer or take focus, which are separate from the core game signal.

| File and line | Cadence | Default and work | Hidden |
| --- | --- | --- | --- |
| `library.ts:176` | 2 s | Shared conversation activity GET while the sidebar or chat subscribes. Updates listeners only on changes. | Slow, 10 s. |
| `PairPrompt.tsx:27` | 3 s | Local shell checks pairing requests even without a pending request. Stops on API rejection. | Slow, 15 s. |
| `pages/WatchPage.tsx:9`, `:14`, `App.tsx:300` | 4 s | Shell approval pill calls the pending-approvals hook even where the pill is hidden in the UI. | Slow, 10 s. |
| `AgentOverlayBar.tsx:46`, `:60` | 4 s and 1 s | Appearance bar is off by default. When enabled it polls overlay state, and the second timer refreshes elapsed UI while the bar has visible work. | Poll pauses. The 1 s timer is below the raw interval cutoff. |
| `App.tsx:527` | 5 s | Local shell fetches remote-control state and pending requests. | Pause. |
| `pages/InboxBell.tsx:45`, `:82` | 6 s | App bar checks inbox approvals and notices. Other callers can use the hook's 5 s default. | Pause. |
| `Downloads.tsx:65`, `:103` | 5 s and 3 s | Shared downloads stream starts with its first subscriber. The watchdog only GETs downloads if a cached job is active. The 3 s fallback starts on stream error. | Skips both GETs. Stream stays connected. |
| `appearance.ts:147` | 6 s | Shell reads appearance and applies changes. CSS and local storage updates happen on changes. | Skips. Also refreshes on focus/show. |
| `GuardBanner.tsx:39`, `:50` | 8 s | Shell reads guard status for the banner. | Slow, 15 s. |
| `CooldownHandoff.tsx:35`, `:49` | 60 s | Shell fetches cooldown state even with no visible banner. | Pause. |
| `ComputerTabs.tsx:33` | 60 s | App-bar computer switcher refreshes device list. | Skips. |
| `research-waiting.ts:38` | 60 s | Shared sidebar badge GETs pending research count while subscribed. | Skips. |
| `VersionWatch.tsx:37` | 3 min | Shell polls version/commit to detect stale assets. Also checks on visibility return. | Skips. |
| `UpdateButton.tsx:21` | 30 min | App bar reads update availability. Backend may check upstream. | Skips. |
| `PadHints.tsx:65`, `gamepad.ts:455` | Animation frames while a pad is available | Default listener setup. Reads buttons/axes and updates or scrolls on input. Loop stops with no pad and restarts on connection or focus. | Browser frame scheduling normally suspends this while hidden. |
| `ServerBusy.tsx:34` | 3 s | Only while server reachability is degraded beyond slow. Sends a local health probe. | Skips. |
| `PcDrop.tsx:42`, `Reconnect.tsx:74` | 15 s and 2 s | The PC-drop watchdog runs when a remote home exists and probes health. The reconnect screen polls restart/update state only during reconnection. | Skips. |
| `console-switch.ts:26–29` | After 3 s away, every 2 min | Console mode checks for a running game after losing focus. | This timeout is outside the hidden-interval wrapper. Console logic controls the loop. |

### Chat left open

| File and line | Cadence | What runs with an open conversation | Hidden |
| --- | --- | --- | --- |
| `pages/Conversation.tsx:267` | 5 s | Checks age of the live stream and reloads chat/stream after 25 s of silence. The separate 5 s stalled-turn clock at line 251 exists only while a turn is running. | Skips. |
| `packages/core/src/routes/library.ts:564` | 10 s per stream | Server sends a lightweight SSE heartbeat to an open chat stream, including an idle chat. Clears on disconnect. | Continues while connected, including during a game. |
| `chat/ChatHeaderTools.tsx:137`, `:206`, `:212` | 30 s each when idle. Commands use 3 s and add a 1 s redraw clock while running. | Fetches waiting chat timers and background command state. | Polls skip. Active 1 s clock can continue. |
| `chat/DeviceBadge.tsx:26` | 120 s | Reads the image device target even before deciding whether to show the badge. | Pause. |
| `standby.ts:38` | 4 s | Shared guard-status GET while a model menu or turn-status consumer is mounted. | Skips. |
| `ComfyChip.tsx:31` | 5 s | Chat chip reads local ComfyUI status. | Skips. |
| `UnityChip.tsx:45` | 3 s | Only when the configured Unity chip shows. Reads reload state. | Skips. |
| `chat/CacheChip.tsx:29` | 15 s, 1 s near expiry | Mounted with the chat chip. Refreshes local time to recalculate the prompt-cache expiry display. | 15 s skips. Near-expiry 1 s can continue. |

## Other recurring work with an activation condition

Core and Electron work here is independent of renderer visibility. Game holds affect the task or job as indicated. Renderer work is mounted only for the named feature. Its visibility follows the rules above.

| File and line | Cadence and work | Activation and game behavior |
| --- | --- | --- |
| `packages/core/src/inbox-runner.ts:2391–2397` | Git/task fetch cadence configurable, 5 min default. Space check and work loop each 5 min. | Enabled configured task inbox. Games defer eligible autonomous starts, with housekeeping still scheduled. |
| `packages/core/src/inbox-runner.ts:2304`, `:5458`, `:6608` | Batch API poll every 5 min, run guard every 30 s by default, queue retry every 15 s. | Batch service, live run or waiting queue respectively. Jobs remain subject to game holds. |
| `packages/core/src/external-agents.ts:287–288`, `packages/core/src/inbox-progress.ts:154` | Progress 20 s and external run discovery 60 s. Reads run state, sends progress, and spawns Git for the external watch, including a network fetch. | Open external runs and active inbox progress. No renderer or game pause. |
| `packages/core/src/background-commands.ts:345`, `packages/core/src/server/start-engines.ts:202`, `packages/core/src/chat-run-guard.ts:94` | 5 s free-RAM checks, 1 s download busy check, 30 s per-turn run guard by default. | Active commands, applicable download or chat turn. Download busy state includes games in editor Play. |
| `packages/core/src/hub-client.ts:1236`, `:1293`, `:1396–1430` | Pairing polls every 3 s until resolved. Connected link sends heartbeat 45 s, ping 30 s, diagnostics 10 min, quota 2 min, Claude work 5 min and approval snapshots 3 s. Reconnect uses backoff. | Pairing, enable and applicable opt-ins. Continues during games and while hidden. |
| `packages/core/src/tasks-sync.ts:406`, `packages/core/src/telegram.ts:306`, `packages/core/src/tunnel.ts:247`, `:292`, `:386` | Drive sync every 3 min plus backoff/events. Telegram uses a 50 s long-poll with 1–60 s retry backoff. Adopted tunnel child checked every 30 s. Startup reads tunnel logs every 300 ms until ready or the 60 s deadline. | Enabled and configured integrations. Window and games do not stop them. |
| `packages/core/src/journal.ts:344`, `packages/core/src/whisper.ts:552` | Journal capture defaults to 30 s when enabled, with a 15 min summary check. Whisper checks for idle servers every 60 s. | Journal opt-in and existing Whisper servers respectively. Journal capture has a user pause. |
| `packages/core/src/routes/remote-browser.ts:193–203`, `packages/core/src/remote-browser.ts:309`, `packages/core/src/routes/remote-desktop.ts:516` | Remote browser state 1.5 s, stats 30 s, ping 20 s, and capture checks 100 ms. Remote desktop capture 80 ms active and 500 ms idle. | Live remote sessions can continue with the desktop hidden. Remote browser suppresses frames when its view is hidden and lowers capture from up to 10 fps to 3 fps under game mode. |
| `packages/core/src/routes/disk-manager.ts:90` | 60 s reads of the updated drive index for a limited time after a fast scan. | Windows fast scanner only. Continues while hidden or playing. |
| `packages/core/src/server.ts:324`, `packages/core/src/server/build-extras.ts:340` | 30 s each. Reads model slot size from main server and checks worker idle duration for exit. | Self-work worker only. No renderer or game pause on these callbacks. |
| `packages/core/src/routes/canvas.ts:77`, `routes/decks.ts:37`, `routes/docs.ts:61`, `routes/sheets.ts:42`, `routes/task-inbox.ts:262` | SSE heartbeat 10 s per stream, 25 s for task inbox. | Corresponding open streams. Clears on disconnect. |
| `packages/core/src/plugins.ts:94`, `knowledge.ts:400`, `routines.ts:371` | Native file events. Plugin reload after 800 ms debounce, knowledge reindex after 5 s debounce, routine action after 20 s debounce. | Configured dev plugin directories, watched knowledge roots or enabled folder routines. Watcher stays attached while hidden or playing. |
| `apps/web/src/history-cache.ts:377`, `apps/web/src/phone-share.ts:147` | 5 min history deltas to IndexedDB and 60 s native share outbox retry. | Paired remote renderer and native share plugin respectively. Skips hidden ticks. |
| `apps/web/public/companion.html:107`, `apps/web/public/companion-quick.html:124`, `apps/web/public/sw.js:11` | Companion status every 10 s, active companion chat every 1.5 s, offline GET/reload retry every 4 s. | Companion pages or offline screen. Standalone HTML runs outside the main renderer interval wrapper. |

### Work added by leaving another screen open

These are the recurring reads and redraws that matter when the user leaves a feature surface open. Paths are relative to `apps/web/src/`. Each uses local API requests unless the work is described as a redraw or capture. None has an explicit renderer game pause.

| Surface | File, cadence and work | Hidden |
| --- | --- | --- |
| Computer and remote | `ComputerHub.tsx:93`, `:184` (2.5 s load metrics, 3 s hardware/links/model/version/settings). `ComputersMenu.tsx:47` (5 s devices). `ControlLive.tsx:78`, `ControlSurface.tsx:42` (2 s control snapshots). `RemoteViewer.tsx:56`, `:92`, `:260`, `:453`, `:514` have the viewer's status polls, clocks, and live-session checks. | Hub and menu work skips or pauses. Direct 1 s viewer callbacks can outlive visibility unless their connection/view check stops them. |
| Browser and engines | `BrowserDebug.tsx:92`, `BrowserPanel.tsx:146`, `:185` (2 s status/inspection). `ComfySection.tsx:22` (1.5 s backend state). `pages/NodesPage.tsx:95`, `:111` (15 s flows, 4 s backend check). `pages/UnrealPage.tsx:150`, `:185` (3 s while sync is busy, 5 s Unreal or 8 s Unity status). `engine/PlayTests.tsx:51` (600 ms while a play test runs). | Routine browser and engine reads skip or pause, active timeout follows the test. |
| Tasks and research | `pages/TaskInboxPage.tsx:186`, `:401`, `:717`, `:1016` (4 s, 3 s, 60 s, 3 s for mounted task subviews). `TaskBoardView.tsx:66`, `SelfWorkPanel.tsx:70` (5 s board/run reads). `pages/ResearchTab.tsx:106`, `:288` (20 s and 15 s research state). `RefreshNow.tsx:37` (30 s local elapsed-time redraw). | Skips or pauses. |
| Models, downloads and updates | `pages/Models.tsx:537` (10 s model-page refresh), `pages/DownloadsPage.tsx:87` (30 s drives), `pages/UpdatesPage.tsx:54`, `:148` (1 s active progress, 10 s ready state). `UpdateWaitList.tsx:34` (5 s blockers). `ModelJobsSection.tsx` in `settings/` at line 68 (4 s jobs). | Skips or pauses. |
| Health and settings | `AppMemoryCard.tsx:25` (10 s memory), `ProcessorCard.tsx:129` (5 s load, 1.5 s with steps), `DataDriveSection.tsx:39` (2 s drive), `HeavyFolderSection.tsx:39` (2 s storage), `GuardSection.tsx:30` (4 s guard). | Most pause. Guard slows to 15 s. |
| Games and study | `pages/GamesPage.tsx:96` (15 s status, 3 s busy). `pages/GameHelper.tsx:30` (5 s game-helper state). `StudyLive.tsx:43` (1 s live state), `StudyTogether.tsx:42–43` (5 s room state and 1 s redraw). `StudyMatch.tsx:58` (100 ms while the exercise clock runs). | Games polls pause. Study raw clocks below 1.5 s can continue. |
| Recording and media | `Mic.tsx:64`, `MeetingRecorder.tsx:36`, `StudyRecorder.tsx:97` (1 s elapsed clocks while recording). `PluginMicBar.tsx:114` (500 ms recording clock). `MediaExport.tsx:90`, `:95` (1 s during export, 3 s on retry). `MediaEditor.tsx:140`, `SoundEditor.tsx:107`, `ModelViewer.tsx:109` (animation frames for preview/playback). | Short clocks and timeout retries are outside the interval visibility guard. Browser ordinarily suspends hidden animation frames. |
| Guest and specialist screens | `GuestApp.tsx:194`, `:203` (15 s guest scene list and 2.5 s while the guest's render is busy). `pages/DesignCanvas.tsx:129`, `:135` (2 min design list, 20 s proposals or 5 s while rendering). `pages/PipelinesPage.tsx:175` (1 s active run). `pages/AvatarCamera.tsx:363`, `:451` (1 s avatar mode, 2 s native feed reconnection). | List/status polls skip or pause, except the short avatar mode interval. Active timeout loops continue under their job guards. |

## Changes ordered by expected idle savings

1. **Replace the tray fan-out and idle Escape poll with core events.** The tray can subscribe to activity, downloads, journal, remote-control and overlay changes, fetching the chat title at completion and rebuilding the menu only when its inputs change. An Escape state transition can register or release the shortcut immediately, with a short reconciliation timer only during active control. This targets six requests per four seconds plus the idle Escape request. Risk is a stale tray, lost finish notice or stale emergency shortcut after a restart. Re-send a full snapshot on connection and retain fail-safe release and control-session coverage.
2. **Share and back off process and GPU probes.** Feed Light Profile, the GPU guard and the CPU pool from shared samples where their metrics overlap. Prefer foreground/process notifications where available, backed by a slower idle scan. Keep the fast probe while models are loaded, when work queues, or when a resource hold needs to clear. Risk is delayed game detection or stale safety data. Require a fresh sample before loading a model and keep thermal protection at its active cadence.
3. **Send renderer status changes over one shared stream.** Activity, approvals, pairing and guard updates account for most frequent shell reads. Include overlay, remote control and downloads where signals already exist. Pause purely visual consumers while hidden and fetch a fresh snapshot on return. Risk is missing an approval, pairing request, or reconnect transition. Preserve delivery for time-sensitive requests and use sequence or snapshot recovery.
4. **Reduce diagnostic wakeups and avoid overlapping maintenance.** Measure the 20 ms event-loop monitor before deciding whether to lower its idle resolution. Stretch the 1 s desktop last-alive write and share its memory sample with the heap threshold check. Schedule retained-file cleanup, disk telemetry and big scans to avoid simultaneous walks. Risks are less precise lag and crash timing and later cleanup. Keep the free-space guard and pressure-triggered cleanup responsive, and hold new deep disk walks during games.
5. **Arm feature timers only while needed.** Use next-due scheduling for reminders and routines, setting/change events for empty or disabled queues, and live command/download events before starting a short fallback poll. Source watcher events already have debounce. Risk is mishandling time jumps, sleep/resume, or missed filesystem notifications. Recompute deadlines on wake and keep a sparse recovery sweep.
6. **Use existing activity for subscription quota updates.** Refresh from real Claude turns and explicit demand, with a longer idle fallback on signed-in systems. Risk is stale quota for dispatch and handoff. Preserve a freshness bound before those decisions. This has little benefit on systems without the CLI.
