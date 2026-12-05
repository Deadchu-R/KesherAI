# Work list (Roee and Claude)

Full backlog: see the 'Backlog:' sections at the end.

The running list of what is being worked on, what is next and what waits on Roee. Claude keeps it up to date after
every task (and tells Roee in the chat what changed). Status: ✅ done · 🔨 in progress · ⬜ next · 👤 waits on Roee.
Longer-term plans are in [FUTURE_FEATURES.md](FUTURE_FEATURES.md); research in [RESEARCH_LOG.md](RESEARCH_LOG.md).

- ✅ 04.12 Gemini code in the app (Roee: every system Gemini supports also lives in KesherAI): Tasks › Gemini code tab (task states, agents E–H last seen + prompts, add with eligibility, release, offer again, open PR/branch), phone/remote through the same routes, chat tool `gemini_code_status` + surface card, design boards `task-inbox-gemini-code.json`.
- ⬜ Render the 4 Gemini code boards on the PC (Design page) and publish; measure the `gemini-code` surface budget (`pnpm measure:surfaces`); a hub-side release of a lease would need a protocol change (not done).
- ✅ 04.12 Designs: "פרסם הכל לתיקייה" / "Publish all to folder" (Roee), in the Waiting to publish section: one batch writes every approved design to its own folder `<screen>-<task id>[-variant-<n>]` (board.html, meta.json with screen / new-change / task / variant / approved time / batch id, the screenshots that exist) and a top-level `index.json` with the batch id; result line (N written, M failed + reason) and the folder path with a copy button; variants of one task are all written, nothing merged or deleted; same `/api/design-proposals/publish-folder/all` route for the phone/remote; chat: tool `design_publish_status` opens a read-only status card (surface `design-publish`). "Publish folder" setting now checks the folder exists / is writable (probe write) and hints how to point it at a Google Drive for desktop folder (Claude reads it through its Drive connector, no folder grant). Not released; boards DesignsPublishAllToFolder + DesignsPublishFolderPanelView in scenarios/design-publish-batch.json (not rendered; no in-chat card board yet).
- ✅ 04.12 Google Drive for the batch: KesherAI already has a real Drive upload (Settings › Google sign-in, scope `drive.file`, `GoogleDrive.ensureFolder/uploadFile`, chat tool `drive_upload_file`), so the batch uses it: optional switch "Also copy every batch to my Google Drive" (off by default, needs the sign-in) uploads `KesherAI designs/<batch id>/<design folder>/<files>` + index.json, a new folder per batch and design (nothing overwritten); a failed upload is shown and never undoes the local batch. No new OAuth, no new scope, no new stored token. Needs Roee: sign in to Google in Settings, turn the switch on, then Claude reads "KesherAI designs" with its Drive connector.
- ⬜ Drive upload follow-ups (not needed now): reuse one Drive folder per design across batches (update instead of new copy; needs the file ids stored), resume a half-uploaded batch, a Drive link per design on the card. Option rejected: asking for the wider `drive` scope or a service account (more access than the designs need).

## E2E flakiness (28.11)
- ✅ (28.11) e2e flakiness: the first answer is held by the fake model (`arm()`/`release()`) so the live line and the queue are seen on any machine, every element wait has a 3x ceiling (`T()`), the fixed 1.5 s sleeps wait on the page instead, and a 502 from `/api/hub/` (no internet) is a note, not a failure. Ran 3 times in a row.

## Night 29→30.11 plan (Roee 20:39; until 07:00)
Rules for tonight (Roee): research ONLY through Gemini (KesherAI# chats + the research reader); a task whose research is
missing is skipped until morning. At most 2 Claude helpers at a time. One release in the morning (~07:00), plus a test
build only if a fix must be checked on the PC. May open Unity / Unreal through KesherAI for tests and must close them.
Fast CPU model (gate) and the Gemini research reader turned on on the PC tonight. No artifact updates 00:00–10:00
(last design-doc publish before midnight).
1. ⬜ 21:00 release 0.6.527 (in progress) → install → chat checks → Roee tries Google sign-in in the pane.
2. ⬜ Travel tool finish (helper, spec ready): "needs a key" bug, Travel page tabs, depart×return grid with direct month
   navigation, browser flight sources, advanced filters + option cards (adventurer / long stopover / ±days / weather).
3. ⬜ Long-turn speedups (helper): date in every message, run_command never waits for stdin, Hebrew per step,
   compaction from the real slot size; then re-run the Portugal trip question on the PC and compare (was 10 min).
4. ⬜ Live scene view ✅ S5 (server downscale for the phone); ✅ S6 benchmark tool built (1.12); ⬜ run it on the PC with Unity, then Godot (Unreal gives no picture).
5. ⬜ Engine agents on a real Unity project (material + level jobs) through KesherAI; Qwen eval harness run on the PC.
6. ⬜ Connectors: KesherAI's own hub connector end-to-end from a KesherAI chat (docs/CLAUDE_CONNECTOR.md).
7. ⬜ Gemini prompt-generator kinds "code" and "design" (no new research needed: internal).
8. ⬜ KesherAI ships a release itself — trial on the morning release (Claude watches every step).
9. ⬜ Security + performance scan (due after the 5 releases since the last scan).
10. ⬜ Morning: design-doc publish ~10:00 with tonight's boards; morning report.
Skipped until their Gemini research arrives: GitHub sign-in from the browser (OAuth device flow), shared travel key
service (Travelpayouts terms), Unity-like workspace, phone's own model, models as a team, ideal local model.

## Night 28→29.11 plan (Roee 21:47; artifact next at 07:00)
1. ✅ Release 0.6.516 installed; chat checks 14/15 (english-reply answered in Hebrew). ⬜ re-queue the failed research
   (r-05 scene view, r-07 connectors: deferred on a DuckDuckGo block).
2. ✅ Local model comparison (no 35B-A3B on the PC; compared what is there, 15 chat checks each, 28.11 22:40–23:00):
   Qwen3.8-27B-UD-Q4_K_XL 15/15 in 181 s · Qwen3.6-27B-Q4_K_M 14/15 in 249 s · gemma-4-31B-it 14/15 in 179 s
   (english-reply: no final answer). Qwen 3.6 restored as the loaded default; suggest Qwen 3.8 as default to Roee.
   ✅ english-reply fix: the chat-context block now ends with "reply in the language of the message after this block".
3. ✅ Category 2 close: the 3 old gap rows were already built (C9 MediaView, C11 FileChips, C12 MemoryChip); e2e phone
   flakiness fixed (1ff22f7: two opens of one chat made two sessions; fake model holds its first answer); Word warning
   redo merged (r-20261128-08, cleaned up by the lead, 60f6950). Left: a cold first e2e run can still time out on the
   Unity stand-in (68 s vs 25 s warm, 1 of 3 runs on 28.11) — give the first page load a longer wait.
4. ⬜ Category 3: ✅ sound Cut / Normalize / Silence / Speed + sound mode in the phone editor; ✅ Text and Music in the phone
   video editor (28.11, `media-sound.ts`, `SoundEditor.tsx`, `MediaOverlays.tsx`; boards ChatSoundSurface, PhoneMediaEditorSound/Text/Music);
   ✅ plugin `ui.surfaces` + notes example; ✅ Study / whiteboard / plugin panels from a chat card; Word export
   ✅ Word export of an older version (`export.docx?version=`, 28.11); ✅ Blueprint: Unity Shader Graph + Godot graphs (28.11); ✅ size measure of every surface (`scripts/measure-surfaces.mjs`, `pnpm measure:surfaces`; budget test `surfaces-budget.test.ts`; gzip beyond the chat page, 28.11: chat page 499 KB, doc/sheet/deck 36, word 39, image 8.3, video/sound 7, code 4.6, blueprint 3.3, model 3.1, scenes 2.8, page 1.9, editors 2.1, control 1.0; the doc surface was in the chat bundle and is lazy now)
5. ⬜ Releases in sets (~every 3 h): ✅ 0.6.517 (28.11 ~23:50), 0.6.518 by morning; security scan after 5 releases (next at 0.6.519).
   ✅ Security/performance scan after 0.6.519 (29.11, SECURITY_REVIEW.md): Word lossy scan ReDoS + zip cap, dispatcher
   engine leak on concurrent model switch, one measure at a time, run guard 26 → 3.7 ms per 1 MB step.
   ✅ (low, from the scan, 29.11) the dispatcher's run-results and decision rows are kept in memory (`CappedJsonl`,
   packages/core/src/dispatch-runs.ts): loaded once, appended in memory and on disk, same cap; test in dispatch-runs.test.ts.
   ✅ (low, from the scan, 29.11) `markOldRunChats` (packages/core/src/runs.ts, wired in server.ts) marks a chat only when
   its title matches AND its folder is the inbox's `ocgo-/gcli-<task id>-<n>` worktree of a task the inbox still saved
   (`madeByInbox`); no tasks known = nothing marked and no marker, so it retries at the next start. Test in runs.test.ts.
6. ⬜ When research comes back: insights to Roee, tasks in WORK_LIST, design boards rendered (published at 07:00).
7. ⬜ 07:00: design doc + full night report.
8. ⬜ Everything above done → keep going down the category order (4: task inbox and agents on the PC incl. the
   dispatcher, 5: live scene view, 6: game engines, 7: travel, …) without stopping (Roee 21:54).

- ✅ Chat checks share the GPU with the run guard's rescue hints (29.11: 15/15 but 374 s vs 181 s — two OpenCode Go
  tasks were being rescued by the local Qwen at the same time; 55-62 tok/s, so the engine itself was fine). While checks
  run: hold rescues (or send them to the free cloud models), and record "the card was busy" on the result when it was.
- ⬜ GhostCLI paid month until ~mid-January (not a trial). Success by hour so far (42 tries, Israel time): 18-21 best
  (7/9), 03-06 worst (0/5); availability ~61%, runs ~23% done. By-hour card + hour-aware dispatcher: r-20261129-07.

## Order of work by whole categories (Roee 28.11 11:42)
**Roee 30.11 16:04 — moved to the top, before 1:**
0a. **Autonomy** (most important): research queue fills itself (loop 5/5), updates install themselves by component (4/5),
    self-release from dry-run to real, GitHub sign-in on the PC so PRs/auto-merge run (blocked: "No GitHub account is
    connected" — Roee signs in once in Settings › GitHub), Deep Research reports read from the chat, visible agent overlay.
    **PC Health as a full disk manager** (Roee 1.12, critical; research: docs/research/gemini/gemini-2026-12-01-kesherai-pc-health-a-full-disk.md):
    - ✅ Phase 1 (disk-rules.ts, disk-index.ts, disk-fix.ts, routes/disk-manager.ts, DiskManager.tsx, board pc-health-disk-manager.json):
      whole-drive index (parallel walker, cached, browse any folder instantly, also phone and chat via the Health page surface);
      recommendations with Hebrew/English reason and risk (safe/check/never); never-delete guard (Windows, Program Files, user folders,
      WSL/Docker/.vhdx, pagefile); one-tap fix (safe = deleted, rest = confirm + 7-day quarantine with undo); one UAC helper built only
      from a fixed list of system places; ledger of every action.
    - ⬜ [L] Rust `kesher-disk-scan`: elevated raw NTFS $MFT reader (one UAC, whole drive in under 3 s) producing the same DiskIndex (`engine: "mft"`), walker as fallback; measure first: cold 1M-file scan time and peak RSS (<120 MB).
    - ⬜ [M] USN journal tail (FSCTL_READ_USN_JOURNAL): live "what just grew" and incremental index updates without rescanning.
    - ✅ [M] (disk-snapshots.ts) Snapshots in SQLite (`scans`, `dir_nodes`, 4 levels): "fastest growing folders" and "what ate 40 GB since Tuesday" from the index (replaces the two-scan compare in big-folders.ts).
    - ✅ [M] (disk-auto-clean.ts) Tier 1 automatic cleaning of `safe` places below a free-space threshold (<15% or <30 GB), with a phone note of what was freed; off by default until Roee turns it on.
    - ✅ [M] (disk-win-tasks.ts) Windows handlers: `cleanmgr /sagerun`, `DISM /StartComponentCleanup` (WinSxS), Windows.old, hibernation off, inside the same single elevated helper (fixed command list, no free text).
    - ✅ [M] (disk-vhdx.ts, DiskWinTools.tsx) WSL / Docker vhdx: "compact" (wsl --shutdown, then Optimize-VHD / diskpart compact vdisk, only after the person approves stopping WSL) and "move to another drive" (wsl --export/--import); NEVER delete.
    - ⬜ [M] CleanerML / winapp2.ini-compatible rule import (declarative rules beyond the built-in table) and dev-artifact detectors with real project checks (a .uproject next to Intermediate, package.json next to node_modules, git state).
    - ✅ [S] (disk-explain.ts) AI unknown-folder explainer: for a big folder no rule knows, send only the anonymised folder name, parent pattern, extensions and age spread to the model; answer owner + safe_cache / rebuildable_dev / user_data (never file contents).
    - ✅ [M] (treemap.ts, DiskTreemap.tsx; the phone alert opening it is still open) Canvas squarified treemap synced with the folder list, growth badges (+18 GB this week), "Reclaim X GB" card; drive-full alert on the phone opens it.
    - ✅ [S] (disk-dupes.ts; hardlink option and media/ISO review in the chat still open) Duplicate finder limited to chosen folders (same size, then first/last 4 KB, then hash), hardlink option; large media / old ISO review in the chat.
    - ✅ [S] (disk-tools.ts) Chat tool so the model can read the index (`disk_browse`, `disk_recommend`) and ask the person to confirm a fix; the Health page card in the chat already shows the manager.
    - ⬜ [S] Other drives (D:, E:) and per-drive index; macOS/Linux scan root and rules (getattrlistbulk, ~/Library/Caches, ~/.cache).
    **Lead chat as the manager** (Roee 2.12; docs/LEAD_CHAT.md; research: docs/research/r-20261202-14.md; stage 2 built: pin + badge, live feed, panel,
    approval cards, check before add, channel to Claude `kesher_lead_inbox` / `kesher_lead_reply`):
    - ✅ [S] Size and priority guess on each proposal (important new task vs. noise): `leadEstimate`, shown as chips on the proposal card.
    - ✅ [S] A task that failed on most providers goes to the Claude channel by itself, with its id and last failure (`sendFailedOnMost`, 3 executors).
    - ✅ [S] Alerts to Claude when failures repeat (X failures in a window, or one provider X in a row; one summary per window and kind: provider limit / our guard / model no-output) and a failed GitHub release build or security check; Settings > Task inbox > "Alerts to Claude" (off by default). lead-alerts.ts.
    - ✅ [S] "Task too big" goes to the Claude channel when the quota guard stops Claude Code (`sendTooBigForClaude`, once per task).
    - ✅ [M] Daily summary card (what finished, what waits for Roee) from the live data (`buildDaily`, `DailyCard`; typed "סיכום יומי").
    - ✅ [M] Check before add also against docs/research titles (INDEX.md), not only the queue ("כבר נחקר: r-… · …").
    - ✅ [M] Proactive approval cards: stuck task (Stop), expiring quota (Claude week resetting unused: Run), a release waiting (Install now); "Later" per device.
    - ✅ [M] Chat surfaces (surfaces.ts) for the panel and the approval cards, with the design board (`lead_status` tool → `lead-status` surface, board LeadChatSurface).
    - ✅ [L] A morning pass over the board that proposes re-ordering (priority against the category order), splitting (size L / huge goal: goes to Claude's channel) and closing (duplicates, 45 days stale), as approval cards; once a day at a set time, off by default, proposals only (`lead-morning.ts` shared + core, `MorningCards`, Settings > Task inbox > "Morning pass").
    - ✅ [S] Short memory of Roee's answers (approve 30 d / reject 90 d / later 20 h, 200 entries, task ids only, `lead-morning.json` on the PC) so the same proposal is not asked twice.
    **Kesher Companion** (Roee 1.12; research: docs/research/gemini/gemini-2026-12-01-kesherai-0a-a-separate-tiny-ke.md): a tiny separate
    tray program that keeps running when KesherAI is closed; stage 2 wraps the official `claude -p` (no token scraping, never touch `~/.claude`).
    - ✅ Stage 1 (packages/companion, apps/web/public/companion.html, pages/CompanionPage.tsx `#/companion`, routes/companion.ts, board
      tools/design/scenarios/companion.json): tray (PowerShell NotifyIcon, no extra runtime: KesherAI's own exe run as Node), single instance,
      start / stop / restart / repair / update (feed + sha512 + the 5 GB space guard) / open, health (process, API, version, C: free), watchdog
      (backoff 10 s / 30 s / 2 min, 3 an hour, notice), local API + MCP endpoint on 127.0.0.1 with a key, KesherAI passes the phone's calls on
      (`/api/companion/*`), installer shortcut + opt-in "Start with Windows" (installer.nsh, kesher-companion.vbs).
    - ⬜ [S] Check on Roee's PC: tray icon + Hebrew menu in PowerShell 5, installer closing the Companion and starting it again after an update
      (WMI start), watchdog restart after killing KesherAI; then idle RAM (target <30 MB; measure PowerShell tray + Node-mode Electron).
    - ⬜ [M] Reach the Companion from the phone while KesherAI is down: sealed command poll to the hub (same pairing as hub-client.ts), commands
      `companion-open|update|repair`; until then the phone calls it through KesherAI (`/api/companion/*`) and Claude through MCP on the PC.
    - ⬜ [S] Entry points: a link to `#/companion` in the sidebar/Apps and PC Health, and a chat surface (card + panel, surfaces.ts) for it.
    - ⬜ [S] The Companion restarts itself after an update (its files change under it) and KesherAI's own in-app update starts it again too.
    - ⬜ [M] Native tray: Rust `tray-icon` + `tokio` (research: 15-25 MB RSS) replacing the PowerShell tray; needs the Rust toolchain in CI; the
      menu (tray.ts `trayMenu`) and the API stay. macOS / Linux: process finder, tray (menu-bar / AppIndicator), autostart, installer.
    - ⬜ [M] Stage 2 (`chat` stub): `ClaudeCliRunner` (`claude -p --output-format stream-json`, `--allowedTools`, hard timeout, no orphans).
    - ⬜ [M] Stage 2: SQLite `HandoffManager` (<800-token rolling handoff, optional `--resume`).
    - ⬜ [S] Stage 2: approved folders + Approve/Deny card on the phone for write/shell actions; quick-chat hotkey window.
    - ⬜ [S] Move the pure update helpers (compareVersions, installSpaceError, expectedSha512) to one shared file the app and the Companion both
      use (today copies, kept equal by packages/companion/src/updater.test.ts); add packages/companion/package.json to the release version bump.
0b. **Remote control of the PC with several monitors** (was far future): pick a monitor, switch, the phone sees and drives it.
   - ✅ Monitor list (Electron screen: bounds, DPI scale, primary, numbered left→right), live: a key on each picture
     changes when monitors are added/moved/rescaled and the phone reloads the list (apps/desktop/src/displays.ts).
   - ✅ Per-monitor capture (desktopCapturer, JPEG, only the chosen monitor sent) and "All" (the whole desktop).
   - ✅ Taps per monitor: (x/w, y/h) of that monitor, negative offsets and mixed DPI (Windows dipToScreenRect); a tap on a
     gone monitor does nothing. Fixed: whole-desktop taps multiplied by the picture scale instead of dividing.
   - ✅ Phone picker: 1 2 3 ★ + All above the picture, ▦ small live pictures (3 s, only while open); boards in
     tools/design/scenarios/remote-monitors.json (not rendered yet).
   - ✅ PC bar "📱 Controlled from the phone · Disconnect", always on top on the controlled monitor, out of the pictures.
   - ⬜ Real-device check on Roee's PC + phone: 2+ monitors, a monitor left of the main one, 150 % + 100 % mix.
   - ⬜ Trackpad mode (relative cursor, default in the research) next to direct touch; pinch-zoom with inverse mapping.
   - ⬜ "Pull the focused window here", follow-the-cursor switching, virtual display when monitors are off.
   - ⬜ Native capture + hardware H.264 over WebRTC (Rust napi-rs addon; research L task) when JPEG pictures are too slow.
   - ⬜ Remote control as a chat surface (every page inside the chat).
0c. **Approvals from a watch** (Wear OS, was far future): approve / deny / run from the watch.
   - ✅ Light path (30.11, research docs/research/gemini/gemini-2026-11-30-approvals-from-a-wear-os-watch.md): the
     phone's ask notifications bridge to a Wear OS watch with no watch app: inline one-tap buttons (WearableExtender),
     the question line as the short text, gone when the 15-min codes expire (ttl) or answered elsewhere; a high-risk
     ask (askRisk: dangerous command, sensitive step, screen control) keeps Approve on the phone only — the watch gets
     Deny + "Open on phone", ntfy gets Deny only; a late tap shows "Already answered" on the watch. Board: scenario
     watch-approvals.json (not rendered yet). Needs a check on a real watch with the next phone build.
   - ⬜ Native Wear OS app (research Tier B, [L]): kesher-wear module (Compose for Wear, Data Layer, hold-to-approve,
     wrist-lock), then a Tile + complication with the pending count [S]. Needs the Android SDK build; not started.
   - ⬜ Number match for high-risk asks (2-digit code shown on the PC) — after the native app.
Finish one category, release it as a set, then the next. PC agents take the small items of the category in progress.
1. **Check what shipped today** (0.6.511): chat checks re-run (was 11/15), web search re-timed (was 37 s / error),
   every in-chat tool tried on the real phone over remote, 3D part tap with a GPU, real video playback.
2. ✅ **DONE (Roee 3.12)** **Like Claude, finished**: open-todo check scenario, prompt budget + cache hit tracking, JSON-grammar retry, stop
   background commands on low memory, 27B-vs-MoE advice, audit the old gap rows (media view, download chip,
   "remembered" chip).
   - ✅ 27B-vs-MoE (29.11 16:00–16:13, 0.6.525, 15 chat checks each): Qwen3.8-27B-UD-Q4_K_XL 15/15 in 288 s ·
     Qwen3.6-35B-A3B-UD-Q4_K_M (MoE) 14/15 in 282 s (ask-first: wrote a file before asking). Same speed on these
     short checks, one fail → Qwen 3.8 stays the default; the MoE is kept as a choice for long answers (measure tokens/s).
   - ✅ (29.11) Prompt budget + cache hits: the answer's token line shows "cache n%" and now "context n%" (phone
     too); each main call records the stable-prefix size and window (usage event `prefix`/`window`); the log warns once
     per chat which prefix block changed (agent/prefix-watch.ts, session.ts watchPrefix); Usage page: prompt cache per
     model over 24 h (coach.ts cacheByModel, routes/coach.ts, Usage.tsx CacheCard). Parsing of the three shapes was
     already there (openai-compatible.ts readUsage, anthropic.ts).
   - ✅ (29.11) JSON-grammar retry: one shared helper core/ask-json.ts (one retry with `json_schema` forced and a
     repair note, then the old fallback), used by gate/classify.ts, gate/plan.ts, gate/gate-turn.ts, dispatch-ask.ts;
     tool-call arguments already had theirs (session.ts repairBrokenArguments).
   - ✅ Stop background commands on low memory: already built (core/background-commands.ts watchMemory /
     stopForMemory: newest first, the chat is told; only the agent's own background commands are in that list, so
     engines are never touched; tested in background-commands.test.ts).
   - ✅ (29.11) Open-todo check scenario: `todo-open-end` with the `doneGateNudged` check (chat-checks/).
   - ✅ Audit of the old gap rows (done 28.11, checked again 1.12): media view = `MediaView.tsx`, download chip =
     `FileChips` in it, "remembered" chip with undo = `chat/MemoryChip.tsx`; all built and wired (details in the 28.11
     audit line below). Category 2 has no open item left; nothing skipped for missing research.
   - ✅ (29.11) A chat never ends silently: a step with no text and no call (only thinking) is asked once more, then
     shows "The model returned an empty answer — try again" (he/en); a tool call written inside the thinking runs; an
     unknown tool gets a clear result; a not-yet-loaded tool runs and loads. Travel words + "לוח מחירים"/"הוסטל".
3. ✅ **DONE (Roee 3.12; the encoder and panel-time measure runs on real devices stay as an optional later check, not blocking)** **Tools in the chat, finished**: sound tools (Fade/Gain → Cut, Normalize, Silence, Speed) + sound mode in the phone
   editor, Text/Music in the phone video editor, control card for browser steps, Word layout warning + export of an
   older version, Study pages / whiteboard / plugin panels from a chat card, plugin `ui.surfaces`, Shader Graph and
   Godot graphs in the Blueprint surface, the size/speed measure.
   - ✅ (30.11 check) already built: sound Cut/Normalize/Silence/Speed + sound mode (`SoundEditor.tsx`), Text/Music in the
     phone video editor (`MediaOverlays.tsx`), control card for browser steps (`BROWSER_LIVE_TOOLS` in control-surface.ts),
     Word layout warning (`wordNeedsConfirm` in WordPanel) + older-version export, Study/whiteboard/plugin panels from a
     card, plugin `ui.surfaces`, Shader Graph + Godot VisualShader in the Blueprint surface.
   - ✅ (30.11) encoder switch (video-encoder.ts, Settings › Computer › Video encoding), size/speed measure (registry
     10.2 KB gzip + budget test, `surface-timing.ts`), plugin `surface.selection`/`surface.saved`, model-written page
     links open in the panel + Study buttons stay in it. Boards: SettingsVideoEncoder, SettingsVideoEncoderFallback,
     ChatPluginSurfaceSaved, ChatStudyLinkCard (scenarios only, not rendered).
   - ✅ measuring tools (1.12): Settings › Computer › Video encoding has "Measure encoders" (`POST /api/media/encoders/bench`,
     packages/core/src/encoder-bench.ts, tested: a synthetic 10 s 1080p clip per working encoder, seconds, × real time,
     whole-processor CPU %, this computer only) and "Panel open times" (reads this browser's `surface-timing.ts`, so the
     phone over remote shows its own). ⬜ run them on the PC (idle, then with a game running), a weak laptop and the phone.
   - ✅ (30.11) slim the surface registry under 5 KB: 10.2 → 3.0 KB gzip (readers in surface-readers.ts, loaded on first use; budget test now 5 KB); ✅ (1.12) live/static switch for plugin cards (⏸/▶ on the card, kept per surface: `readCardLive`/`writeCardLive`, static = no frame), ✅ a plugin tool returning an address (`surfaceAddress` / `surfaceResult` in `@kesher/plugin-sdk`, read by the chat like any result); ⬜ measure on device (needs the weak laptop and the phone over remote; not done here).
4. **Live scene view in the chat** (research r-20261128-05): live picture from the engine, "live view" and "model sees
   the view" switches.
   ✅ Research r-20261129-04 (Gemini, web, docs/research/r-20261129-04.md): image cost per provider (OpenAI 32 px patches,
   `detail` omitted = original on GPT-5.5 → send `high`; Anthropic ≈ w×h/750, long edge ≤2,576; Gemini 258 tokens per
   768 tile). Competitor UX and capture costs not found → measure ourselves. Tasks:
   - ✅ S1 boards (SceneLiveViewDesktop, SceneLiveViewPhone, SceneLiveViewNoEditor, SceneLiveStepPair in tools/design/scenarios/scene-live.json; not published yet). ✅ S1 done: the live view pane at the top of the scenes panel (SceneLive.tsx, logic in scene-live.ts; "live · N fps" badge, no-editor placeholder).
   - ✅ S2 "live view" switch in apps/web/src/SceneLive.tsx (stops polling when hidden/off/closed; on for desktop, off on the phone with a one-line reason; `engineOnly` on /api/games/screenshot never falls back to the whole screen).
   - ✅ S3 "model sees the view" switch: on for local, off for cloud, token cost shown; the newest frame (≤1024 px, JPEG) goes with the next message (scene-frame.ts, taken in pages/Conversation.tsx).
   - ✅ S4 (29.11 self-work, finished 30.11) per-step image budget: one after-frame by default, "Before and after each step" switch for a pair (scene-frame.ts, SceneLive.tsx); older frames leave the history when a new one comes; every model call's `usage` event logs the pictures it carried (`images`, session.ts recordUsage + debug line), and the answer's tokens line shows "🖼 N/step" (answer-tokens.ts, Conversation.tsx; tests answer-tokens.test.ts, session.test.ts).
   - ✅ S5 phone (29.11): the server shrinks each frame before sending — remote (hub/tunnel) or `?w=` gets a JPEG at that width (default 960 px, quality 60; `?format=webp`), this computer keeps the full PNG; `sharp` with a pure-JS fallback (packages/core/src/phone-frame.ts, /api/games/screenshot; tests phone-frame.test.ts, games.test.ts). H.264 only after measuring over Tailscale (S6).
   - ✅ S6 tool (1.12): the benchmark itself is built: `POST /api/games/screenshot-bench` (packages/core/src/routes/games.ts,
     capture-bench.ts; tests capture-bench.test.ts) takes the engine's picture N times in a row at 720p and reports fps,
     latency (median/p95/worst), size, the core's CPU and the card's load (nvidia-smi); "Measure capture" button in the live
     view (SceneLive.tsx, PC only). ⬜ Run it on Roee's PC: Unity (open project with the bridge), then Godot; Unreal gives
     no picture yet, so it reports that instead of a number. Write the numbers here, then decide on H.264.
   - ✅ (29.11) GhostCLI runs at its good hours: durable per-band stats (`relayHours`, decay 0.97/day, migrated from the log), good/weak/unknown rule, tasks wait or move elsewhere in a weak band, setting `ghostcli.goodHoursOnly` + manual `ghostcli.hours`, card section with 8 toggles (packages/shared/src/task-inbox.ts, packages/core/src/inbox-runner.ts, apps/web/src/settings/GhostCliHours.tsx; tests relay-hours.test.ts, inbox-ghostcli-hours.test.ts).
5. **Task dispatcher on the CPU + its chat** (research r-20261128-06), with the phone model as the organizer.
6. **The phone's own model** (Gemini Nano / LiteRT) as a provider when the PC is offline.
7. **Travel assistant** (Roee moved it up 28.11 11:57): flights price calendar, stays and tours as three separate chat
   systems (spec in "Travel assistant — Roee's spec").
8. **Every Claude connector and plugin** (research r-20261128-07): remote MCP with OAuth, .mcpb, Claude Code plugins,
   first test with KesherAI's own Claude connector.
   Research r-20261129-05 (Gemini, 29.11) came back thin (no tasks, weak sources): redo on Antigravity with Roee's Run tap,
   or split it into 3 small asks (remote MCP OAuth for a desktop client; .mcpb; Claude Code plugin layout).
9. **Phone & hub**
   - ✅ (29.11) "פתח את הדפדפן של המחשב / Open the PC's browser": the owner's paired phone drives KesherAI's browser pane
     live (CDP screencast ≤10 fps, only while visible; taps, swipes, text via insertText incl. Hebrew, keys, address,
     back/reload, 2× zoom), never logged; the model's browser tools wait while it does; the desktop pane shows a note;
     Chrome user agent without "Electron" so Google sign-in works; Browser tile in All tools (#/browser, also in the chat).
     `packages/core/src/remote-browser.ts`, `routes/remote-browser.ts`, `browser-bridge.ts`, `apps/desktop/src/user-agent.ts`,
     `browser-pane.ts`, `main.ts`, `apps/web/src/RemoteBrowserView.tsx`, `pages/BrowserPage.tsx`, `BrowserPanel.tsx`;
     tests `remote-browser.test.ts`, `user-agent.test.ts`; board `tools/design/scenarios/remote-browser.json`.
   - ⬜ Check on Roee's phone: sign in to Google in the pane from the phone (Hebrew keyboard, 2FA prompt).
   - ✅ (29.11) Every ask reaches the phone with THE QUESTION and answer buttons (one-time codes, 15 min, single use,
     phone unlocked): Antigravity / Claude Code waiting for Run → "▶ הרץ / Not now" through answerRun (also the first
     wait, not only next-in-line); approvals (commands, downloads, consent) → Approve / Deny; ask_user (≤3 options) and
     sign-in cards → their options; answered elsewhere → cleared on the phone, a late tap says "כבר נענה"; labels in the
     phone app's language (fallback he); ntfy keeps no text without includeText. `packages/core/src/ask-note.ts`,
     `notify.ts`, `inbox-runner.ts`, `routes/system.ts`, `server/build-inbox.ts`, `server/build-remote.ts`, `auth.ts`,
     `routes/notifications.ts`, `apps/web/src/phoneNotify.ts`, Android `ActionReceiver.java`; tests `ask-note.test.ts`.
   - ⬜ Check on Roee's phone after he updates the app (Run / Not now, Approve / Deny, an ask_user choice, clear on answer).

## The phone's own on-device model (Roee 28.11 10:56)
OnePlus 13 (and many recent Android phones) ship Gemini Nano through Android AICore; third-party apps reach it with
the ML Kit GenAI Prompt API (on-device, offline, no cost per call; OnePlus 13/13s are on Google's supported list,
nano-v2). The phone app is Capacitor (apps/android, plugins/), so this is a small native Kotlin plugin.
- ✅ Research (r-20261129-03, docs/research/r-20261129-03.md): ML Kit GenAI Prompt API `genai-prompt:1.0.0-beta4`
  (beta, API 26+, Gemini Nano): checkStatus/download states, streaming, up to 10 images, Structured Output (JSON) for
  the task actions, close() on destroy, prefix caching. Unverified: Hebrew quality, tokens/s, context, battery. Capawesome
  already ships a Capacitor GenAI Prompt plugin (checkStatus/download/generateContent/stream) — wrap it, don't rewrite.
  - ✅ P1 (30.11) boards PhoneModelAvailability, PhoneModelChat, HubTaskChatPhoneModel in tools/design/scenarios/phone-model.json (not published yet).
  - ✅ P2 (30.11) `OnDeviceModel` Capacitor plugin in apps/android/plugins/llm (OnDeviceModelPlugin.java + GeminiNano.kt, ML Kit `genai-prompt:1.0.0-beta4`, no new npm package): status, download (progress), generate with streaming (first-text ms), stop, close. App minSdk raised to 26 in the Android workflow (ML Kit needs it). Not yet built on CI: check the first APK build.
  - ⬜ P3 benchmark on Roee's OnePlus 13 through the app: first token, tokens/s, Hebrew answers, battery/heat. ✅ (30.11) the measuring code: "Measure" on the Gemini Nano card in the phone's models (local.html; fixed en/he questions in BENCH_PROMPTS, benchSummary in packages/shared/src/phone-model.ts). Left: run it on the phone.
  - ✅ P4 (30.11) Gemini Nano in the phone's own chat (local.html: card at the top of the models, `nano:gemini` chat, answers streamed; opens by itself when nothing else is usable), setting "when it answers": only when the computer is offline (default) / always / never (`shouldUsePhoneModel`).
  - ✅ P5 (30.11) the hub's Tasks chat in the phone app runs on Gemini Nano while the PC is off (or always): same TASK_CHAT_SYSTEM + board lines, `parseModelReply` keeps only the fixed actions; changes are drafts (never applied on the phone) whose message goes to the PC's own task chat when it is on, so the PC proposes again and its rules decide; "What runs now?" from the last board without a model (apps/hub/page/task-chat.ts, phoneTaskChat in packages/shared/src/phone-model.ts). ML Kit's typed Structured Output not used (needs Kotlin types); later if Nano's JSON is weak.
  - ✅ (1.12) P6 pure parts: `notificationDigestPrompt` (quoted one-line data, newest 20, injection-safe instruction) and the ModelRouter `routePhoneModel` (PC → Nano → llama.cpp → none, per setting and need) in packages/shared/src/phone-model.ts, tested. ⬜ P6 the rest, notification summaries/translation (not small: needs the notify plugin to hand notification text to the page; after P3 shows Nano is good enough); P7 voice-note tidy-up (needs speech-to-text first; the Prompt API takes no audio).
  - Research r-20261130-66 (Gemini, 30.11) prefers llama.cpp + GGUF (Gemma-3-4B / Qwen2.5-3B) with a JNI bridge, a ModelRouter and GBNF tool calls: inbox tasks r-20261130-80..84. Gemini Nano went first (no download, no native build); the llama.cpp path stays for phones without AICore and for grammar-held JSON. ⬜ The JNI bridge, GGUF download and GBNF (r-20261130-80..84) are native work that cannot be built or tried here; the router already names `llama` so the page can use it once that plugin exists. ⬜ P3 (OnePlus 13 run) needs the phone.
- ⬜ Then: a Capacitor plugin `OnDeviceModel` (available? download state, prompt with streaming) and a "Phone model"
  provider in the phone app, used when the PC is unreachable: quick chat answers, the Tasks-page chat (read-only
  questions, drafts of new tasks to send when the PC is back), summarize/translate notifications and messages,
  voice-note to text tidy-up. Settings: on/off, "only when the PC is offline". Every platform: iOS has Apple's
  Foundation Models on-device API — same provider shape (later).
- ✅ The phone model as the task organizer: already built (audited 1.12). The hub page's Tasks chat (`apps/hub/page/task-chat.ts`,
  the same page in the phone app and over remote) answers on the phone's own model through the `OnDeviceModel` plugin when
  the setting says so (off / only when the PC is off / always: `shouldUsePhoneModel`), from the last board the PC sent;
  `phoneTaskChat` (packages/shared/src/phone-model.ts, tested in phone-model.test.ts) maps the answer to the same fixed
  action list, checked against that board; changes are kept as drafts and `syncDrafts` sends each to the PC's own task chat
  when the PC is on, where it proposes again and Apply happens under the PC's rules. ⬜ only the real-phone check (P3).
  (Original spec, Roee 28.11 10:59:)
- (done, see above) The phone model as the task organizer (Roee 28.11 10:59): in the phone app (remote and the hub view), the Tasks
  chat can run on the phone's own model (Gemini Nano / the loaded LiteRT model) instead of the PC's CPU model — always,
  or only when the PC is offline. It maps the user's words to the SAME fixed action list as the hub task chat (add,
  split, assign, queue, unqueue, skip) with Apply/Cancel; applied actions go to the PC as sealed commands (queued until
  the PC is back) and the PC still checks them with its own rules (privacy, Claude never automatic). Read-only answers
  ("what runs next?", "why is X waiting?") come from the last board the PC sent the phone. Works with the dispatcher
  above: the phone model proposes, the PC's rules decide.

## Every Claude connector and plugin works in KesherAI (Roee 28.11 10:39)
Anything that works on Claude should work here: remote connectors (MCP over HTTP with OAuth sign-in), desktop
extensions (.mcpb), and Claude Code plugins (skills, slash commands, agents, hooks, their MCP servers, marketplaces).
Today: stdio + HTTP MCP transports (`mcp-transports.ts`, `McpNeedsSignIn`), import of Claude's MCP config
(`mcp-import.ts`). First real test: KesherAI's own Claude connector (the hub's `/mcp`, OAuth, docs/CLAUDE_CONNECTOR.md)
connected from a KesherAI chat — sign in, list tools, run kesher_tasks.
- 🔨 Research first: inbox r-20261128-07 (what Claude supports exactly; the gaps here; language and weight).
- ⬜ Then: remote MCP with full OAuth (discovery, dynamic client registration, PKCE, refresh) and the sign-in card in
  the chat; the KesherAI connector test end to end (desktop + phone); `.mcpb` install; Claude Code plugin loader
  (skills → our skills, commands → slash commands, agents → sub-agents, hooks → our tool hooks, plugin MCP servers);
  a "from Claude" import page; checks per connector/plugin (works / partly / not, why).
- Research 29.11 (docs/research/r-20261129-26.md, Gemini) → tasks T1–T12 there: ✅ T1 OAuth 2.1 client (PKCE, RFC 9728/8414/7591/8707,
  loopback redirect, refresh, sealed tokens; mcp-oauth.ts, mcp.ts startSignIn, routes/mcp.ts, chat/ConnectorSignInCard.tsx,
  McpSection.tsx add-by-URL + status, board connectors-oauth.json); ✅ T2–T3 .mcpb / .dxt install (safe-zip.ts: size caps, no `..`/absolute/backslash names, no symlinks; mcpb.ts: manifest
  validation, `${__dirname}`/`${user_config.x}`/platform overrides, settings form with sealed `sensitive` values, server added to the MCP list and
  started with its real command only on connect via `McpManager.setResolver`; routes/extensions.ts; ClaudeExtensions.tsx file pick + drop on
  Connections; partly: the server starts when KesherAI connects it, not lazily on first tool use; no signature check; python/binary
  servers need their runtime on the PC); ✅ T4–T9 Claude Code plugin loader (claude-plugin.ts, claude-plugin-store.ts: skills → SkillStore extra roots,
  commands → `/plugin:command` with `$ARGUMENTS`/`$1..` (shared command-args.ts, also for imported commands), agents → `@plugin:name`, hooks
  (plugin-hooks.ts: PreToolUse/PostToolUse/UserPromptSubmit/Stop, JSON on stdin, timeout, only after the user approves the exact commands, model cannot add
  hooks; `AgentSession.setHooks`), MCP with CLAUDE_PLUGIN_ROOT, per-plugin on/off and "what it adds"; partly: other events (SessionStart, Notification, PreCompact) are listed as not used, hooks of type prompt/agent are skipped, a hook can refuse but not
  rewrite a tool call); ✅ T10 marketplaces (marketplace.json by git / owner/repo / file URL, list, install, update, pin by commit or version,
  source shown; partly: no `sha256` archive check since plugins come from git, no auto-update timer); ✅ T11 plugins part: "Import from Claude" page
  (`#/claude-import`, claude-import.ts: connectors, Claude Desktop extensions, ~/.claude/plugins + marketplaces, skills, commands; checklist + a
  result per item; partly: secret settings of an extension are not copied, agents/settings.json hooks of ~/.claude are not imported) (✅ connectors part: mcp-remote bridges → online connectors,
  mcp-import.ts remoteBridge); also ✅ sign-out revokes the token at the server's revocation endpoint (RFC 7009, mcp-oauth.ts revokeSignIn) else only
  forgets it, and the phone can add an online connector (the request goes to the PC; programs stay PC-only). Board claude-import.json (5 boards).
  Installing/changing/importing stays PC-only (the phone sees status and results); ⬜ run on the PC with 5 real .mcpb, 3 real plugins; ⬜ T12 test matrix (✅ connectors part: mcp-oauth.test.ts fake OAuth + MCP end to
  end; hub check on the PC: docs/CLAUDE_CONNECTOR.md "KesherAI's own hub as a connector in KesherAI" ⬜ run on the PC).
- Research 30.11 (docs/research/gemini/gemini-2026-11-30-remote-mcp-servers-with-full-o.md and
  gemini-2026-11-30-claude-mcpb-desktop-extensions.md), the gaps after T1–T12: ✅ packaged servers and hooks get a clean
  environment (child-env.ts: .mcpb, plugin MCP servers, plugin hooks never see KesherAI's keys; servers added by hand
  keep the full one) and `"type": "node"` extensions run on the app's own Node (ELECTRON_RUN_AS_NODE); ✅ .mcpb approval
  before the first run (hash of the bundle's files + how it starts; a new version asks again; card on Connections ›
  Extensions shows the command and tools; phone: "Needs approval", approval on the PC; "Import from Claude" leaves it
  to the user); ✅ step-up sign-in (403 `insufficient_scope`: the sign-in and other tools stay, "needs more access" in
  the chat card and Connections, next sign-in asks old + new scopes); ✅ a chat tool call that needs a sign-in waits
  (5 min / until stopped) and runs again by itself (`McpManager.callAfterSignIn`); ✅ the registered OAuth client is kept
  per connector and reused when its loopback port is free; ✅ `state` compared in constant time; ✅ Claude Code plugin
  parts with no equivalent are listed (output styles, LSP servers). Boards: connectors-oauth.json ConnectorStepUp,
  claude-import.json ClaudeExtensionApproval (not rendered yet).
  ✅ CIMD (Client ID Metadata Document, 4.12: the hub serves `/kesherai-client.json` from its own origin (shared oauth-client-metadata.ts, public native client, loopback `http://127.0.0.1/callback`); mcp-oauth.ts uses it as the client id when the server says `client_id_metadata_document_supported`, else DCR; a user-given id still wins; partly: the live hub serves it after its next deploy, and a server that checks the loopback port exactly will refuse it);
  ⬜ OS sandbox for packaged servers/hooks (bwrap on Linux, sandbox-exec on macOS, a restricted job/low-integrity token
  on Windows); ✅ plugin `userConfig` settings form (1.12: `parseUserConfig` shared with .mcpb, values per plugin in the state file with secrets sealed, `${user_config.KEY}` + `CLAUDE_PLUGIN_OPTION_*` in its MCP servers, required empty = servers stay off, `PUT /api/claude-plugins/:name/config`, "Settings" on the plugin card, PC only; hook commands get `${user_config.KEY}` for plain values and always `CLAUDE_PLUGIN_OPTION_*`); ✅ SessionStart hooks (once before a chat's first message, output = context, cannot refuse); ✅ `/plugin:command` from the phone (the `/` menu lists plugin commands with their hint and keeps `/plugin:command ` for arguments, expanded on send, the PC runs the chat); board ClaudePluginConfig; ⬜ real-server checks on the PC: a real online connector with step-up, 5 real .mcpb, 3 real plugins.

## Processor: watch, guard and a small-model team (Roee 29.11 13:34)
- ✅ (30.11 23:22, 0.6.543, PC) Three small models together on the 9950X3D: conductor 28.7 → 20.1 tok/s together (first 648 ms), translator 13.9 → 8.8 (first 3.2 s), task-watch 28.0 → 18.4 (first 1.7 s); RAM used 4.5 GB, pool 6.8 GB, 49.6 GB stayed free; whole run 38 s.
Already built: CPU pool (cpu-pool.ts: watchdog, translator, embeddings, hub chat slot, priority queue, pause in games,
optional pin to the non-X3D CCD), CPU % in the guard, `maxCpuPercent` / `maxCpuTemp` limits (both 0 = off on the PC).
- ✅ S: CPU temperature on Windows: LibreHardwareMonitor (official GitHub release, web server on 127.0.0.1 only, read as plain
  HTTP `/data.json`, no PowerShell per sample) — packages/core/src/cpu-temp.ts (parser, release/hash check, install, start through a
  highest-rights scheduled task = ONE Windows permission prompt the first time, stop, remove), routes/cpu-temp.ts, wired into the
  guard in server.ts (`chainedCpuTemp`, the old reader stays as a rarely-asked fallback). ⬜ not yet tried on the PC (needs Roee's click).
- ✅ S: processor card next to the graphics card (PC Health overview and Settings › Computer), phone too: apps/web/src/ProcessorCard.tsx
  (temperature or "no reader — install" with a 3-step guided card, Windows prompt state live; % busy, per-model thread share, limits, slow/hold state, install/start/stop/remove on the computer).
- ✅ S: safe defaults: `maxCpuPercent` 85, `maxCpuTemp` 90 (resume 80, `resumeCpuTemp`), slow-down before stopping (gpu-guard.ts `cpuStage`;
  cpu-pool.ts `setPressure`: half threads, then no new jobs); pool pinned to the plain CCD on two-CCD X3D chips by default
  (cpu-safety.ts `pinRange`, `pinCcd` automatic); saved "no limit" settings migrate once (`migrateCpuSafety` in config.ts).
- ✅ S: full game mode (Roee 29.11 "while I play, turn off all models, pause tasks, free everything"): heavy-app.ts defaults unloadGpu,
  CPU models off (cpu-pool.ts `setStopped`), local work held (gpu-guard.ts `holdForGame`; cloud executors go on), the chat model
  returns a minute after the game closes; old saved defaults migrate (`migrateGameMode`); status line says what was freed and what waits
  (LightProfileSection.tsx `lightDetail`).
- Roee's design (29.11 13:45–13:47): the small CPU model is the gate and manager, always on: instant answers to short
  clear things, an instant "got it, loading X (~20 s)" for heavy ones, status lines while models load/run, and the
  queue (load → run → unload → next, by dependency). The heavy GPU model answers every real question when free (it
  writes in English); the small model translates its answer to Hebrew and posts it in the chat — streamed sentence by
  sentence so the wait stays short. The small model also searches the web and uses the light tools (search, fetch,
  time, weather, task status, open_in_chat, memory read); heavy tools (code edits, generation, commands) stay with the
  GPU model. Unsure → hand to the GPU model; an "answer with the big model" button on its replies. 4B if 2B's tool
  calls or Hebrew are weak (constrained JSON for tool calls).
  The plan comes from the user's prompt (13:48): the small model reads the request, works out which models it needs
  and in what order ("thumbnail + song + video" → image model, then music, then video; "fix this bug" → coder model),
  shows the plan in the chat, then loads/unloads by it; the user can edit the order or skip a step.
- ✅ M (Roee 29.11 14:09): the gate reads the PC's load (GPU/CPU/RAM, heavy app or game running) before a heavy
  step; when there is not enough room it says so in the chat and offers: use a smaller model for this step, wait until
  the current use ends (auto-start), or schedule it for later with a time picker (default: after the game / heavy app).
  (gate/plan-runner.ts `useSmaller`/`waitUntilFree`/`schedule`, manifest.ts `pickSmaller`, chat-gate.ts `scheduled`;
  routes/gate.ts …/smaller|wait|schedule + /api/gate/scheduled; GateCards.tsx `BusyChoices`; ScheduledList.tsx +
  scheduled-merge.ts `plan` rows; board FastPlanBusy.)
- Research 29.11 (docs/research/r-20261129-21.md Gemini, r-20261129-19.md GhostCLI) → gate build tasks:
  - ✅ S: model manifest: per model VRAM (from file size + ctx + quant) and measured load time (model-router `loadSec`
    already exists) + kind (chat/code/image/music/video); preflight check against free VRAM before each load
    (packages/core/src/gate/manifest.ts `estimateVramMb`, `buildManifest`, `preflight`; the guard's free VRAM in server/build-gate.ts).
  - ✅ M (core; the plan card is the cards line below): planner: the small model turns the prompt into a JSON step plan with
    dependencies (constrained JSON); steps run one at a time through heavy-gate.ts; a failed step: free memory, one retry, then stop
    with the finished steps kept (gate/plan.ts `askPlan`/`validatePlan`/`planOrder`, gate/plan-runner.ts; cancel/skip routes in
    routes/gate.ts; `gate_plan` events, plain status line in Conversation.tsx until the cards; busy PC → `paused` + `onBusy` hook).
  - ✅ S (part): keep/unload rule: the main chat model keeps a long idle time (likely needed again); media models unload right
    after their step (plan-runner.ts; ComfyUI + image engine through the guard). ✅ one GPU model at a time: the main GPU
    llama.cpp server is one model per process (no router mode on the GPU, so no `--models-max`); the planner unloads the
    chat model when a step's model does not fit and loads it back after the plan with a `reload` line (plan-runner.ts
    `freeOwnFor`/`reloadMain`, GateCards.tsx `ReloadLine`).
  - ✅ M: chat cards (apps/web/src/chat/GateCards.tsx, state folded in chat/gate-view.ts, wired in pages/Conversation.tsx):
    ack line (⚡ "got it — loading X (~Y s)" with a live counter and thin bar → ✓/✗, gone when the answer starts); plan card
    (steps with kind/model/estimate; waiting/loading bar/running n/N/done/failed with retry note/skipped; each result inline
    through MediaView; GPU line from /api/guard; Skip step, Cancel; paused reason; done folds to one summary line + "show steps");
    quick answers: "⚡ Fast model" tag + "Answer with the big model" (re-sent question marked `bigFor`, hidden; the big answer
    replaces the quick one); translation: streamed `translated_delta` shown in Hebrew, each translated paragraph with its own
    "Show original ⇄ Show translation" toggle; settings card "Fast CPU model" (settings/FastModelCard.tsx, Settings › Computer
    and PC Health, phone too); gate's task_board read-only (gate/gate-turn.ts `gateToolArgs`). Boards: tools/design/scenarios/
    fast-cpu-model.json (published: not yet). ✅ plan reorder before start (plan.ts `checkOrder`, plan-runner.ts `reorder`,
    8 s start delay in chat-gate.ts; POST …/reorder; drag handle + up/down on the card; board FastPlanReorder).
  - ✅ game mode teardown/resume (63dac14); ✅ S (30.11): after the game, a short line "the game closed — the models are back (name)" in the chat (chat/ModelsBackLine.tsx: asks /api/light-profile on open and when the window is back in front, no polling; × closes it in every chat until the next game) and in Settings › Computer's status (heavy-app.ts `LightStatus.back`, set when the chat model has loaded back or at once when nothing reloads, shown 10 min; models-back.ts; board ChatModelsBack in tools/design/scenarios/models-back.json, not rendered).
- ✅ M (core, behind `gate.on`, off by default): "conductor" chat model on the CPU (Qwen3.5 2B/4B): answers short things itself, loads the right GPU model for
  the real answer and writes a status line in the chat ("loading Qwen3.8 for code, ~40 s"); short context only.
  CPU pool `gate` role (cpu-pool.ts; one copy with the chat role when it is the same file), gate/classify.ts (quick/big/plan,
  1.5 s, else big), gate/gate-turn.ts (constrained-JSON light tools), agent session.ts `gate` turn (`by: "gate"`), `gate_ack`
  lines (conversations.ts `gateAck`), POST /api/conversations/:id/gate/big, GET/PUT /api/gate. ⬜ measure on the PC (2B vs 4B quality, p95).
- ✅ S (code, `gate.translate` off until measured): answer → Hebrew sentence by sentence while it is written (shared sentence-stream.ts,
  session.ts live translation, `translated_delta` events, English kept as `original`; KesherAI's translator). ✅ Hebrew message → English
  for the model (gate/translate-in.ts with the gate's own CPU model, code/paths/names kept; session.ts `input` + `gate_input`
  event; GateCards.tsx `GateInputToggle` "What the model got"; board FastInputTranslation); ✅ tool (1.12): "Check Hebrew" in the CPU models card (`POST /api/cpu-pool/hebrew-check`, packages/core/src/hebrew-check.ts: 10 sentences, rule-based score 0-100: Hebrew share, names kept, key words, no loop; tests hebrew-check.test.ts) runs on the translator's current model; ⬜ run it on the PC for 2B, 4B and DictaLM 12B (change the model, run again) and record the scores here.
- ✅ S (30.11): task-watch model = the existing dispatcher/watchdog model: when the dispatcher's file is one the CPU pool already serves (watchdog's router 2B, then chat, then gate), its questions go through that role's copy (router mode; cpu `roleFor`, build-dispatch-engine.ts `shared`/`sharedRole`); its own CPU-only instance only for a file no role uses. ⬜ re-measure RAM on the PC.
- ✅ S (code, 30.11): benchmark the three together (conductor gate/chat, translator, task-watch = watchdog/dispatcher): load time, tok/s alone and together, the GPU model's tok/s alone vs beside them, free-RAM low point + the pool's own count (packages/core/src/cpu-bench.ts, server/build-cpu-bench.ts, pool `completeUsage`; GET/POST /api/cpu-pool/bench; "Measure" in the CPU models card, phone too: apps/web/src/CpuModelsCard.tsx, cpu-bench-view.ts; board CpuBenchTogether in tools/design/scenarios/cpu-bench.json, not rendered). ⬜ the real run on the 9950X3D (one tap in PC Health › CPU models).
- ✅ S: chat model picker: first entry "⚡ מהיר על המעבד · מנתב / Fast (CPU) · routes" (Recommended; shows the gate's model and state, or explains and links to Settings › Computer): the chat's `gate` flag puts every message of that chat through the gate whatever `gate.on` says (conversations.ts gateRoute, ChatGate `force`); optional "Recommended: fast CPU model" (`gate.defaultForNew`, off) makes new chats start there; the gate also runs the travel tools itself (flights, stays, tours, watches list, link reader) with schema-held calls, a failed call goes to the big model; board FastModelPicker; phone too.

- ✅ Research follows the category order (1.12): every research topic has a category (task-category.ts classifier, hand-set
  wins: chip + menu in Research › Agents, `PUT /api/gemini-reader/queue/category`); the queue the agents pull (hub
  `kesher_next_research`, /g/<secret> reader) is served 0a → … → future, oldest first inside a category (the owner's own ▲▼
  moves still come first); the refill keeps the current open category and the next two filled first, and topics of work
  blocked on research go before all (`orderCandidates`, `openCategoryIds` in research-refill.ts); tasks made from a report
  inherit the topic's category (`addResearchTasks(…, category)`, `category:` line in the task file). Tests research-refill,
  research-queue, gemini-reader.

## Task dispatcher on the CPU (Roee 28.11 10:32)
KesherAI itself orders the task queue and starts tasks, picking the agent AND the model per task, with a dedicated chat
on the Tasks page (desktop and phone) — run by a SMALL model on the CPU so it never loads the PC (paused while a game
runs). Builds on: the hub task chat (8a5f061, CPU chat role, Apply/Cancel proposals), quota failover (inbox-runner
`quotaFailover`, being widened 28.11 to hand-picked executors), the self-work watchdog (989d3a4).
- ✅ Research done 28.11 (RESEARCH_LOG "task dispatcher on the CPU"; thin — measure small models ourselves).
- ✅ D1: run-results store — packages/core/src/dispatch-runs.ts (JSONL, 2000 rows), rows from inbox-runner save(), GET /api/task-inbox/dispatch/stats.
- ✅ D2: scorer — packages/shared/src/dispatch-score.ts (hard rules via failoverBlock, then UCB1 per task class); preview in GET /api/task-inbox/tasks/:id `dispatch`.
- ✅ D3 (code; measure on the PC still open): packages/core/src/dispatch-ask.ts (classify / 5% tie-break / he+en reason, constrained JSON, 3 s, falls back to the scorer, paused by `busy`), server/build-dispatch-engine.ts (own CPU-only llama-server), `dispatch.model` + `threads` settings, `autoPick` in inbox-runner.ts, POST /api/task-inbox/dispatch/measure {model} (p50/p95, RSS, parsed); ✅ measured on the PC 29.11 (Qwen3.5 2B Q4_K_M, 4 threads): p50 1.9 s, p95 3.9 s, 9/10 within 3 s, 15/15 parsed; 8 threads 1.8 s (4 stays); RAM 4 GB → ctx 4K (ebb841e), re-measure RAM. ✅ (4.12) p95 3.9 s > 3 s, so a clear win's reason is now a background fill-in: the pick is made at once, the reason is asked after it within 15 s (`reasonLater`, `REASON_LATER_MS`, `DispatchDecision.later` in dispatch-ask.ts) and the log row is written when it comes (scorer's reason on failure); a tie is still broken within the 3 s budget; tests in dispatch-ask.test.ts. ⬜ 1.5B/4B and Gemma 3 1B/4B not on the PC (download needs Roee's yes).
- ✅ D4: queue order = urgency × expected success × room left (packages/shared/src/dispatch-order.ts; inbox-runner `refreshOrder`/`pickNext`/`autoPick`): "auto" tasks get the D2 top pick, each waiting row in GET /api/task-inbox has `order {rank, reason}`, task files take `priority: high|low`.
- ✅ D5: Tasks page: rank + one-line reason per waiting row, "auto" mark, "why?" popover (score, agents left out), dispatcher on/off bar, paused strip while a game runs, dispatcher chat (desktop side panel, phone full screen; the hub Task chat via new POST /api/task-inbox/chat, Apply/Cancel); Settings › Task inbox › Dispatcher card (on/off, exploration, pause while a game runs, decision log of 20; D3 model file + threads) (apps/web/src/pages/Dispatcher.tsx, settings/DispatcherCard.tsx, dispatch-view.ts). Design boards published: not yet.
- ✅ D6: settings + log; the UI comes with D5 (`taskInbox.dispatch {on, exploration}`, PUT /api/task-inbox/settings; `DispatchLog` in packages/core/src/dispatch-runs.ts, 1000 rows, GET /api/task-inbox/dispatch/log?limit=). Model/threads come with D3.
- (old) Research first: inbox r-20261128-06 (routers: RouteLLM, Not Diamond, OpenRouter Auto, Martian; agent assignment in
  Devin/Factory/Cursor/Copilot; can a 1-4B CPU model do it; what data to score with; language and weight).
- ⬜ Then: design boards (dispatcher card on the Tasks page, its chat on desktop + phone, settings), the dispatcher
  service (rules as hard limits — privacy, quota, Claude never automatic — the small model for order, picks and the
  one-line reason), per executor/model success data, the chat on the desktop Tasks page reusing the hub task chat.

## Monday 23.11 ✅/⬜
- ✅ Unreal 4.27: plugin mounted + connected in ForMigration; "open" flag fixed (slashes/case), converted copies never "updated" to the UE5 plugin
- ✅ OpenCode Go: per-model 429 cooldown and fallback; per-model requests/month + "blocked until" in the card; Jules removed
- ✅ OpenCode Go: free models first (Beam Free, Iceman Contributor Free), outside the daily cap (0.6.463)
- ✅ Every model category works (MODEL_CATEGORIES.md): translator local, vision gemma-4-12b, thinking models fixed, ComfyUI smoke runs + Test button
- ✅ Security/performance scan 0.6.451–0.6.462 (SECURITY_REVIEW.md)
- ⬜ Check a task runs on beam-free; quality of free-model results
- ⬜ OpenCode queue: s-20261122-01..05 scene stats/previews/contents panel, r-53 and the r-5x/6x tasks
- ✅ a-04 (autonomy 4/5): install when free (on by default); phone notes "KesherAI updated to X" and "the update failed"; ARCHITECTURE.md "What restarts on an update"
- ⬜ a-04 left: model runtimes (llama.cpp, ComfyUI) kept alive across an update and re-attached (risk: an orphan holding VRAM; decide first); agent host waits for r-20261122-04
- ✅ a-05 (autonomy 5/5): work loop every 5 min (Settings › Task inbox › Keep the work loop running = `loop`): lines fed to 3 from reports and the new docs/research/BACKLOG.md (first), OpenCode Go free models take the overflow, empty backlog → standing "what to research next" offered (Run? ask) once a day with the loop focus, paused until the quota/cap resets, 21:00 summary on the phone, "Loop: running / paused until HH:MM" chip in the task inbox
- ⬜ r-35/r-39 inject_input
- ⬜ Token-savings deck + site chart (free OpenCode models are a new saving)
- ✅ Readable task steps (25.11): each step as a plain line ("Reading …", "Running the tests") on the task page (last 12, newest first) and in the hub's Now strip; user folder shown as ~.
- ⬜ Claude as a KesherAI executor (Roee 24.11 "KesherAI should be able to start Claude"): run Claude Code on the PC headless (`claude -p … --output-format stream-json`) logged in with Roee's own Max subscription (never an API key, never pay-per-use, extra usage stays off); first research how Claude Squad / Conductor / Crystal / Vibe Kanban drive Claude Code. Executor "claude" in the task inbox and code chats: every step visible, agent watch applies, worktree + branch like the others, review before merge. Guards: Run tap per task by default, daily task cap, stops on a usage-limit message until reset, shows "uses the same Max limits as your Claude app". Install/login check in Settings › Connections (Roee logs in himself). Quota (Roee 24.11): Claude Code gives Pro/Max users `rate_limits.five_hour` / `seven_day` {used_percentage, resets_at} in its status-line JSON after the first answer of a session (docs: code.claude.com/docs/en/statusline) — KesherAI sets a status-line command for its own runs that writes this to a file, shows "Claude 5h N% · week M%" (whole account, incl. the Claude app), stops starting Claude tasks above a threshold (default 5h 80%, week 85%) until resets_at, and keeps the last reading with its time. No unofficial usage endpoints, no reading the login token.
- ✅ (done 28.11: done commits + "Running now" with the maybe-stuck chip, Settings › Agents and hub Agents tab) Claude agents panel (Roee 24.11): KesherAI shows Claude's helpers via GitHub (the only channel both reach): done work from commits on main with the Claude-Session trailer (no extra tokens); running helpers from `claude/agents.json` on the `claude-status` branch that the lead updates at launch/finish with `tools/hub-report/agents-status.mjs`; "maybe stuck" flag when a running helper has no update for long; the end reviewer can review their commits too. No live steps or stop (they run in the Claude app only).
- 👤 Hebrew voice F5-TTS (3.6 GB, Settings › Speech); UE4Editor firewall prompt; 3 relay keys; GitHub sign-in for a-03 (Settings › Connections › GitHub, no token)
- 🔨 Free coders infrastructure (Roee 23.11): Beam Free → Z.ai GLM-4.7-Flash → OpenRouter :free → Cloudflare Workers AI → (careful routing: low-risk, non-security S tasks only, secrets scan) Gemini free, Mistral free, NVIDIA trial, OpenCode contributor → paid. Keys: Roee at home.
- ✅ Privacy guard for every user (Roee 23.11; 2026-11-23): one training table in shared (training-risk.ts: NVIDIA trial and OpenCode contributor-free train; Gemini/Mistral free plans and OpenRouter :free may) read by presets, the inbox and the UI; ⚠ "may train on your data" tag in the model menu, Connections and task cards; a one-time line in such a chat; the leak guard (shared leak-guard.ts: keys/tokens by prefix and entropy, secret settings and .env lines, private keys, emails, phones, IDs, Luhn cards, user-name paths, the never-send list) runs in every model turn (chat, agents and the files they read, helpers, free cloud, inbox); Settings › Privacy: ask (dialog on PC and phone: hide and send / local or non-training model / cancel) / auto-hide / block; unattended runs hide, and a secret in a file they read moves the task to a model that does not train; write tools refuse to write placeholders back. Design boards: privacy-guard.json. Left: the OpenAI-compatible API KesherAI serves to outside apps is not guarded (the caller picks the model).
- ✅ Roee 24.11: a paired phone keeps its rights (delete models, relay keys, hub address); live co-editing approach approved (COLLAB_PLAN.md GE-10)
- ✅ Smart log reader (Roee 24.11; research RESEARCH_LOG 2026-11-24): Logs page (System › Logs, phone too): sources (KesherAI's main log and faults, usage log when present, task inbox and self-work runs, llama.cpp/beside/sd/ComfyUI engine logs, found Unreal projects' and Unity's logs, files the user adds inside home, 20 MB cap); search (text/regex, level, source, time, context lines); Drain-like patterns with count, first/last seen, trend, labels (bug/known/ignore) and "new since last look"; Explain a pattern / Summarize the last hour's errors on the local model (cloud only when picked, through the leak guard). Design boards: log-reader.json.
- ✅ Logs l-01: include/exclude a pattern in the lines view with one tap (Grafana), and saved filters as chips (Seq signals) — apps/web/src/pages/LogsPage.tsx, apps/web/src/logs-view.ts, apps/web/src/logs-view.test.ts, apps/web/src/pages/logs-page.css
- ⬜ Logs l-02: an ignored pattern that rises (3× its usual rate) comes back flagged; a phone note for a new error pattern in KesherAI's own log (opt-in)
- ⬜ Logs l-03: file:line links in a line (compiler/C# errors) open in the code editor on the PC
- ⬜ Logs l-04: merge several sources into one time-ordered view (lnav)
- ⬜ Logs l-05: use the agent-watch helper's CPU runner for Explain when it lands (now: the model beside, else the main one)

## Tuesday 24.11 ✅/⬜
- ✅ Task inbox: no wall-clock kill (agent-watch.ts): progress-based stop (stall 10 min, same step 4 times, request budget 80, safety ceiling 120 min), one rescue hint from a second model, small CPU-only watchdog on loan (watchdog-model.ts), end reviewer, partial branch kept and continued by the next attempt (opencode, Antigravity; Gemini research has the ceiling only)
- ✅ Usage log (usage-log.ts, JSONL per day, 14 days; GET /api/usage-log?level=&executor=&task=&since=&grep=, POST /api/usage-log/savings) with the meter (baseline median per executor+size, over 2x, heavy step, concurrency) and the savings finder (daily + on demand, level `suggestion`)
- ⬜ Usage log page (Settings or Agents, like the Unreal log view): filters level/executor/task and "Suggestions", warnings and errors highlighted, daily totals row per executor, he/en via L(); suggestions also in the daily digest
- ⬜ Usage meter: tokens when the provider reports them, burn rate against the provider's remaining quota (OpenCode monthly %, OpenRouter daily count), Claude 5h/week % once that executor exists; savings detectors left: research asked twice, big model for a tiny step
- ✅ GitHub sign-in without a token (Roee 24.11; research RESEARCH_LOG 2026-11-24 "Signing in to GitHub"): Settings › Connections › GitHub card: Git Credential Manager on the PC (token stays in Windows, asked again when needed) or a device code (PC and paired phone; token sealed in config); account, permissions in words, repositories reached, Sign out. PRs, checks, MCP GitHub tools, code-chat and inbox pushes use it (token only through the git process's environment). Design boards: github-signin.json.
- ⬜ g-01: a-03 (PR for finished code tasks) now has its GitHub account: check it end to end on the PC once Roee signs in (Settings › Connections › GitHub)
- ⬜ g-02: GitHub card: "Switch account" (GCM `credential reject` + sign in again) and a link to revoke KesherAI on github.com (Settings › Applications)
- ⬜ g-03: repository picker from the signed-in account (clone a repo into Projects from the card's list)
- ✅ Run guard for self-work: `RunGuard` per turn with the inbox settings, rescue hint steered into the turn, stop → board note + skip (self-work.ts, server/build-extras.ts, self-work-guard.test.ts)
- ✅ Run guard in user chats: advise only, once per turn, "רמז / Hint" fills the composer, "עצור / Stop"; off in persona/group chats; setting `chat.runGuardAdvise` in Settings › Chats (chat-run-guard.ts, chat/RunGuardLine.tsx, board ChatRunGuardLine)
- ⬜ Check on a real overnight run that the free-cloud rescue/reviewer and the CPU watchdog (router model GGUF, `-ngl 0`) answer in time

## Priority order (Roee, 2026-11-20 19:36)
1. Agents (a lead + helper agents in KesherAI, like Claude's: models per helper, live status, results).
2. Everything works from a normal chat, like Claude: the chat shows everything and picks the right tools by itself (computer control, browser, showing and writing documents, code and more).
3. Game-engine work features that work well WITHOUT the engines open: good views, offline work, sync later, work remotely from the phone.
4. Everything else.

## Morning 22.11 (Roee 08:39–08:41)
- [ ] Shutdown at 08:02: power surge in the house (Roee's brother). Not load: 66 of 96 GB free, KesherAI 1.75 GB. Still building a load guard (one heavy job at a time, memory watchdog, last shutdown reason in PC health) — helper running.
- [x] Unreal 4.27 conversion (r-20261122-01) failed: a read command was refused and the agent stopped after 9 s. Fixed in 40b8d8f (read commands allowed for every task, one more prompt when a code task changes nothing).
- [x] Update installer can fail silently (0.6.444 at 06:30 started, the app stayed on 0.6.443 and "is being installed" blocked new tries for 10 min). Detect the installer's exit, show the error, free the lock.
- [ ] Research tasks run by Roee without Claude rearranging them: in the hub, "who does it" on every waiting/failed/quota task, and a queue per executor (local, Antigravity) that starts the next task when a slot frees, with the "ask before next" switch Roee set. Done by hand for now: c-20261122-05, -06, c-20261121-42, -39 moved to Antigravity.
- [ ] Co-developer overlay (research c-20261122-15 on Antigravity): visible control like Claude (orange frame, model cursor, step captions) also in tools and engines; point at an object with a bubble "is this what you meant? yes/no" (engine hit-testing via the plugins); Copilot-like co-developer for the whole computer that watches, understands context and offers suggestions in a bubble to accept or dismiss. Must be light on the PC; can run on a second graphics card when there is one (each card its own jobs).
- [x] Overlay, from c-15 (S): `packages/shared/src/overlay-state.ts` — one pure state (frame on/off, model-cursor target with a smooth-move plan, step caption, takeover) and the reducer `overlayReduce(state, event)` fed by step-start / step-end / take-over / release / done; exported from the shared index; tests for every event in `overlay-state.test.ts`, no window yet.
- [ ] Overlay window (M): click-through always-on-top BrowserWindow in apps/desktop (`setIgnoreMouseEvents(true,{forward:true})`, switched off only over a bubble, no focus steal), orange frame + step pill + smooth cursor + a Take over / Esc button. Nothing is drawn on the phone; the phone shows the same step line.
- [ ] Point-to-confirm from the engines (M): Unity bridge `WorldToScreenPoint` and Unreal `WorldToPixel` endpoints return OS pixels for an object/node; bubble "is this the one? Enter / Esc"; UIA rect next, vision-ground.ts last (tier order engine > UIA > VLM).
- [ ] Proactive suggestion bubble (M): idle >1.5 s and the screen changed (cheap hash of a small frame) → ask the local model once, show one dismissable bubble (Tab accept / Esc); per-app off switch, rate limit, nothing when typing.
- [ ] Cheap watching (S): replace the PowerShell CopyFromScreen capture for watching with a frame-hash check first; measure idle CPU/GPU on the PC through KesherAI (DXGI dirty rects only if the hash is not enough).
- [ ] Second graphics card for vision (S): setting "vision/overlay card" → pin vision-service to it with CUDA_VISIBLE_DEVICES (gpus.ts already numbers cards); single card = unchanged. Check Florence-2/Moondream sizes in vision-models.ts first.
- [ ] Mobile phone/remote check for every overlay piece (S): a step line + yes/no buttons in the phone app for bubbles that wait while the user is away.
- [ ] Editors, first slice from c-11 (L, pick one per editor): picture = WebGL2 layer compositor + masks; 3D = modifier stack with manifold-3d; sound = AudioWorklet multitrack + Basic Pitch hum to MIDI (S spike first); video = WebCodecs decode + keyframe curves. Heavy generation stays on the local daemons.
- [ ] Editors on the phone (M): fixed-centre playhead, bottom action sheets, touch axis buttons in the 3D editor (c-11 §5.2) — as a design board first.
  - ✅ (05.12, r-20261201-10) Next-edit bottom sheet in the code editor (c-20261122-35 §4.3): `packages/core/src/next-edit.ts` + route `/api/code/next-edit`, `apps/web/src/ide/{next-edit.ts,NextEditSheet.tsx,CodeEditor.tsx}`, tests next-edit.test.ts (core and web), board `next-edit-sheet.json` (not rendered). Left: ghost-diff in Monaco on desktop, edit-history context, small draft model.
- [ ] Live co-editing rule from c-12 (S): write into COLLAB_PLAN.md the decision server-authoritative last-writer-wins per property + soft lock while dragging (no Yjs/Automerge for transforms); then step 3 (locks) can start.
- [ ] Generated assets into a closed Unity project (S): write the file plus a `.meta` with a deterministic path-based GUID (c-12 §C), so results land without the editor.
- [ ] Web build on the phone (M): serve with COOP/COEP + Brotli headers from the local server, a launcher with touch joystick and a memory gauge (iOS 512 MB limit) — see the not-built line below.
- [x] Safety gates (r-20261122-17, CD-16): the metadata-only local reviewer for browser/computer was already built (`core/control-reviewer.ts`). Added in the same approval path (rules, no model call): always ask for turning off security, sending/publishing in Roee's name, losing git work, and deletes outside the project folder; gate notes and reasons in Hebrew. RESEARCH_LOG 2026-11-23.
- [ ] Gates left (from r-17): OpenCode Go / Antigravity executors use their own permissions (only allowed_paths guard them) — route their shell steps through `dangerReason`; OS sandbox for `run_command` like Codex workspace-write (M).


- [ ] Live Claude-helper notifications in KesherAI (Roee 12:57): POST /api/agents/external {id,title,status,step,steps} that the lead Claude calls at a helper's start and end; KesherAI watches new commits on origin/main (its existing fetch) and attaches each commit with the trailer `Helper: <id>` to that run as a step; the phone gets the same live per-id progress notification as Antigravity (deacdf7) and a "Claude" curtain in the hub. No Claude tokens for mid-run updates.

## Three relays (Roee 2026-11-22) 🔁
- Goal: three providers carry the hub's traffic and take over from each other: the Kesher hub (Cloudflare), Ably
  (free 6M messages/month, no card) and Supabase Realtime (free 2M/month, no card); Tailscale direct stays a 4th path.
- [x] a-20261122-06 transport: packages/shared/src/relay-transport.ts (Ably realtime WS + REST publish, Supabase
  Phoenix WS + REST broadcast; plain fetch/WebSocket, no new dependency), pair channel = HKDF of the pair's ECDH secret;
  Settings › Kesher Cloud › Backup relays (keys encrypted on the PC, `PUT /api/hub/relays`); the phones get them in a
  sealed `relays` message (PC → phone only).
- [x] a-20261122-07 failover (packages/shared/src/relay-failover.ts): hub → Ably → Supabase on the PC (hub-client.ts)
  and the hub page (device.ts); fails over after 20 s without a socket, 503 hub-storage-limit, 1101 or 60 s without a
  pong; back to the hub after 2 minutes of answers; listens on all relays at once, copies dropped by envelope id; use
  counted locally (80% of the free plan → last fallback); the phone shows "ההאב לא זמין · דרך Ably"; Settings shows
  the path, each relay's health and its % of the free plan. CSP allows rest.ably.io / realtime.ably.io / *.supabase.co.
- [x] a-20261122-08 offline-first hub page (packages/shared/src/hub-offline.ts): the service worker (sw.js, and
  sw-basic.js the simple way) keeps the page shell network-first (the page, style, icons and every module app.js
  imports; never an API answer) and serves the kept copy when the hub gives no answer in 5 s or a 5xx (Cloudflare's
  522 etc.); the page keeps the paired PCs' public data (kv `pcKeys`: name, public key, opt-ins) and, while the hub
  cannot be reached, shows them as the last known list ("Unknown · via a backup relay"), routes and seals to them and
  sends through Ably/Supabase; no answer or a Cloudflare 5xx at the start fails over at once (not after 20 s); a
  paused hub never fails over; "forget this browser" now also drops the relays' keys. The Android Cloud tab says
  "opening the copy kept on this phone" when the hub does not answer. Settings › Kesher Cloud status line was -07.
- Left: live agent activity (`agents` frames) and Drive `sync` pings stay hub-only; a relay does not queue for an
  offline device (the hub does), so from the last known list a task reaches only a PC that is on (no receipt until
  its first progress); a phone that never opened the page while the hub was up has no kept copy. A PC "here" beacon
  on the relays (to show on/off without the hub) would close the gap.
- [x] Roee: Ably app and Supabase project "kesher-relay" (EU) opened.
- [ ] Roee: paste the Ably API key and the Supabase URL + anon key in Settings › Kesher Cloud › Backup relays (after
  the next build). Supabase: Realtime › Settings must allow public channels (the default).

## Waiting on Roee: at home, weekend 👤 (22.11)
- [ ] Hub secret for storage-free tokens: built (HUB_TOKEN_SECRET, hub.ts; old tokens still work and rotate). Roee pastes a random 48-character secret in Cloudflare › Workers › kesher-hub › Settings › Variables and Secrets (type Secret).

## Night 21–22.11 (Roee 19:21–19:58, until 07:00)
Rules (Roee 20:35: as many tasks as possible until 07:00): at most 2 Claude helpers (Sonnet by default, Opus only for hard code) running all night, plus ONE local agent on the PC (KesherAI self-work on the local model) kept busy with small items, research only on Antigravity/Gemini; a build about every 2 hours (security scan after every 5); the design doc published once at 07:00. Reversible decisions: the recommended option, marked in the morning report; irreversible ones wait for Roee. Approved downloads: Qwen3.5 2B router + Qwen3.6 mmproj (started 20:08).
Roee's answers for the night (21:20): ForMigration 4.27 → leave to the local model (t203); may open Unity and Unreal on the PC to check plugins/scenes (one project each, no saving in his projects, close after); plugin installs may write into the real projects' Plugins folder only (no level/code/asset changes); after the current items, in this order: D5 parallel download parts, A4 select text in a doc → "edit this", collaborators without engines (plan board + basic sync design, before the research), night builds of his game with a morning scorecard (build + smoke test + phone notification) — feature only, no real game build tonight; collaborators: plan board only, the sync channel is decided after the research.
Order (from the deep research c-20261121-38, RESEARCH_LOG 2026-11-21; S first):
- ✅ 0.6.437: research keeps going (safe read-only pipes, second prompt when no report); the deep research finished (32 steps).
- 🔨 Unreal without the editor: levels from .umap files (committed), then check opening a level on AutoShooter after the build; plugin 0.1.27 into the 5.4 projects once Roee's Unreal 5.4 download finishes (install-all).
- ✅ Unity: the project menu at the top of the Unity page lists every Unity project found on the PC (not only added ones); Boss Rush (waiting for Roee's screenshot of where it is missing).
- ✅ A2 (S): live turn line — elapsed, tok/s, "step 2/5: tool", waiting-for-approval badge (desktop + phone).
- ✅ A7 (S) (built e4665d9; measure on the PC still open): local speed — prompt-cache reuse between turns and n-gram prompt lookup in llama.cpp, measured on the PC before/after.
- ✅ A6 (S) (already existed: COMPACT_AT 0.8): context ring suggests compaction at 80%.
- ⬜ A6b (S/M): bidi pass — `<bdi>` around mixed runs, code/math LTR, logical CSS in chat, docs panel, tool cards.
- ✅ A1 (M): type while it answers — queue under the composer, Alt+Enter steers at the next tool step.
- ✅ A3 (M): declarative tool cards (name, short parameters, live state, structured result).
- ✅ B2 (M) (ba39551; plugin/package code not compiled yet): Play-mode VRAM standby — when Unity/Unreal enters Play, unload the local model, reload after.
- ⬜ Hub: verify the Run → "Starting…" fix after the hub deploy.
- ⬜ Morning report 07:00: done / decisions taken / waiting on Roee + design doc publish.
- ✅ Unreal install-all on 5.4 (plugin 0.1.30: reflection for the warning setting; retry/fresh folder; per-engine failure): the plugin did not compile for 5.4 (errors to read from the retry log), and every next project failed with EPERM unlinking HostProject/Intermediate/.../HostProjectModuleRules.dll in _built/5.4-0.1.27 (a build process still holding it): retry the removal with a short wait, or build into a fresh folder each time and keep the last good one.
- ✅ Downloads like Epic (D1–D8 except none left: a588765, 2d0460d, 8201ef8, e55a289, 5cdf3f8) (research c-20261121-41): D1 (S) phases + two meters (network / verify) + smoothed time left; D2 (S) headroom check and free space per drive before start; D3 (S) error cards with one fix button; D4 (M) full Downloads page with a reorderable queue (phone too); D5 (M) parallel range parts for big HF files; D6 (M) pause while a big model answers or the engine is in Play; D7 (S) phone push when a download ends/fails; D8 (M) Verify/repair.
- ⬜ Research (Roee 20:58, future): every Unity Muse / Unity AI tool (Chat, Sprite, Texture, Animate, Behavior, Generators, Sentis) and how to bring each into KesherAI — inbox task c-20261121-42 (free Gemini, runs after the quota reset); then plan tasks from it.
- 🔨 Unity scenes without Unity, full 2D (Roee 22:19): SpriteRenderer from sprite sheets (rects, pivot, tint, flip), sorting layer/order for draw order, Tilemaps, opens in 2D automatically, 2D moves via pending moves; plus UI canvases and prefab instances (ProjectBossRush GameScene showed nothing).
- 🔨 Editors open files from the computer, not only from chat (Roee 22.11 07:20): every editor (picture, sound, video, 3D/model) has Open / drag-and-drop / recent files from the PC (and from the phone in remote); 3D first: glTF/GLB, FBX, OBJ(+MTL), STL, PLY, USDZ, textures.
- 🔨 Editors pull assets from Unity and Unreal projects (Roee 22.11 07:20): "Open from project" in every editor; Unity assets read straight from Assets/ (models, textures, audio, prefabs as models); Unreal .uasset exported by the plugin headless (static/skeletal mesh → glTF, texture → PNG, sound → WAV) so they can be viewed and edited with the engine closed; save back into the project (Unity: write the file; Unreal: re-import through the plugin), with approval and a checkpoint.
- ⬜ Live co-editing of one scene, seeing each other (presence, cameras, selections, live moves, soft locks) — COLLAB_PLAN.md "Live co-editing"; research first (Unreal Multi-User, Figma, Roblox Team Create).
- ⬜ Research (Roee 22.11 07:21): other free cloud model APIs to connect like the free Gemini key (no card / cannot charge) — inbox c-20261122-08; then connect the best ones with automatic fallback within free limits.
- ✅ Computer/browser control in the chat like Claude (Roee 22.11 07:23): the ▸ fold per turn (open while live, one line when done: "Used the browser · 6 steps · 3 screenshots · 1:42"), screenshots inline between steps (lazy thumbnails, tap → lightbox, also from the folded line), and a preview per step (page title · domain, window in front, command's last line / exit code, +N −M) for every tool. In code: chat/step-fold.ts (foldKind, stepPreview), Activity.tsx, ChatCards.tsx; boards ChatStepsLive, ChatStepsDone; RESEARCH_LOG 2026-11-27.
- ✅ Antigravity never starts by itself (Roee 22.11 07:30; done 23.11): after a task ends the next one is NOT started — "Done: X. Next in line: Y — Start? / Skip / Clear the queue" waits for his tap, whatever the "ask before the next task" setting says; the work loop no longer queues Antigravity tasks (they wait and get one "Run this task?" ask at a time, first in line, once each); only an Add-to-queue tap on a free slot starts at once. Free Gemini-key research, OpenCode Go and local tasks stay automatic. Tests: inbox-runner.test.ts, inbox-opencode.test.ts.
- ✅ Hub: accidental Run taps (Roee 22.11 07:25): already built in a2bacfb, checked 29.11 — 5 s "Starting in 5… Undo" (apps/hub/page/run-button.ts, packages/shared/src/run-undo.ts; the card's Cancel hides while counting, so nothing moves), "Run all (N)" with one Undo, `replaces: [ids]` skips older waiting tasks with "Replaced by <id>." (packages/core/src/inbox-runner.ts). Boards HubRunUndo + HubRunAll (tools/design/scenarios/hub.json) rendered, not published yet.
- ✅ (built, a2bacfb; checked 29.11) Node-based material/shader editor (Roee 22.11 07:41): nodes for materials and shaders in the 3D editor with a live three.js preview, export to a real Unity Shader Graph and a real Unreal material (through the package/plugin, headless when the engine is closed), AI builds/edits graphs from the chat. Research first: inbox c-20261122-14 (Antigravity).
- 🔨 Hub tasks view (Roee 22.11 07:53): clear "who is working on what" (per agent: Claude helpers, Antigravity, Gemini, local agent, self-work — current task, step, since when) and "what's next in priority" (ordered queue with priority numbers); finished and failed tasks move automatically into their own sections/tabs (Done, Failed) out of the active list; filter by model/agent.
- ⬜ Free cloud models (research c-20261122-13): add providers as OpenAI-compatible connections where they are safe and card-free — Groq, OpenRouter `:free`, Cloudflare Workers AI, Mistral free plan, Zhipu GLM-4-Flash; Roee enters each key himself; automatic fallback within free limits (rate-limit aware, circuit breaker), never a paid model; speech (Deepgram/AssemblyAI/ElevenLabs) later.
- ⬜ Work split by hardware (c-20261122-13 Part B): route whole jobs by device capability (PC heavy, laptop light), no model sharding.
- ✅ (built, a2bacfb; checked 29.11) Node material editor MVP (c-20261122-14): MaterialDoc on our BlueprintCanvas, TSL live preview in the 3D editor, export Unity .shadergraph; Unreal material via the plugin next. — plugins/model-editor/ui/material-doc.js (MATERIAL_NODES, compileMaterialGlsl, exportShaderGraph, unrealMaterialCommand, chat ops parseMaterialToolCall), tests packages/core/src/material-doc.test.ts.
- ⬜ Editors to pro level (c-20261122-11): pick the top tasks per editor (layers/masks + SAM selection, modifier stack, DAW tracks + Basic Pitch hum→MIDI, NLE keyframes + captions).
- ⬜ Collaborators without engines (Roee 20:31): a collaborator's KesherAI needs no Unity/Unreal/Godot at all. Only the main PC has the engine versions and plugins. Key project files (scenes/levels, scripts, data assets, pending moves) move between computers without engines; a collaborator works in the stand-ins and editors, syncs to the main PC, and the main PC applies the changes through the plugins (with Undo when the editor is open, headless when closed) and sends back the result (pictures, compile/play results). First: research how others do engine-less collaboration end to end (Unity Version Control/Plastic, Perforce + Unreal multi-user, Diversion, Anchorpoint, Godot's text scenes), then a plan board. PLAN WRITTEN 2026-11-21: docs/COLLAB_PLAN.md and design boards (collab.json); the channel (git or hub) waits for research c-20261121-39.
- Later from the report: highlight-to-edit popover in docs (A4), night builds + phone scorecard, drive janitor, Hebrew voice → engine code.

## Agents and chat-first (Roee 19:3x; gap list RESEARCH_LOG 2026-11-20)
- ✅ (29.11) Why tasks fail (Roee: "what is on our side and what is on the providers' side"): `packages/shared/src/task-failure.ts` classifies every ended task and every failed step by side (ours / provider / model / user / unknown) and a stable code (path-not-allowed, privacy-scan with the rule name only, provider-error, rate-limit, quota, auth, timeout, stalled, no-output, tests-failed, stale-state, stopped-by-user, …), with a Hebrew/English hint; stored as `failure` on the task and `side`/`code` in dispatch-runs rows; failed steps keep their `reason` (tap in the steps list); a stop with no process settles a stale "running" task and a user stop is never auto-retried; the POST run text for GhostCLI/OpenCode is fixed; old tasks are classified once at start. GET `/api/task-inbox/failures?days=`; chip + "Why tasks fail" panel in `apps/web/src/FailureViews.tsx` (Task inbox and Runs pages). Tests: `task-failure.test.ts`, `inbox-failure.test.ts`.
- ✅ "Auto" chat model (Roee 2026-11-21): "✨ אוטומטי / Auto" first in the chat's model menu (chip "Auto · last pick"; picking a model turns it off), and "New chats start on Auto" in Settings › General. Per message: words + tool groups first, then a tiny JSON call to the small model beside (else the loaded main model, never a swap to route); policy: incognito never cloud, cloud only for kinds the user allows (default research), a picture → a model that sees, swap of the big local model only for a strong need (long Hebrew text / lyrics → DictaLM, multi-tool → Qwen), kept 3 turns per task; no swap while another chat uses the engine. Reason line above each reply ("Qwen3.6-27B — כלים", "· טוען את המודל (כ-16 שניות)", measured after the first load). Strengths per model (editable chips, family defaults) and the cloud kinds in Settings; router model Qwen3.5 2B recommended with one-click download+load beside (Settings and Models page). model-router.ts, auto-model.ts, conversations.ts, side-engine.ts (asker), routes/library.ts + engine.ts, ModelMenu.tsx, AutoModelSection.tsx. Boards AutoReasonLine, AutoModelMenu, AutoModelSettings (tools/design/scenarios/auto-model.json, not published). Research in RESEARCH_LOG 2026-11-21.
- ✅ Weak local model, five fixes (Roee's PC, DictaLM Thinking): no web_search for pure create requests ("תיצור לי תמונה/שיר": tool held back, and a query over 12 words or starting with a command verb is refused); invented links (download://, placeholder #/docs/) are taken out of answers and the prompt forbids inventing links, files or formats; the document tool has action "export" (pdf in the desktop app, docx, md) and returns a real file link; a local turn is capped at 8192 tokens and a cut-off turn is nudged once to answer briefly; documents follow the chat's language and ask_user is not for that. answer-links.ts, doc-export.ts, docs.ts, tool-router.ts, model-turn.ts, session.ts; note in RESEARCH_LOG.md.
- ✅ Song asked, pictures made (Roee's PC, DictaLM): a song/music/mp3 request (Hebrew and English: שיר, מנגינה, מוזיקה, אמפי3, mp3, track, beat) now routes to the audio group only (no web or images picks), with a line telling the model to call make_music; without make_music it says so and offers ComfyUI instead of drawing; generate_image refuses when the user's last message asks for music ("Not generated: the user asked for music; use make_music"). tool-router.ts, chat-tool-groups.ts, chat-tools-media.ts (ToolContext.lastUser).
- ✅ The shared task board on the hub (phone): the PC reports its board sealed to the user's own phones, on change only (open/taken/blocked items plus the last 20 done, metadata without details; offline phones get it when they come on). Tasks tab, Computer › Shared board: filters Open / Waiting on me / Done, owner chips (Claude / KesherAI / You), size, priority, the result line of done items, and Reopen, ↑ priority, give to the local model and a note, sent as sealed commands the PC applies through the board's own rules. Older PCs and hubs keep working (an older hub's refusal stops the reports on that link). Design boards HubBoard and HubBoardActions (tools/design/scenarios/hub-board.json, not published). hub-board.ts, hub-client.ts, task-board.ts (onChange), hub-protocol.ts, apps/hub/page/board.ts. The hub needs a deploy for the new `board` message kind.
- ✅ "The browser is too small": the browser pane starts at about 45% of a wide window (own remembered width, drag its edge, up to 80%), and an Expand button (⤢/⤡) gives it ~78% of the window with the chat narrow beside it; full screen on a phone. Boards BrowserWide, BrowserExpanded (tools/design/scenarios/browser.json).
- ✅ Hub: a task waiting for Run whose ask expired shows "Waiting for Run" with "Ask again" (new command inbox-ask, the PC asks "Run this?" once more) instead of "Not answering"; waiting for Run over 7 days also offers Cancel (Agents, Tasks and dashboard views).
- 👤✅ Decisions: a background helper continues where it stopped after a PC restart; helpers may use the browser and computer with Roee's approval per action (the approval card names the helper); documents open in a side panel in the chat.
- ✅ Open mind: a live progress card while it analyses (steps ticked, minutes read, ideas/tasks/questions found so far and the latest title, elapsed and time left; state from the server, survives leaving), works harder on noisy speech (implicit ideas, creative second pass, long transcripts in parts, never empty: summary plus inferred directions), and "Analyse again · depth N" (creative, small parts with Gemini flash when connected, then challenging its own result; earlier ideas kept). Design boards IdeasProgress* in tools/design/scenarios/ideas.json.
- ✅ Web search fallbacks (DuckDuckGo, DDG Lite, Mojeek, Bing; last good one first for 30 min), diagnostic GET /api/web/search-check (local only), and Gemini research writes no report when nothing was found (no invented sources). To test on the PC after the build: open /api/web/search-check.
- ✅ Web search that survives bot pages: every backend's hits are checked against the query (a page where most hits share too few query words, like Bing's random zhihu/baidu pages, counts as a bot page and the next backend is tried), new Yahoo, Startpage and Ecosia backends (order: duckduckgo, lite, yahoo, startpage, mojeek, ecosia, bing; their parsers are written from the known page shapes and not yet checked against live pages, so check /api/web/search-check on the PC), optional free Tavily and Brave Search keys in Settings > Web (used first, stored encrypted, never shown or logged; `/api/web-keys`), and the diagnostic shows `relevant: n` per backend.
- ✅ Default search engine in Settings > Web: "Automatic" or one backend (config `webEngine`), tried first with the others as fallback, the web_search result says which engine answered, each engine shows ✓/✗ from the last check with "Check now" (local only; the phone reads it; `/api/web-engine`). Design board WebSearchEngineKeys (tools/design/scenarios/web-search.json).
- ✅ Agents step 1: helper notifications, tokens and cost per helper, Usage line.
- ✅ Hub: Gemini (free) tasks with their own chip, group, status (waiting, running, deferred until the quota reset, done) and result; a "~N steps" estimate on every task (`estimateTaskSteps` in packages/shared/src/task-steps.ts, no model call) and "step X of ~N" while it runs, in the hub page and the PC inbox card; design board HubGeminiSteps.
- ✅ Agents step 2: persist helper runs, resume after restart, wake the lead when a background helper ends.
- ✅ Agents step 3: steer and continue a helper.
- ✅ Agents step 4: approval card naming the helper; helpers may use browser/computer/code with approvals; a test builder in the worktree.
- ✅ Agents step 5: plan card for multi-helper jobs; deep-research report as a document with sources.
- ✅ Chat step 6: one MediaView (audio/video/image) in tool cards, Download/Save chips, remembered chip with undo, browser thumbnail in steps.
- ✅ Chat step 7: documents as a side panel in the chat; artifact versions.
- ✅ Chat step 8: routing by meaning (Hebrew too), tool and connector toggles in the + menu.
- ✅ Research tasks in the task inbox (2026-11-21, no extra payment ever): `kind: research` (one report file, no check); big research to Antigravity with Run, small research automatic on the free Gemini key; no-payment guard (credit/upgrade/billing offers defer the task, the policy denies such steps).
- ✅ Design doc made by KesherAI (Roee 20:12): (1) shot scenarios as files in the repo (tools/design/scenarios/*.json: screen, size, mocked routes) + one script that renders every board with Playwright, no model needed; (2) a Design page in KesherAI (also phone/hub) that shows the boards from the repo, with the newest-change marker and comments; (3) sync: git is the single source; Claude's artifact is published from the same files by a script; KesherAI's self-work can run the script when the PC is on.
- ✅ Chat step 8b (Roee 19:38): when the chat wants a tool that is not installed, it says so and shows an "Install" button in the chat; the button opens a floating window with what it is, its size and where to save it (default the heavy-data drive), then installs and continues.
- ✅ Chat step 9: file reading in the + menu (audio, video, code), per-hunk accept/reject on helper diffs.

- ✅ Load on demand (Roee 2026-11-21): chat model, embeddings and ComfyUI start only when needed and unload after their own idle time (10/5/5 min, translator 5, "keep loaded" per engine) in Settings → computer; nothing heavy at start; never in the middle of work (gpu-guard idleDue, semantic.ts, start-engines.ts). sd.cpp already per job.
- ✅ Translator (Roee 2026-11-21, "מחולל תרגום"): translate.ts in core (loaded chat model → free Gemini flash → TranslateGemma 4B on demand); image/video/music prompts go out in English, "Prompt used" under the result; Translate page (#/translate) with one-click TranslateGemma download.
- ✅ Recording survives leaving the app (Roee 2026-11-21, "switching to a video stops the recording"): Open mind and Study record natively in the phone app's foreground service (notification with Pause/Stop; another app taking the mic pauses and resumes by itself, the gap is marked); elsewhere 5-second chunks into IndexedDB; "Resume" / "Finish" after a stop or reload (long-recorder.ts, rec-store.ts, LectureRecorder.java). Needs a new phone app build (APK on push to main).
- ✅ Automatic language detection for every speech-to-text path (Roee 2026-11-21): "My languages" in Settings › Speech, whisper language probabilities over 3 windows per 5-minute part restricted to them, script/garbage check with a retry, "Detected: …" line with "Transcribe again as …" on the mic button and in Open mind (lang-detect.ts, whisper.ts detectLanguages, speech-tools.ts; board SpeechMyLanguages) missing: Open mind has no "transcribe again" (the audio is deleted after reading); cloud STT keeps the app-language fallback

## Now (2026-11-19): research and code only, no new builds (Roee, 10:13)
- ✅ **Mark it and let the model work** (FUTURE_FEATURES), in all four editors:
  - ✅ Pictures: repaint the selection (earlier).
  - ✅ 3D: the "what to do with this part" box (earlier).
  - ✅ Video: ✦ With AI on the chosen clip: a picture from words, this shot in another look, or a video clip from words
    (through the chat; it goes in by itself at the clip's place and length). On main, not in a build yet.
  - ✅ Sound: ✦ With AI on the selection: music for it (through the chat; goes in by itself, cut and faded to the
    selection, under it or instead of it), or other words in a voice. On main, not in a build yet.
- ✅ The design doc: boards for ✦ With AI (video and sound) and the 3D picture / turntable buttons.
- ✅ Video: transitions between clips (Send to the chat → Between clips: dissolve, slide, wipe, circle, zoom, pixels,
  through white, fade to black; 0.3–1.2 s). Without overlap, so every time in the edit stays.
- ✅ Video: the transition shows in the player at each cut; "Between clips" is in the inspector (phone: ⚙ Clip).
- ✅ 3D turntable: its length (6, 12, 20 s) and size (the view's, or 1920×1080) from the 🎞 button's menu.
- ✅ Pictures: type text on the picture (a box by the words, the typing shows at once; Esc puts it back).
- ✅ Security scan 164: nothing to fix.
- ✅ The design doc: boards for transitions and typing text on the picture.
- ✅ Sound effects from words: Stable Audio 3 Small-SFX (ready flow, the chat's make_sound, and "A sound effect for
  it" in the sound editor). Not tried in ComfyUI on the PC yet (needs ComfyUI 0.22+ and a 3.5 GB download, with a yes).
- ✅ Fixed: ✦ With AI now finds the new song or video in the bank too (the chat keeps them there, not in its folder).
- ✅ Video: "continue this shot" (✦ With AI → Continue): the clip's last frame is set in motion through the chat's new
  animate_picture (Wan 2.2 5B), and goes in after it. Not run in ComfyUI on the PC yet.
- ✅ Video: a different transition at each cut (the clip's "Comes in with"; plain cut or any kind; seen in the player).
- ✅ Security scan 165: nothing to fix.

- ✅ 3D models with colours: TRELLIS.2 (MIT, native in ComfyUI 0.34+): the 3D editor's "A model from words, with
  colours" and "A model from a picture, with colours", and the chat's make_3d paints by default. The flow passed a real
  ComfyUI 0.46's validation in the workspace; not run with the real model (that needs the PC and a ~7.7 GB download).
- ✅ Paint an existing model (🖌 in the 3D editor): four views drawn by words (SD 1.5 + ControlNet depth) and baked onto
  it, with ComfyUI's own nodes; its geometry half ran in a real ComfyUI in the workspace.
- ✅ Security scan 166: nothing to fix.
- ✅ Security scan 171 (0.6.420–0.6.424): research fetch kept off this computer and the home network, Unity scene reader memory cap, one translation-model download, unload re-check, command grants tied to the asked command; lows in SECURITY_REVIEW.md.

- ✅ A study guide for a student friend (Roee, 11:50): a doc from installing to every study tool, only the study
  parts, with 17 real screenshots (desktop and phone) from 0.6.400 on a demo course.

- ✅ Helper agents (Roee, 12:39): docs/AGENT_BRIEF.md and .claude/agents (research, build); Claude leads,
  helpers research or build one task each and report back in 15 lines.
- ✅ A scene together for guests through share links (4d57785d). On main, not in a build yet.
- ✅ Sub-agents in the chat (2842e845): lead + research/build/lookup agents, a model each, strip, cards, Settings > Agents. On main, not in a build yet; the real model swap and Antigravity as an agent need a test on the PC.
- ✅ Research: helper agents inside KesherAI (lead + research/build/lookup helpers, a model per helper, GPU-aware).
- ✅ Research: a task inbox (Claude → git → KesherAI on the PC → Antigravity / local model → agy/* branch → Claude
  reviews). Roee (12:5x): Antigravity runs only when he presses Run, one at a time, for now; KesherAI may push
  only agy/* and the inbox branch. Defaults until he says otherwise: 10 Antigravity tasks a day, Gemini's default model.
- ✅ Naming (Roee, 13:20): in Hebrew they are "סוכנים" (lead: "סוכן ראשי"; "סוכן מחקר/בנייה/חיפוש"), not "עוזרים". Design doc boards renamed.
- ✅ **Kesher Cloud hub** (Roee, 12:56): ✅ backend v1 (0d228a76); ✅ screens: the hub page, Settings > Kesher Cloud, Phone/Computer/Cloud (6254d9bc). ✅ Live at hub.roeetal.com (2026-11-19 18:40): Worker kesher-hub from main (root apps/hub, auto-deploys on push), secrets ALLOWED_EMAIL + GOOGLE_CLIENT_ID, Google sign-in works. ✅ Pair the PC (0.6.401); ✅ Claude path set (scheduled task "Kesher hub (cloud)": API trigger only, KesherAI repo, no connectors; secrets CLAUDE_TRIGGER_ID + CLAUDE_FIRE_TOKEN). ✅ In the app, Google sign-in is hidden in the embedded view; pairing by code is the main action and "Open in the phone's browser" (de70c8f inWebView, inAppNote; checked 2026-11-21).: a small KesherAI web app that is always on, open only to Roee's Google
  account. It knows which devices (PCs with KesherAI, the phone) and agents (Claude, Gemini/Antigravity, …) are
  on, connects them, and routes a task to a cloud tool when no device is on, so the PC need not stay on.
  Research first (Sonnet helper): hosting that is free or cheap, sign-in, how it reaches Claude only through his
  Max plan (e.g. Claude scheduled tasks / the task inbox in git) and Gemini (Jules?), security.
- 🔨 Roee (13:14): the hub at hub.roeetal.com (domain already on his Cloudflare). Later: anyone can host their
  own hub on their own site, set up from KesherAI (a plugin/setup wizard) — research before building. Roee (2026-11-20):
  a hub builder tool, quick and easy (FUTURE_FEATURES, "Hub builder"). hub live (0.6.401); missing: the hub builder for self-hosting
- ✅ Roee (13:14): the phone app's top-bar toggle Phone / Computer becomes Phone / Computer / Cloud (Cloud = the
  hub inside the app; works when the PC is off). Board PhoneWhereToggle; built with the hub screens. (0.6.401)
- ✅ Roee (13:16): the hub as a Claude custom connector (remote MCP on the same Worker, OAuth for his account): (99a51d5 remote MCP at /mcp, OAuth for the owner only; 0e492d0 a5dc3de hardening)
  Claude stays the lead, the hub is its hands (devices, send a task to Antigravity / local model, results,
  approvals), all inside his Max plan. Research first (incl. how others do it), after hub v1. not built
- ✅ Research Google's terms for unattended Antigravity in depth (Roee: "remember to check it in depth"). (research done, see below)
- ✅ Design doc: boards from the real screens (agents, hub).
- ✅ Task inbox (77169e22): Antigravity only on Roee's own Run, from the PC or the phone (one ask = one task, 30 min); push only agy/* and kesher-inbox. Needs a live test on the PC.
- ✅ Research: Google's terms for Antigravity (Run per task OK; unattended not on AI Pro; Jules/AI Studio key for that).
- ✅ The same Run ask for `@antigravity` in the chat agents (9327418a).
- ⏸ Paused (Roee, 14:40: near the weekly usage limit; resume when he has set up the hub): research on the hub as a Claude connector. Stopped at: reading Claude's custom-connector auth and tool-permission docs; nothing written to RESEARCH_LOG yet.
- 👤 Roee wants an update when the inbox is ready AND the hub site is live (needs his Google OAuth client + Cloudflare).
- ✅ Usage tracker: docs/usage (track.py + charts); re-run after each build.

## Next focus (Roee, 2026-11-20): finish the agents work, then focused usability (Gemini research in RESEARCH_LOG)
- ✅ Hub: why the PC showed Off (link never started at launch / after pairing; dead links) fixed; Claude's inbox tasks
  in the hub ("from Claude"); this chat's agents in the hub (tools/hub-report, group "Claude chat"). In 0.6.402.
- ✅ Roee: update the PC to 0.6.402, check it shows Online, turn on tasks + agent activity for it; approve the two inbox
  tasks (c-20261119-01 local, -02 Antigravity). Next chat: pair it with tools/hub-report (he approves the code).
- 👤 Chat 2 (2026-11-20): hub-report cannot reach hub.roeetal.com from this cloud session (proxy 403, host not on the
  session's network allowlist). Roee: add hub.roeetal.com to the Claude Code environment's allowed hosts, then pair.
  Inbox check 14:15: both tasks still without results/ and no agy/* branch (waiting on the PC at 0.6.402 + Run).
- 👤 Chat 3 (14:15): still 403 (hosts added to the environment 17:1x; works from the next chat) from the cloud (hub and Google's Gemini hosts); inbox unchanged since 2026-11-19 19:50.
- ✅ Gemini second-opinion guide (Roee's PDF): via the inbox until the hosts are allowed (GEMINI_RESEARCH.md).
- ✅ Usability gap list against the code (RESEARCH_LOG 2026-11-20; written by a parallel chat 2, which Roee closed: chat 3 continues).
- ✅ Batch 1 server: cache_prompt + id_slot for llama.cpp, cached tokens in the usage event, stable tool order (Opus agent).
- ✅ Batch 1 server (cache_prompt, id_slot, cached tokens, stable tool order) and screens (token line under answers, cache in Context); fixed: Store apps counted as games paused the inbox.
- ✅ Design doc boards for the token line; 0.6.403 available.
- ✅ PC Health duplicates: never offer files inside projects (Unreal Content, git repos, node_modules); it offered Unreal StarterContent .uasset copies (Roee's cleanup 15:35: only 2 safe copies removed).
- ✅ PC Health: show the drive of each program/game; a 'move to another drive' for LM Studio / Ollama models (Roee's C: filled up).
- ✅ Roee (14:33): the hub must show ALL his tasks and what every agent works on, from any device he signs in with (today: "Kept on this device, the hub keeps no tasks"). Research how others sync (sealed per-account store vs devices publishing sealed snapshots), keep end-to-end sealing; then design doc, then build. Include kesher-inbox tasks and live agents.
  ✅ Research (RESEARCH_LOG 2026-11-20, account key K, sealed records). Roee: inbox tasks show in full on every device; done tasks kept 90 days; recovery code: default at first setup (he asked what happens if everything resets: explained). ✅ Step 1 (shared seal module, 4396266). Roee (15:34): store the tasks in HIS Google Drive, fetched through the Google account on his devices and the hub; ✅ research (c1f9947: appDataFolder, create-only record files, K file in Drive). ✅ Steps 1-2 (record names + Drive store, d01aece). ✅ Steps 3-5 (PC side + Settings, hub page + phone, agent snapshots + sync ping). In 0.6.405 (3-4); 5 on main. 👤 Google Cloud: Drive API ✅, drive.appdata ✅, privacy page live (roeetal.com/KesherAI/privacy/), branding links filled; Roee saves Branding and publishes (Audience). 👤 Later (Roee 15:45, resting): Google Cloud setup (Drive API, drive.appdata scope, publish to In production), reconnect Google on PC and phone., then the design doc, then batch builds.
- ✅ 0.6.406 on the PC (Roee 18:xx); tasks sync connected (Drive OK, 0 tasks at 19:22, being checked). PC cleanup: LM Studio models moved to the E: drive, C: copy deleted; 20 compressed videos' originals binned and bin emptied (C: ~160 GB free).
- 👤 Run inbox tasks c-20261119-01, -02 and c-20261120-01 (Antigravity research: browser + computer control).
- ✅ Batch 2A: Unity core tools (compact hierarchy + inspect_object, modify_scene, import_sprite, create_pbr_material). (8ceab6c 94aa3af 25c1298 5392e12)
- 🔨 Usability, in the research's order: (1) routing + KV cache + a visible token footer; (2) typed blocks in the chat night run: typed blocks done (ccacb66 539cb4b 4fd5f94 035a5f2), token savers (e505b5d 3b55039 4c63277 15aaa9d); missing: re-check steps (3) and (4)
  (step accordion, live media card, inline zero-token actions, approval card, side canvas); (3) Unity core toolset at
  100% (reconnect after domain reload, main-thread queue, one Undo per turn, compile-fix loop); (4) ComfyUI → Unity
  end-to-end demo. First a gap list against what exists, then the design doc, then builds. (fc714f2 498e496 fb4b88d f13881b; 0.6.403) missing: inline actions, side canvas, ComfyUI-Unity demo

## Builds
- ✅ 0.6.397 and 0.6.398 are available in the app.
- ✅ 0.6.399 is available too.
- ✅ 0.6.400 is available (Roee, 11:16: "add the 2 things, then a build and stop"). Stopped after it.
- ✅ 0.6.404, 0.6.405, 0.6.406 available (PC Health project-safe cleanup + drive per program; Drive sync groundwork). Build 3 of 5 since scan 166.
- ✅ 0.6.403 is available (token/cache line, prompt cache).
- ✅ 0.6.402 is available (2026-11-20 ~13:55): the PC stays connected to the hub, inbox tasks and live agents in the hub.
- ✅ 0.6.401 is available (19:5x): chat sub-agents, Kesher Cloud (PC pairing), task inbox, Phone/Computer/Cloud, scene guests, AI in video and sound. Two tasks on kesher-inbox (c-20261119-01 local, -02 Antigravity).
- ✅ Live agent tracking in the hub (Opus agent; on Roee's last usage credits, commits per step).

## Roee (2026-11-20 17:12): add to KesherAI
- ✅ Browser control + debugging like Claude in Chrome, for the user's own Chrome (extension) AND KesherAI's built-in browser: open tabs, read the page as text/accessibility tree, click/type, console messages, network requests, run JS, screenshots/GIF; site permissions and the same safety rules (no passwords, ask before submitting). Research first (Claude in Chrome, Playwright MCP, Chrome DevTools MCP, browser-use). (480affc 201c542 295839f 2e6c0fa; extension store release held)
- 🔨 Computer control like Claude's computer use (screenshots, click/type, per-app access, tiers for browsers/terminals) and control of the computer's features (settings, files, apps) — through KesherAI, with approvals. Research first. missing: safety tiers and UIA tools not committed yet night run: phases 0-7 and vision done (480affc 201c542 295839f 2e6c0fa b0b2a5a 8184be2 9b98b80 c44b7fc); missing: computer control beyond Windows, extension 0.3.0 store release waits for Roee

- ✅ M (Roee 29.11 18:17) Browser instances: several KesherAI browser profiles side by side (own cookies, storage and
  sign-ins each, e.g. two Google accounts), named and coloured; pick the instance in the pane, on the phone's remote
  browser and in the Gemini reader / agent browser tools (default instance); add / rename / delete (delete wipes it).
  Done 29.11: desktop `pane-tabs.ts` (tabs per owner/instance, InstanceStore, debugger policy), `browser-pane.ts`,
  `user-agent.ts` (Google sign-in fix), core `remote-browser.ts` + `routes/remote-browser.ts` (tabs/instances on the phone,
  no CDP), `browser-bridge.ts` (no blanket block), web `BrowserInstances.tsx`, `BrowserPanel.tsx`, `RemoteBrowserView.tsx`;
  boards in tools/design/scenarios/remote-browser.json.
- ⬜ M (Roee 29.11 18:18) Gemini writes code: prompt-generator kind "code" ("KesherAI#<n> code: <task>") with the task, the
  relevant files (public repo on GitHub) and the code rules; the reader saves Gemini's answer as a patch proposal on a
  branch; an inbox executor (OpenCode / GhostCLI / local) adapts it to the real code, runs the tests and submits; Claude
  reviews before merge. Only non-sensitive tasks (same rule as the other outside providers).
- ⬜ M (Roee 29.11 19:10) KesherAI ships a release itself, as a trial: an inbox "release" job (local model or OpenCode
  through KesherAI) that follows the release recipe (docs/LEAD_GUIDE.md: merge reviewed branches, full tests, e2e, bump,
  push main + release, watch CI partway, install on the PC, chat checks, the 3 updates) with Claude watching and able to
  stop it; first run on a quiet set, Claude reviews every step; result into the usage log.
- ⬜ M (Roee 29.11 20:12–20:23) Shared travel key for every KesherAI user: a small shared service (Cloudflare, like the hub)
  holds Roee's Travelpayouts token; every KesherAI sends flight-price queries there (per-user rate limit, shared
  cache per route/month, the token never leaves the service); a personal key stays optional and wins when set.
  First: research Travelpayouts' terms for showing data to all app users through one partner token (Gemini).
  Build it as an MCP server too (Roee 20:25), so Claude, Gemini and other MCP clients can search flights through it.
- ⬜ M (Roee 29.11 20:31) Git / GitHub sign-in from KesherAI's own browser instead of a personal access token: OAuth
  (GitHub device flow or web flow with a loopback redirect, like the connectors' OAuth in mcp-oauth.ts) in the built-in
  browser; the token is stored sealed and used by KesherAI's git operations (push, PRs, the inbox runners); sign-out
  revokes it; phone: sign in through the remote browser.
## Waiting on Roee 👤
- ⬜ M (Roee 29.11 17:46) Gemini designs screens too: the prompt generator gets a "design" kind ("KesherAI#<n> design: <screen>")
  whose prompt carries KesherAI's design tokens (colours, fonts, radius, spacing from styles.css), the 390 px phone rule,
  Hebrew RTL and an existing board picture as reference; Gemini (Canvas) answers with one self-contained HTML mock-up;
  the reader saves it to tools/design/mockups/<id>.html, renders it to PNG (desktop + 390 px) and adds it to the design
  doc as a "proposal" board next to the real-app boards. Claude only reviews.
- 👤 (29.11 17:07) Together with the Travelpayouts key: set up Gemini scheduled research tasks in KesherAI's built-in
  browser, each named "KesherAI research: …" (Claude prepares the prompts by category order). Then KesherAI's
  "Gemini research reader" (scheduled; reads only those chats, never sends prompts) saves each result to docs/research,
  RESEARCH_LOG and work-list tasks with the local model; Claude gets only the summary. ✅ M: the reader is built (29.11): packages/core/src/gemini-reader.ts (+ .test.ts, routes/gemini-reader.ts, pane action "hidden-read" in apps/desktop/src/browser-pane.ts, `TaskInbox.recordResearch`), settings card + chat page apps/web/src/settings/GeminiReaderCard.tsx, ResearchReaderSurface.tsx, research-reader-surface.ts; prompt generator "KesherAI#<n>" (also on work-list rows); plan chats write docs/PLAN_SUGGESTIONS.md; free Gemini key takes small low-risk code tasks (task-inbox.ts); board tools/design/scenarios/gemini-research-reader.json. Left: the browser part is untested on a real Gemini page (browser part reviewed by Claude).
- 👤 When convenient: 🖌 paint a model (ComfyUI 0.46+; asks before downloading SD 1.5 + ControlNet depth, ~2.8 GB).
- 👤 When convenient: a 3D model with colours (update ComfyUI to 0.34+; it asks before downloading TRELLIS.2, ~7.7 GB).
- 👤 When convenient: try the 3D editor's "A model from words" (ComfyUI; asks before downloading Hunyuan3D 2, ~4.9 GB).
- 👤 When convenient: try "continue this shot" (needs the Wan 2.2 5B flow in ComfyUI; it asks before downloading).
- 👤 When convenient: try sound effects (needs ComfyUI 0.22+; it asks before downloading 3.5 GB).
- ✅ Install 0.6.400 from the app and check (what to check is in the chat's "available" messages).
- 👤 The guest test from the phone (shared projects).
- 👤 A stronger model for writing chat reports.
- 👤 Unreal AutoShooter has no levels: noted only, not fixed (Roee's call).

## Next, from FUTURE_FEATURES (code only)
- ✅ Say on screen what loaded a model ("Loaded because: …" on the Models page and in the computer's details).
- ✅ A scene together (Unity Studio style): each person's colour chip, camera (a cone with the name) and selection,
  and follow their view; for this computer, the phone and paired devices. ⬜ Later: guests through share links. (partly: 82a971a guests write in a shared chat; sign-in guests by share link not built)
- 👤 Open items that need Roee: Magic Tab (testing at the keyboard), the npm SDK (an npm account), Google sign-in for
  email invites, the Unreal levels bug (Roee: later).

## Later (agreed)
- ✅ A 3D model from words without the chat (＋ Add → A model from words: a picture, then Hunyuan3D 2 on the computer;
  the first time it asks before downloading the 3D model). Not run in ComfyUI on the PC yet.

## Full backlog (everything Roee asked for, 2026-11-20)
Every area below is its own `## Backlog:` section (one line per feature; ✅ = already in the code, with where).

## Backlog: Chat and UI
- ✅ Typed chat blocks: fold consecutive tool calls into one line ("7 steps"), like Claude's step list (in code: Activity.tsx ActivityGroup)
- ✅ Live progress and preview of a media job inside the chat bubble (4fd5f94 ComfyUI socket steps, preview frames, Cancel; checked 2026-11-21)
- ✅ Inline zero-token action buttons under a result (Import to Unity, Apply, 4 variations) (c7ae62b file chips) (ccacb66 4fd5f94)
- ✅ Side canvas for heavy results: images, PBR maps, code diffs (02094ed documents) (539cb4b)
- ✅ Unity and ComfyUI status chips in the composer of every chat, live when the Editor closes (f13881b Unity chip; 2ee1740 41a33bd ComfyUI chip in every chat, Unity chip in plain chats once in use)
- ✅ Approval card shows the diff or object list for Unity scene changes (e72dc60 helper hunks) (035a5f2)
- ✅ Router that picks tool groups and model size per turn; pin agent kinds to their own engine slots (fc714f2 tool groups; 15aaa9d model size per turn, slotKind main/helper/other via llamaCppFields; checked 2026-11-21)
- ✅ One shared chat component everywhere; the new-chat box on the main screen gets the same + menu (ComposerBar + useChatAttach in every box; 846a898 tools in this chat and approvals mode on the start screens)
- ✅ Rich + menu: files, camera, projects, devices, skills, memory and more (apps/web/src/AddMenu.tsx)
- ✅ Built-in slash commands /compact /fork /model /new /status /goal /side (FUTURE_FEATURES, built 2026-11-18)
- ✅ Reading aloud off by default, stop once started (Settings > Accessibility)
- ⬜ Full design refresh, desktop and phone: colour-coded, light, one unified menu on a shared base not built (docs/REDESIGN_PLAN.md)
- ✅ First-run welcome with tappable roles (developer, artist, student, ...) that pick the tools; tools in categories (in code: Welcome.tsx, roles.ts)
- 🔨 Apple-style menus (act on finger lift); long-press drag to reorder sidebar buttons; user shortcuts (SidebarEdit.tsx) missing: finger-lift menus, long-press drag
- ✅ Look changes: styles from words, web pictures, presets, full dark for HDR, synced look, reset (FUTURE_FEATURES)
- 🔨 Look: backgrounds, fonts, icons from the web, SteamOS-like ordering; AI restyle that never touches functions (appearance.ts, change_look) missing: icons from the web, SteamOS-like ordering
- ✅ Gamepad support with controller hints and on-screen keyboard (apps/web/src/gamepad.ts)
- ✅ Console mode with big buttons for the ROG Xbox Ally X, and a gaming AI helper in it (PadHints.tsx gamepad) (e480a7d)
- ✅ "Open mind": record a brain dump, sort it into prompts, research each idea (in code: ideas.ts)
- ✅ Hugging Face search filtered by what runs well on this computer, each result marked (huggingface.ts search) (dd2dae7 ddbf223)
- 🔨 Train models from the UI: pick the kind, show what is supported, plug the result into a category (TRAINING.md) missing: kinds beyond picture LoRA and chat model
- ✅ Import settings, agents, chats and personas from other apps; chats from ChatGPT, Claude and Gemini (in code: chat-import.ts, persona-import.ts, claude-code-import.ts)
- ✅ Setup guides for each part, kept as files in the repo (docs/UNITY.md, UNREAL.md ...) (3446d4a 4e6ab69)
- ✅ Queue messages while a chat is busy: editable chips, Send now, Stop clears the queue first (Jan 0.8) (in code: chat-queue.ts, chat/QueueChips.tsx)
- ✅ Steer mode: a message sent mid-run joins the running turn at the next tool step (setting: queue or steer; Cursor) (in code: session.ts injectSteers)
- ✅ Highlight-to-edit in documents and artifacts: select text, describe the change, only that span is rewritten, diff shown (Claude) (in code: shared/span-edit.ts, routes/span-edit.ts, SpanEdit.tsx)
- ✅ Version arrows ‹ n/m › on edited or regenerated messages, switching branches in place (Claude, ChatGPT) (in code: branch-versions.ts; regenerated answers already had them)
- ✅ Thinking picker for local reasoning models in the model menu: off, low, high (Open WebUI 0.12, LM Studio) (in code: thinking.ts, ModelMenu.tsx)
- ✅ Context ring in the composer from the last call's prompt size; offer /compact near the limit (in code: chat/ContextRing.tsx, budget.ts pinnedBefore)
- ✅ Turn status line and duration under a busy answer: running a tool, waiting for approval (Cursor) (in code: turn-status.ts, chat/TurnStatusLine.tsx)
- ✅ Shared chat mode Allow replies: guests write in the same thread, names, live streaming, typing (Open WebUI 0.12) (82a971a d701c61)
- ✅ Realtime voice hand-off: a small voice model talks, the chat's model works, approvals stay on screen (Open WebUI) (753829f f21401a)
- ✅ Memory topics view (edit or delete a topic) and an opt-in monthly recap card (Claude) (in code: shared/memory-topics.ts, memory-store.ts, pages/MemoryPage.tsx: search, merge, move, recap with Remove)
- ✅ Command palette lists chats and projects; /archive instead of delete; day separators in long chats (LM Studio) (in code: chat-archive.ts, pages/ArchivedPage.tsx, CommandPalette.tsx)

## Backlog: Game engines
- ✅ Unity: Test button that enters Play mode and reports result and console (in code: unity-test.ts)
- ✅ Unity: checkpoint and rollback before every agent edit (4c3f6da)
- ✅ Unity: reconnect after a domain reload; show "waiting for Unity" and retry the command (f13881b)
- ✅ Unity: one Undo group per chat turn (also for unity_command and script_eval) (498e496)
- ✅ Unity: compile-fix loop with at most 2 automatic fixes, errors returned as file, line, message (fb4b88d)
- ✅ Unity: create a new project through Unity's CLI without an existing one (packages/core/src/unity-cli.ts)
- ✅ Unity: embedded graphs and state graphs read and edited (integrations/unity/com.kesherai.bridge KesherGraph.cs)
- ✅ Unity Visual Scripting node editor that supports everything the engine does and syncs on open (d0153c0)
- ✅ Unity C# shown as visual nodes and translated back to code (in code: csharp-graph.ts, ScriptNodes.tsx)
- ✅ ComfyUI to Unity demo: one request becomes an imported PBR material on a selected object (45 s) (5392e12 PBR material) (df1de61)
- ✅ Tools for a seamless albedo plus normal, roughness and AO flow, and a UI-sprite flow (generate, remove background) (comfy-flows.ts, bg-remove.ts) (df1de61)
- ✅ Intent routing: "make a tileable wall texture" picks the PBR flow by itself (df1de61 flowIntent in tool-router.ts; checked 2026-11-21)
- 🔨 Unreal: Blueprint node editor that supports everything the engine does; the page works with Unreal closed (BlueprintCanvas.tsx, 5c302ab) missing: full node coverage, editing with Unreal closed
- ✅ Unreal: Test button that runs a Blueprint in Unreal, with gameplay input tests (MCP 5.9 toolsets) (blueprint-test.ts) (254b768)
- 🔨 Unreal: inspect_level and apply_material tools; profiling against the chosen target phones (c9be703 inspect_level and apply_material built; missing: profiling against the chosen target phones)
- 🔨 Unreal: code views for C++ and Verse; Blueprint to Verse; prepare for UE6 (cf6bace Source view, blueprint-code.ts) missing: UE6 preparation
- ✅ Specialised engine agents: materials, VFX, level design — `engine_agent` routes a job {job, engine, constraints} → {artifacts, verification, diffs}
  - Research 29.11 (docs/research/r-20261129-01.md, GhostCLI): three agents, one contract; the chat routes, never edits; per-agent prompt + tool allowlist; a verifier returns failures to the same agent.
    ✅ M registry + router (packages/shared/src/engine-agents.ts, packages/core/src/engine-agent.ts; reuses the engine specialists through `delegate`, no second loop; "auto" guards the chat's own agent tools, engine-specialists.ts `guardDirect`);
    ✅ allowlist enforced, also on Unreal's `call_tool` (engine-specialists.ts `MCP_DENY`: a level job cannot reach Niagara);
    ✅ S verifier: read-back, compile/log errors, screenshot behind an experimental setting; a failure goes back to the same agent once, then reported as it is;
    ✅ M material agent with the existing tools (make_pbr_texture, unity_create_pbr_material, unity_texture_settings, unreal_apply_material, godot_edit);
    ✅ M level agent with what exists (unity_blockout, unreal_blockout, level_arrange, Godot CSG nodes through godot_edit);
    ✅ step card in the chat, desktop + phone (apps/web/src/EngineAgentCard.tsx, engine-agent-surface.ts; board tools/design/scenarios/engine-agents.json);
    ✅ "use a specialised agent: auto / off" + experimental picture check on the Games page (engine/EngineAgentsSetting.tsx, /api/games/agents; one setting for all game projects);
    ✅ S Qwen 27B harness: evals/agents/{materials,vfx,level}.jsonl (5 jobs each) + evals/agents/run.ts (fake engine, PASS/FAIL + retries; run it on a real model through KesherAI);
    ✅ material_graph chat tool (material-graph-tool.ts): node ops on the 3D editor plugin's MaterialDoc, graph kept by name, export to a Unity Shader Graph (Assets/KesherAI/Shaders, after approval) or the Unreal command; not yet in the material specialist's allowlist (4ae05c4);
    ✅ S Niagara typed user parameters + scalability checks (packages/shared/src/niagara-params.ts; tool wiring waits for the bridge command);
    ⬜ (needs PC) L C++ KesherNiagaraBridge editor module (stack edits, renderers, user params, FScopedTransaction) and M Python verify helper (ticking-world particle count; research gemini-2026-12-01-niagara); wire the S checks into a tool then;
    ⬜ (needs the real PC: toolset names are unverified, open Unreal once) S Niagara spike: modules/emitters beyond a template copy + user parameters (5.8 toolset names unverified);
    ✅ Godot GridMap cells, ParticleProcessMaterial (any built-in resource) and navmesh bake: godot_edit ops `set_cells`, `new_resource`, `bake_navmesh` (bridge 0.1.3, one undo step each; diff preview; no longer "not supported yet"); needs a check in a real editor;
    ✅ Godot screenshot with the editor closed: `captureGodotFrame` (Movie Maker mode; `--headless` has no renderer; research gemini-2026-11-30-godot-4-x); ✅ wired as the chat tool `godot_capture` (shown in the chat, also on the phone); ⬜ Unreal game-thread pump (research gemini-2026-11-30-unreal-engine-5-x: Python `register_slate_post_tick_callback` draining JSON-RPC, frame-synced `take_high_res_screenshot`): the shipped KesherAIBridge C++ plugin already runs commands on the game thread, so a second Python pump would duplicate it; only the frame-synced screenshot wait is new, and it needs a real Unreal to verify (PC);
    ✅ Unity ProBuilder (research gemini-2026-12-01-kesherai-engines-automating-un): `unity_probuilder` chat tool (unity-probuilder-tool.ts; create cube/stair/cylinder/prism, extrude faces by direction, describe; one Undo step; probe says "install ProBuilder" when missing; in the level agent's allowlist; the approval card is the scene-diff card, board SceneDiffProBuilder in scene-diff.json, not rendered); ⬜ check the generated C# in a real Unity with ProBuilder (PC);
    ⬜ Unity VFX Graph authoring (the research says: internal assembly `InternalsVisibleTo`, op-script, bridge assembly with soft references): needs a C# editor module compiled in real Unity, so it waits for the PC;
    ⬜ Unreal 4.27: not covered by the new research (it is UE5 only); stays with the local model (t203);
    ⬜ Unity VFX Graph assets: no tool yet (marked "not supported yet"; ProBuilder is done above);
    ⬜ verify the screenshot check and the compile read-back on real editors (Unity console may hold older errors).
- ✅ Unity package 0.2.12 installs on 2021.3, 2022.3 and Unity 6 (Pipeline and Visual Scripting parts by versionDefines; docs/UNITY.md)
- ✅ Unreal plugin 0.1.27: "Install in all projects" with each project's engine version and result; current ones skipped; 5.8+ MCP offer per project
- ✅ "Convert with AI" for an unsupported engine version or a compile failure: warning (he/en), a task-inbox task for Antigravity or the local model, a copy only, its own branch (engine-support.ts)
- ✅ Unity scene reader: streamed and fast (parallel cached GUID index, size/time guards, binary scenes explained), scenes outside Assets/Scenes, versions read from ProjectVersion.txt
- ✅ Unity: report a compile failure of the package back from Unity to offer "Convert with AI" (Unreal does this already)
- ✅ Install an AI-converted plugin copy (1b6a3a4) after review (the conversion task only makes the branch)
- 🔨 A Unity-like workspace inside KesherAI (research gemini-2026-11-30-game-engines-a-unity-like-work): ✅ first pass, the card's "Workspace" button opens tabs Scene (existing inspector: tree + properties) / View (engine picture on a tap, smaller in remote, engine-only) / Code (existing source view) + "Open in chat" naming the pane; 390 px and remote; design boards tools/design/scenarios/engine-workspace.json (WorkspaceScene, WorkspaceView, WorkspaceViewClosed; not rendered yet: run tools/design/render.ts after a build); apps/web/src/engine/EngineWorkspace.tsx;
    ✅ chat card for the workspace: `game_workspace` tool (game-workspace-tool.ts) → surface `engine-workspace` (engine/EngineWorkspaceCard.tsx, workspace-surface.ts), panel = the same EngineWorkspace, phone full screen, remote; boards WorkspaceChatCard / WorkspaceChatPanel; surface budget 30 KB is an estimate until `pnpm measure:surfaces` (80dce5e);
    ✅ console tab (Console pane, filter errors / warnings+ / all; GET /api/games/console, game-console.ts; Unity + Godot, Unreal says why not; board WorkspaceConsole);
    ✅ live view: "Live" button in the View tab (slow loop, slower on a phone, backs off after failures, pauses when hidden; liveIntervalMs) and, on a wide local desktop window, the picture beside the scene tree;
    ✅ (read-only) Materials and Animation tabs (the inspector with a file filter, `inPane` in workspace-line.ts; Unity also lists .anim/.controller) and a Graphs tab that links to the node editor page (Unity, Unreal); seven tabs scroll on a phone; board WorkspaceMaterials (c09b8bd);
    ✅ design board for the code tab: WorkspaceCode (1d4aa22); note: design-scenarios.test fails on two titles over 160 characters in editors.json and remote-viewer-controls.json (not from this change).
- ✅ Draw on a screenshot from the phone and send it as a change request to the engine (Annotator.tsx) (fadc4d4)
- ✅ Play a web build on the phone (Unity and Godot Web; Unreal shows why not): packages/core/src/web-builds.ts, routes/game-web.ts, apps/web/src/engine/WebPlay.tsx, tools/design/scenarios/games-web-play.json
- ✅ Godot support: bridge addon, scenes, nodes, scripts, run and log (FUTURE_FEATURES)
- ✅ Minecraft and Roblox modding (mod_new, mod_build) and UEFN / Verse files (FUTURE_FEATURES)
- ✅ Fab search, installed Unreal plugins list and rebuild for another engine version (FUTURE_FEATURES)
- ✅ Phone build targets chosen by phone model, known engine bugs checked before builds (FUTURE_FEATURES)

## Backlog: Models and agents
- 🔨 Cache: fixed engine slot per agent kind, slot save and restore around ComfyUI VRAM use (15aaa9d router slot pinned, chat slot kept around heavy ComfyUI jobs; missing: a fixed slot for every agent kind)
- ✅ Findings-pack limit (200-400 tokens) for helper agent reports; per-turn cap of 4-6 loaded tools (3b55039 4c63277)
- ✅ Tool outputs pruned after 2 turns with a summary line and a pointer to the full output on disk (e505b5d)
- ✅ Calibrate the local engine to the computer (speed against accuracy); chats-at-once setting (in code: calibrate, ChatsAtOnce.tsx)
- 🔨 Download the right engine and models for the hardware (NVIDIA, Intel, AMD) automatically, no button (downloads/hardware.ts) missing: fully automatic, no button
- ⬜ Smart split of one task across connected computers by hardware; per-chat device choice; laptop gets no heavy work not built
  - (1.12) report `gemini-2026-12-01-kesherai-models-smart-split-of.md` not broken into tasks yet (outside this build: needs a second computer)
- ✅ Local model carries tasks during Claude's weekly cooldown, one after another without crashing (SelfWorkPanel.tsx); the automatic hand-over is built and on by default (`packages/core/src/cooldown-handoff.ts`, `config.cooldownHandoff`, `routes/self-work.ts`; a Claude chat that hits a limit starts it); ⬜ not tried on the PC
- 🔨 Ideal local model: Hebrew and English, strong at code, many tools; code sessions answer in Hebrew
  - ✅ (1.12) per-task picks for this computer, pure ranking with the zero-spillover rule (weights + projector + KV at the largest context that fits + 1.5 GB headroom): `packages/shared/src/model-recommend.ts`, route `GET /api/models/picks`, card `TaskPicksCard.tsx` on Models → Chat; test `model-recommend.test.ts`; board ModelTaskPicks (`tools/design/scenarios/model-task-picks.json`)
  - ⬜ M: apply a pick in one tap (download + load with the shown context, q8_0 KV, Flash Attention) - needs the download
  - ✅ (4.12) M: auto-route by task already built (`model-router.ts` Hebrew writing -> DictaLM, image -> vision, `AutoModel.pick`/`load` swaps the main model); the missing part now added: page-cache warm of the next GGUF during the swap (`packages/core/src/page-warm.ts` `warmFile`: reads only the RAM free beyond 2 GB, stops when the load is done, test `page-warm.test.ts`, called in `AutoModel.load`)
  - ✅ (4.12) S: pre-load badge already exists on every local model: `RatingBadge` (green/yellow/red from `estimatePerformance`) in the Models list, phone too (`apps/web/src/Estimate.tsx`, `pages/Models.tsx`); the curated card uses `needGb`
  - ✅ (4.12) S: spill warning already exists: the red "slow" badge in the list and the fit plan's "parts in system memory: slower" line (`apps/web/src/FitPreview.tsx`), the curated card marks "Slow" (`TaskPicksCard.tsx`)
  - ⬜ S: refresh the curated list when a newer report arrives (the list is data in model-recommend.ts)
- 🔨 Test DeepSeek V4-Flash and tune Qwen 3.6-27B for the PC; goal is Claude-like quality locally
  - ✅ (1.12) test plan `docs/MODEL_TEST_PLAN.md` and harness `packages/core/src/model-harness.ts` (PP/TG at 512/8K/32K, time to first visible token, JSON suite, Hebrew suite); test `model-harness.test.ts`
  - ⬜ 👤 Roee: approve the download of Qwen 3.6-27B `UD-Q4_K_XL` (~17 GB) and Qwen 3.8-27B `Q4_K_M`; DeepSeek V4-Flash (86-105 GB) only if he wants a batch model
  - ✅ (4.12) M code: "בדוק מודל / Test model" button on every downloaded chat model (phone too): `POST/GET /api/models/harness` (background job, polled every 3 s, one at a time; streamed engine call, tolerant of a context the engine was not loaded with, video-memory spill limit scaled to the card), dialog `ModelHarness.tsx` + `harness-view.ts`; `packages/core/src/harness-run.ts`; tests `harness-run.test.ts`, `harness-view.test.ts`, `model-harness.test.ts`; board ModelHarnessResult (model-task-picks.json, not rendered). ⬜ run it on the PC
  - ✅ (4.12) S: JSON suite grown to 20 checks and a WDDM spill check (`judgeSpill`, `SPILL_LIMIT_GB` 22.8, optional `readVramGb` sampled through the run, `spill` in the result): `packages/core/src/model-harness.ts`; tests in `model-harness.test.ts`
- ✅ Microsoft Copilot connection for businesses, with an option to use only Copilot (copilot.ts, docs/COPILOT.md); Copilot-only is Business mode (Settings › Business: `config.business.allowed` defaults to `["copilot"]`, every other model hidden and refused; `business.ts`, `BusinessSection.tsx`, locked by policy.json); ⬜ real-account test needs a licence
- 🔨 Models talking to each other: multilingual model plus strong code model as a team
  - ✅ (1.12) stage 1 debate / critic: planner -> worker -> critic with a token budget and at most 1-2 revisions, off by default, held-back answer, tool turns untouched: `packages/agent/src/debate.ts`, `config.debate`, `GET/PUT /api/chat/debate`, card `DebateCard.tsx` (Models → Chat); test `debate.test.ts`; board ModelTeamCheck
  - 🔨 (4.12) M: stage 2: `debateTurn` takes an `evidence` hook (quote check `quoteEvidence`, or a test/lint run output) that reaches the critic; `debate.model` "auto" = a LOADED local model of another family (`modelFamily`, `pickCriticModel`, `AutoModel.criticFor`), chosen in the Team check card ("Who checks the answer", phone too; board ModelTeamCheck updated): `packages/agent/src/debate.ts`, tests in `debate.test.ts`. ⬜ left: feed the evidence hook from the files the chat read / a test run; "auto" is not the default yet (needs a second loaded model)
  - ✅ (4.12) M code: `fanoutSynthesize` (planner -> 3-6 isolated workers -> synthesizer, 1-2 at once, `onHop` per hop, a failing worker loses only its hop): `packages/agent/src/fanout.ts`, test `fanout.test.ts`. ⬜ left: call it from the chat (a tool or a mode) and show the hops
  - ✅ (4.12) M code: typed contract `RoleReport` (`findings, fileRefs, confidence, openQuestions`), tolerant parser, path-safe refs, caps, JSON schema for llama.cpp: `packages/agent/src/role-report.ts`, test `role-report.test.ts`; used by fanout hops. ⬜ left: store the hops with the chat and show them
  - ⬜ S: per-chat switch for the team check (today it is one global setting); show "checked by a critic" under the answer
  - ✅ (4.12) S: already built: user agents as Markdown files with frontmatter (name, description, model or tier, tools, steps, background) in the project, managed in Settings > Helpers (`packages/core/src/agents.ts` `projectAgents`/`agentFileText`, `routes/helpers.ts`)
  - Left out on purpose (report): open-ended debate without tools, unscripted group chat, role backstories, full-history handoffs
- ✅ Claude uses KesherAI more and more itself; a KesherAI connector so Claude can send it commands (McpServerSection.tsx) (99a51d5)
- ✅ Long-term approvals in chats (for good or for a set time) in every flow, not only commands: the card's "For how long" picker (This time / this chat / 1 hour / 24 hours / until I revoke) works for every tool, scoped to a folder, site or app (`approval-grants.ts`, `GrantChoice.tsx`, used by ChatCards and ControlApproval; the 24-hour choice added 4.12, board approvals-cooldown title updated, not rendered)
- ✅ Gemini through the user's Google subscription, Telegram approvals, named agents, heartbeat routines (FUTURE_FEATURES)
- ✅ Translation model in the team, reply-language settings (FUTURE_FEATURES, chat at Claude/Gemini level)

## Backlog: Devices, hub and phone
- ✅ Backup update source without GitHub (updates from the user's own computers); keep GitHub too (in code: updates-peer.test.ts)
- ✅ The phone (remote and hub page) gets a one-time "The PC was updated to X" card with the notes of every version since it last saw one, and a line when the phone app itself is behind (UpdatedCard.tsx, updated-notes.ts, hub page pc-updated.ts; the hub card has no notes: its content policy blocks GitHub)
- 🔨 Phone app redesign in the same design line; phone health screen; settings button while connected — ✅ phone health screen (30.11): "The PC now" on top of PC Health (processor, cards with temps, memory, every drive, models loaded, running now, Free memory…; two tiles a row at 390 px, also over remote) and a PC Health card in the chat with a one-line glance (health-glance.ts, HealthGlance.tsx, PagePanel.tsx HealthChatCard, routes/health.ts runningNow; board pc-health-glance.json) missing: the phone app redesign; check the settings button while connected
- ✅ Phone approvals from the notification (2026-11-21): the hub's push shows the newest ask with two buttons — "▶ הפעל / לא עכשיו" for an Antigravity Run ask, "✓ אשר / דחה" for any other approval; a button sends the answer sealed from the phone to the PC (one answer, refused after expiry); a tap opens the ask's card. The PC seals the ask to the phone; the hub sees only the count. 👤 Roee: after the release, open the hub web app on the phone once (it loads the new service worker and the PCs' keys); notifications stay on, no re-subscribe. iPhone: no buttons, only the tap.
- 🔨 Notifications like any app, no ntfy and no cost, opening the right page (37a0a1b 6f91127 hub Web Push) missing: ntfy still used on the PC
- ✅ A computer about to sleep tells the others; faster device discovery with status (30.11): sleep → "Sleeping since 21:10 (said so)", shutdown/restart/sign-out/closing (Windows session-end too) → "Off since 21:10 (said so)" on the phone, the hub page and the other PCs; on resume it reports at once (a hub link that slept is reconnected now, HubClient.woke); Computers menu refreshes every 5 s while visible (device-status.ts, main.ts, routes/devices.ts, hub-client.ts, ComputersMenu.tsx; board computers.json)
- ✅ One Computers menu for the whole app (app menu and the top bar's computer panel, phone too): state, last seen, version, use for all chats, switch, disconnect (ComputersMenu.tsx, active-computer.ts)
- ✅ Pause running commands and tasks on restart, update or shutdown and resume where stopped, for all kinds (2e9a75f agents) (4c47834)
- ✅ Telegram bot with approval buttons (packages/core/src/telegram.ts)
- ✅ Remote desktop with a PIN, computer load view with Terminate, computer tabs (FUTURE_FEATURES)
- ✅ Fixed outside address by Cloudflare domain or Tailscale Funnel (FUTURE_FEATURES)

## Backlog: Editors and media
- ⬜ Picture editor to Photoshop and Affinity level: layers, masks, AI tools (research first) not built
  - ✅ (1.12) research sync: Gemini reports saved on the PC go to `docs/research/gemini/` by themselves (scrubbed, one batch per 30 min, nothing when nothing is new): `research-sync.ts`, wired in `inbox-runner.ts` (`syncGeminiReports`), test `research-sync.test.ts`.
  - ✅ (1.12) live adjustment layers (brightness, contrast, saturation, hue, B&W, sepia, invert, blur; levels in the engine, no panel yet): `adjust.js`, compose() in editor.js, saved in the project file, undo; test `image-adjust.test.ts`, board ImageAdjustmentLayer. Left from r-20261130-76: WebGL2 tile compositor + `.kesherimg`, curves/HSL, blend-mode set.
  - ✅ (1.12) step 2 of the plan: repaint a selection in 3 versions (task bar ×3, ‹ 1/3 › Keep / Again; `plugins/image-editor/ui/versions.js`, test `image-versions.test.ts`, board ImageVersions in editors.json). Layers, masks, selection, tap-to-select, remove background, expand were already built. Left: adjustment layers + WebGL2 compositor (r-20261130-76 tasks; its report file is missing, so skipped), Harmonize, Find distractions. The 3D, sound and video editors: no research file for the pro level, skipped.
- ⬜ 3D editor to Blender, Max and Maya level: all modifiers, rigging, animation (research first) not built
- ⬜ Sound editor with instruments, hum or whistle to instrument, mixing and effects at DAW level not built
- ⬜ Video editor to a pro level: keyframes, colour, titles, audio ducking not built
- ✅ Editors call each other ("Edit in…": texture to the picture editor, audio to the sound editor, picture to 3D when a tool exists) and offer to install a missing one, with a Return chip (apps/web/src/editor-handoff.ts, InstallWindow.tsx; board group "Editors")
- 🔨 Figma integration with careful security; share and collaborate like Figma (stages 2-3) (figma-umg.ts) missing: share and collaborate, stages 2-3
- ✅ Picture, video, sound and 3D editors opened from chat results as tabs, with Send to the chat (plugins/*-editor)
- ✅ Camera avatar page and lip-sync (apps/web/src/pages/AvatarCamera.tsx, packages/core/src/lipsync.ts)
- ✅ Asset bank of everything made, with Edit in... under each chat result (#/bank)

## Backlog: Study and personal tools
- ⬜ Study works fully on a phone alone and on weak laptops, including summaries and quizzes without a PC not built
- ✅ A "Student" option in the welcome and a complete package to send to a student (roles.ts Student; Settings → Study → "Send KesherAI to a student": student-pack.ts, StudentPackCard.tsx, board StudentPack)
- ✅ Lecture recording, also from the phone (apps/web/src/StudyRecorder.tsx), summaries, quizzes, mock exams
- ✅ Moodle, My week, slides, writing coach, sources, mind maps, oral exam practice (FUTURE_FEATURES)
- ⬜ Study: visuals and practical help per lesson (keep refining with a real student's feedback) not built
- ✅ Relationship analysis with imports and an analyst persona; WhatsApp and Instagram import (FUTURE_FEATURES)
- ✅ Films for you: Stremio, Letterboxd and MyAnimeList taste (#/stremio)
- 🔨 Persona from AskBrandon-style analysis kept as a reusable persona (persona-research.ts) missing: reusable AskBrandon-style persona
- ✅ AI-based PC Health, screen lens (Ctrl+Alt+L), personal knowledge tools (FUTURE_FEATURES)

## Backlog: Platform, security and tests
- ⬜ Publish @kesher/plugin-sdk to npm with a template repository (needs an npm account) waits on an npm account
- ✅ Plugin store with install from the app (plugin-store.ts, routes/plugins.ts, pages/PluginStore.tsx; phone requests, computer approves); plugin and fork docs (docs/PLUGINS.md, docs/FORKING.md)
- ⬜ Fully modular parts; no single provider needed; less dependence on Ollama and LM Studio over time not built
- ⬜ Automated test system per version: it works and has no security holes not built
- 🔨 Full security review and performance pass after every 5 builds (running rule) (460279e scan 168) missing: next scan after 5 builds (scans 169 79c3dbc, 170 b606675 and 171 done after 460279e; next scan after 5 more builds)
- ✅ Hardware limits in the UI: RAM and CPU caps, CPU temperature (gpu-guard.ts systemHold, GuardSection.tsx selects and the live temperature)
- 🔨 Reset to defaults and a reinstall option checked on every platform (ResetSection.tsx) missing: reinstall check on every platform
- ✅ Project index: faster search over assets, scripts and Blueprints for big projects (bcbe818 5c302ab e7c3278)
- ⬜ Browser extension in the Edge and Firefox stores, self-updating not built
- ⬜ Landing page roeetal.com/KesherAI in the app's design, with API docs under it not built
- ✅ Plugin dev mode, pnpm plugin:check, CONTRIBUTING walk-through (FUTURE_FEATURES)
- ✅ Project index: code_map, find_symbol, find_assets cached by file time (FUTURE_FEATURES)

## Backlog: Far future
- ⬜ Remote control of the computer with several monitors, as a plugin (like Google Remote Desktop) not built → moved up to 0b/0c (30.11)
- ⬜ Anyone can host their own hub from KesherAI's hub builder, after the builder exists not built
- ⬜ Live avatar instead of the camera in video calls, with a warning to the user not built
- ⬜ Approvals from a Wear OS watch not built → moved up to 0b/0c (30.11)
- ⬜ Paid models fully supported for other users (not needed for himself) not built

### Roee's answers for the night of 2026-11-20 (22:46)
- Downloads for browser/computer control (local vision model, Playwright browser etc.): allowed to drive E, no size limit, official sources only, through KesherAI; list them in the morning report.
- Night tests of browser control: only KesherAI's built-in browser on the PC, test sites, no sign-ins, no purchases or forms; never his Chrome.
- A decision that comes up at night: take the recommended option if it can be undone and mark it in the 10:00 report; anything that can't be undone waits for him.
- No design-doc publishes overnight; boards ready under tools/design/out/, one publish with him at 10:00.
- ⏳ Roee: extension 0.3.0 (Chrome control over the debugger, optional `debugger` permission) is built (295839f) but its store release is held: manifest stays 0.2.6 until he says yes, because pushing main uploads a changed version to the Chrome Web Store. To release: set apps/browser-extension/manifest.json to 0.3.0 and push.
- ⏳ Morning (PC link dropped ~01:30): install the newest release on the PC through the built-in browser; start the vision model downloads (Qwen3-VL 8B Q4_K_M + mmproj F16 from Qwen/Qwen3-VL-8B-Instruct-GGUF; UI-TARS-1.5-7B Q4_K_M + mmproj from Mungert/UI-TARS-1.5-7B-GGUF, names unconfirmed) to E: through KesherAI; real tests with Roee: computer control (Notepad), Unreal plugin 0.1.24 tools, vision benchmark.

## Cheap flat coding plans (Roee's 8 links, checked 2026-11-22)
Fits (flat, no per-use billing, drivable from KesherAI):
- ✕ T1 Jules: dropped — Jules is read-only and Google shuts it down on 2026-12-31 (seen 2026-11-22). Was: Jules as an executor: Google AI Pro (already paid) gives 100 Jules tasks/day, separate from Antigravity's weekly quota; works on the GitHub repo and returns a PR. Add `executor: jules` to the task inbox (code tasks → PR, which Claude approves in batches). Check the terms and API/CLI first.
- ✅ T2 (part) OpenCode Go chosen by Roee (2026-11-22, $10/month; the $5 first-month offer in older docs is not on the page): added as a provider preset (`opencode-go`, https://opencode.ai/zen/go/v1); self-work can run code tasks on its models. ✅ (2026-11-22) The task inbox's `opencode` executor: code tasks run by themselves in a self-work style code chat on OpenCode Go (S → small model, default glm-5.3-flash; M/L → strong model, default kimi-k3), on an `ocgo/*` branch, checked and pushed like Antigravity's, waiting for Claude's batch review. Gap filler: auto routing and the research loop give S/M code tasks to it while Antigravity is out (quota or cap); L/lead tasks stay. Daily cap (default 15), 429 → out until Retry-After or 5 h. Settings › Task inbox › OpenCode Go card; cards show "◈ OpenCode Go · model"; the hub Agents page and the phone notes show its runs. ⬜ left: check on the PC with the real key (429 text, Retry-After through the chat path); the hub Now strip has no OpenCode Go row yet; design-doc board for the card. Was: Flat-plan provider in Settings > Providers: Xiaomi MiMo Lite ($6, monthly credits, no 5-hour/weekly caps, works with OpenCode/Claude Code/Codex/Cline) or OpenCode Go ($10, Kimi/GLM/DeepSeek/Qwen with 5-hour/weekly caps) as the fallback coder when Antigravity is out. Needs Roee's decision before any purchase.
- ✅ T3 (S) GitHub Copilot Pro ($10) via Copilot CLI as an executor — only if T1/T2 fall short.
Not a fit (pay-per-use only): Runware, ElevenLabs API, Meta Muse Ember ($0.10/$0.50 per 1M), the dit.ai list (DeepInfra, Groq, Together, DeepSeek API). Cursor Plus is IDE-only; Zed Pro bills past its credits.

## Roee 24.11 evening
- ✅ (checked 26.11) Idle unload exists (20 min). No internal job loads the GPU model just for itself: the inbox helpers and the tool router use it only when already loaded (else a free cloud model), memory filing and the goal check use the chat's own model, the watchdog and quota tip already use the small CPU model. Moving more to the 2B CPU model would cost accuracy (Hebrew, JSON) for no VRAM gain — closed. Original item: Local model unloads itself after a short idle time; small internal requests go first to the small CPU model (the watchdog one: loads per request, unloads after 60 s; titles and short private summaries), longer non-private ones (digests, reports) to a free cloud provider, and the big GPU model loads only when quality needs it (Roee: "rather it isn't loaded if it doesn't have to be").
- ✅ Task inbox uses the free-cloud keys too (see below).
- ✅ Inbox commit: files outside the allowed paths that the agent made as scratch output (e.g. base-out.txt, test-out.txt with test logs) are dropped from the commit instead of blocking the whole run (25.11: s-20261122-01 lost its work this way; the leak guard rightly found personal paths in them).
- ✅ "Plan, then edit early" for self-work (29.11): a PLAN naming the files first (one nudge, kept in .kesher-self/plan.md), 12 reads/searches before the first edit (`selfWork.exploreSteps`), M/L or long board tasks skipped, the budget stop noted on the board with the last plan (packages/core/src/explore-budget.ts, self-work.ts, task-board.ts, task-board-tool.ts; AgentSession.setCallGate).
- ✅ GhostCLI relay (Roee 25.11, one-month trial): Connections preset (openai-compatible, ghostcli.cloud/v1), inbox sends medium/large tasks that pass safeForRelay (no high risk, no security paths or words, prompt scan clean) to its Opus/Sonnet first, outside OpenCode's daily cap; marked "may train" so the leak guard and warnings apply; setting "Heavy tasks to GhostCLI" in Settings › Task inbox.
- ⬜ After a month (≈25.12): compare GhostCLI's results in the usage log (done/partial/failed, time) against OpenCode Go and decide.
- ✅ GhostCLI trial report (data): every relay attempt is logged (done/partial/failed/rate-limited, minutes, model); `relay` in /api/task-inbox gives the totals and the last 20.
- ✅ GhostCLI trial report card in Settings › Task inbox and on the phone: `apps/web/src/settings/GhostCliTrialCard.tsx` (verdict, counts, "too many requests", checks, models, last 5 runs; hidden without data), helper + test `ghostcli-trial.ts` / `ghostcli-trial.test.ts`, board `GhostCliTrialCard` in `tools/design/scenarios/ghostcli-trial.json` (rendered, not published yet).
- ⬜ Parallel relay runs (2–3 at once) for the stress test, if Roee wants them.
- ✅ GhostCLI availability check (Roee 25.11: "check availability, and when they're available, load them up"): a small "reply with ok" every 15 minutes; tasks go to it only while the last one answered; when it answers again the queue starts at once; the phone is told when it starts or stops answering. A relay run that ends empty with no change moves on to the next model.
- ✅ Task inbox uses the free cloud helpers' keys (fc-zhipu / fc-openrouter / fc-cloudflare) for small tasks, with the same free-only rules — no second key in Connections.
- ⬜ Updates in parts (Roee 25.11): build, download and swap only the changed component (server bundle, web UI, shell, plugins, engines) instead of the full ~121 MB installer each release. Research first: r-20261125-03 (Gemini). Requirement (Roee): the app keeps working while a part updates — running chats, agents and downloads are not cut; only the swapped part restarts (start the new one, check it is healthy, then switch; fall back if it fails). The update drain then waits only for what uses that part.
- ✅ A failed task goes back to the queue by itself (at most 2 more tries; not after a safety stop) (Roee 25.11).
- 🔨 Task-inbox runs flood the chat list (Roee 25.11: "it works well in Claude"). ✅ Research r-20261125-04 (GhostCLI, 29.11,
  RESEARCH_LOG "Where agent task runs live"): like Claude Code's agent view / Codex's task list — runs live in their own
  Runs list, not in the chat list; a run opens in a side panel and can be promoted to a chat. Tasks:
  - ✅ t-runs-1/2 (29.11): runs stay conversations with a `run` mark {executor, model, taskId, status, branch, startedAt,
    endedAt} (packages/shared/src/runs.ts, store.ts; build-inbox.ts sets it, conversations.ts `setRun`); the chat list
    (GET /api/conversations, also the phone's) leaves them out; a one-time migration marks old "◈ "/"👻 GhostCLI · " run
    chats (packages/core/src/runs.ts, server.ts); GET /api/runs?status=&taskId=&limit=, /api/runs/:id, /:id/transcript,
    POST /:id/continue (routes/runs.ts). Tests: runs.test.ts (core, shared).
  - ✅ t-runs-3 (29.11): the Runs page #/runs (apps/web/src/pages/RunsPage.tsx, runs-page.css): grouped by state, transcript
    read-only beside the list / as its own page on the phone, "המשך כצ'אט / Continue as a chat"; in the chat (page-surface.ts,
    PagePanel.tsx, send-file.ts open_in_chat), side nav 🏃 (Sidebar.tsx, nav-icons.ts). Boards: tools/design/scenarios/runs.json
    (rendered, not published yet).
  - ✅ t-runs-4 (29.11): finished runs (done/failed) over 30 days get `archivedAt` (RunMark in shared/src/runs.ts) and leave
    GET /api/runs unless `?archived=1`; `archiveOldRuns` (packages/core/src/runs.ts) runs at start and every 24 h from
    server.ts, then the inbox's worktree sweep removes their clean, pushed worktrees (unpushed work stays). The chat is never deleted.
  - ✅ t-runs-5 (29.11): `notifications.runDone` (default off), `runFailed`, `runApproval` (default on) in config.ts; the
    inbox's end notes carry a kind (run-notify.ts, gated in server/build-inbox.ts); toggles in Settings › Notifications
    (apps/web/src/NotificationsSection.tsx, routes/notifications.ts), he/en. Test: run-notify.test.ts.
  - ✅ t-runs-6 (29.11): the task card and task page show `RunWidget` (status dot + "פתח ריצה / Open run"), TaskInboxPage.tsx.
    The hub shows no chat link for tasks, so nothing changed there.
- ✅ Research r-20261126-01 (Gemini, 26.11): a persistent Kaggle worker is against Kaggle's rules (server farming) per community reports — the exact AUP clause is still to be quoted; short scheduled batch jobs are fine. P100 retired 15.9.2026; T4x2 ~30 h/week; 12 h sessions; 20–60 min idle timeout; scheduled runs and `kaggle kernels push` exist.
- ⬜ Verify the exact Kaggle AUP clause on long-running/outbound workers before building anything (the report cites forum posts, not the AUP text).
- ⬜ If allowed: an ephemeral batch worker (small Go/Rust binary in a scheduled Kaggle notebook) that takes one batch of non-sensitive self-work tasks from the hub, runs llama.cpp CUDA, pushes branches, reports, and exits; measure model startup and tokens/s on one T4 first.
- ⬜ Batch jobs that fit Kaggle as is: LoRA fine-tune of a small coding model on KesherAI's own code; big model-test sweeps.

## Research results 26.11 (Gemini) → tasks
_4.12: 8 [S] items sent to the PC task inbox (opencode): r-20261204-45…52 (3090 preset, raw-log delete, phone pill, ready-to-show, Hebrew prompt set, router log, light-profile chat cap, Auto → gate role)._
- r-20261126-02 (Tauri / Rust engines): stay on Electron; llama.cpp stays the only engine; hot spots via napi-rs only if measured.
  - ✅ Baseline `pnpm bench:search` (scripts/bench-search.mjs; numbers kept in RESEARCH_LOG) and ✅ napi-rs log filter: not needed (searches ~30 ms, no stall over 60 ms).
  - ⬜ [S] r-20261126-02 / r-20261129-38 / r-20261130-01 (3090 speed, same task): a "RTX 3090" preset of llama.cpp arguments (`-fa on`, `kv` q8_0, `-b 2048 -ub 512`, threads = physical cores − 2) offered in the model's ⚙ settings, never forced: new `packages/shared/src/gpu-presets.ts` + test; wire the button in `apps/web/src/pages/Models.tsx`. (Args fields already exist in `model-args.ts`.)
  - ⬜ [S] Measure the preset on the PC with `llama-bench` (pp / tg for the 27B Q4_K_M, goal pp over 900 t/s) and write the numbers in RESEARCH_LOG (PC only, through KesherAI's task inbox).
- r-20261126-04 (updates in parts: signed core/ui bundles, ≈2–15 MB instead of 121 MB), split small, in this order:
  - 🔨 [M] (4.12: manifest builder `packages/core/src/parts-manifest.ts` + `scripts/parts-manifest.ts`, tests parts-manifest.test.ts; missing: the release.yml step that zips the two dist folders and calls the script) CI step in `.github/workflows/release.yml` zips `packages/core/dist` and `apps/web/dist` into `core-<ver>.zip` / `ui-<ver>.zip` and writes `manifest.json` (name, version, sha256, size, min shell version) next to the installer.
  - 🔨 [S] (4.12, parts-manifest.ts signManifest/verifyManifest, canonical JSON; missing: the public key in `apps/desktop/src/update-keys.ts` and the secret PARTS_SIGNING_KEY, 👤 key pair) Ed25519 signing of that manifest in CI (secret in GitHub, public key in `apps/desktop/src/update-keys.ts`) + a test that a changed byte fails verification.
  - ⬜ [L] The updater in `apps/desktop/src/` (new `parts-update.ts`, called from `main.ts` next to the 4-hour check): verify the manifest, download only changed parts, swap atomically, roll back if the new server fails to start; running chats and agents keep going. Native modules stay in the shell.
- r-20261126-03 (language per component): cut off → re-asked as r-20261126-07 (below). r-20261126-05 (runs vs chats): empty → re-asked as r-20261126-06 (below).

## All platforms, not only Roee's PC (Roee, 26.11 — not urgent)
KesherAI is for every user. Whatever is faster on another platform goes in, chosen per platform at run time.
- ✅ Engines per platform: llama.cpp CUDA (NVIDIA), Vulkan (AMD/Intel/any), Metal (Apple Silicon), CPU-only builds, Snapdragon; the fastest is picked from the detected hardware, with the Vulkan-loader hint on Linux (checked 4.12: `pickLlamaAssets`, `detectPlatform`, `vulkanInstallHint` in packages/core/src/llamacpp.ts; tests llamacpp.test.ts). ROCm and MLX are not offered by llama.cpp's release builds; Vulkan covers AMD.
- ⬜ Re-ask r-20261126-07 style shortlists per platform (macOS/Apple Silicon, Linux, AMD, CPU-only laptops), not only the 3090.
- ⬜ Updates in parts: bundles and the manifest for every platform's installer, not only Windows.
- ⬜ Native modules (napi-rs etc.) built for win/mac/linux × x64/arm64, with the TypeScript fallback kept.

## Research results 26.11 evening (Gemini) → tasks
- r-20261126-06 (runs vs chats): runs live inside the task, not in the chat list.
  - ✅ Runs stay out of the chat list; Runs page; "Open run" on the task card (c0676ff, 29.11). ✅ "Continue as a chat" (`routes/runs.ts` POST /api/runs/:id/continue, button in `apps/web/src/pages/RunsPage.tsx`). ✅ Retention: finished runs older than 30 days get `archivedAt` (`RUN_ARCHIVE_DAYS`, `packages/core/src/runs.ts`).
  - ⬜ [S] Raw run logs: delete the log of an archived run, keep the summary line (check `archiveOldRuns` in `packages/core/src/runs.ts`, then add the delete + a test in `runs.test.ts`).
  - ⬜ [M] Model attempts nested in one Run: the Runs list shows one row per task with its attempts inside (`packages/shared/src/runs.ts` group by task id from the `ocgo-<id>-<attempt>` name; `RunsPage.tsx` expand row).
  - ⬜ [S] Phone: one status pill per task, tap → the run view (`apps/web/src/pages/TaskInboxPage.tsx`, reuse `pill` classes; 390 px check).
- r-20261126-07 (what to make faster first):
  - ✅ 1 idle unload of the local model (20 min). ✅ 2 lazy-load heavy pages (−26% first bundle, 0.6.486). ✅ 3 napi-rs: not needed.
  - ⬜ [S] 4 Electron main window: `show: false` + `once("ready-to-show", show)` with a 3 s fallback timer (`apps/desktop/src/main.ts` near line 426, not yet done; only the overlay windows do it); then defer the background intervals (main.ts ~178, 320, 992) until after the first paint.
- r-20261126-08 (engine per platform): CUDA on NVIDIA, MLX on Apple Silicon (~20–30% faster than Metal), Vulkan on AMD/Intel, CPU otherwise.
  - ✅ Hardware detection picks the build: `pickLlamaAssets` (`packages/core/src/llamacpp.ts`): Windows CUDA / Vulkan / CPU (arm64 Snapdragon too), macOS, Linux Vulkan / CPU, with a hint when Vulkan is missing; tests `llamacpp.test.ts`.
  - ⬜ [M] MLX as an optional engine on Apple Silicon (new `packages/core/src/mlx.ts` behind the same engine interface; macOS only; needs a Mac to test, so later).
  - ⬜ [S] Ship the CPU build inside the installer and fetch the GPU build on first run: add the CPU zip to `electron-builder` extraResources (apps/desktop package config) and make `llamacpp.ts` use it before the download finishes.
- r-20261126-09 (Antigravity quota): ✅ read locally every 5 minutes, shown on the tasks page and the hub chip, lifts the stop on renewal (0.6.485).
  - ⬜ [S] On the PC with Antigravity open: confirm the reading works (Roee's PC, through KesherAI) and add the design-doc board for the quota line (per-model fraction + reset time).

## Where it stopped (26.11 19:51 — power cut at Roee's, PC offline)
- 0.6.487/0.6.488 built; 0.6.489 (model chip picker on Antigravity rows; "ended at once" only ≤3 steps and no quota left) building. Not yet checked on the PC.
- Antigravity line set to Claude: r-20261123-09, -08 Opus 4.6; -11, r-20261122-40 Sonnet 4.6; -12 Sonnet (may not have saved). Antigravity quota at 19:12: Gemini 99%/100%, Claude+GPT 70% (5h) / 44% (weekly).
- ⬜ When the PC is back: version, the model button, the line runs on Claude, agQuota or agQuotaWhy shown.
- ⬜ GPT-OSS 120B refused by setModel ("Antigravity does not offer that model") although listed: check pickableModels / saved.models.

## Travel assistant — Roee's spec (28.11 11:53)
Three SEPARATE systems in the chat, each shown on its own unless the user asks for them together, each with advanced
filters and deep understanding of context (it works out from the conversation what to search):
1. **Flights** — a Skyscanner-like price calendar right in the chat: dates with prices, in USD plus an optional second
   currency beside it (user picks, e.g. ₪). Options: direct; round trip; one-way out + one-way back booked separately;
   connections; and self-made connections split by a few days (separate tickets) to find the cheapest. Runs as
   requests ("where is it cheapest in March?" → shows the cheapest dates/places).
2. **Stays** — hotels, hostels, apartments: finds the options and asks what the user wants to do there (near X or Y,
   price), then gives near / far / mid options by price and needs; shows the real pages (Booking, Hostelworld, …).
3. **Tours and places** — organized tours (GetYourGuide-style) and places worth being in the area; a separate request
   from flights unless asked together.
Goal: the best for the request — usually the cheapest per category.
- Links the user sends (YouTube videos, articles, posts): pull the facts (places, prices, tips; YouTube transcript) and
  use them in the search.
- Everything opens INCOGNITO (no cookies/history, so prices don't climb); the user sees and books through KesherAI's own
  browser. KesherAI never books, pays or types card details (existing rule).
- Every system is a chat surface (card → panel → full screen; phone: view, filter, open the page) per the 28.11 rule.
- Before building: research how Skyscanner (calendar, "everywhere"), Google Flights (date grid, price graph), Kiwi
  (virtual interlining / self-transfer), Hopper, Booking, Hostelworld, GetYourGuide do it end to end, which data
  sources are free or keyed, and the private-browsing approach. NOTE (checked 28.11): Amadeus Self-Service closed on
  17.07.2026 (no Amadeus key to get) and Kiwi Tequila is partners-only since 2024 — candidates: Travelpayouts (cached
  price calendar), self-serve fare APIs (e.g. Ignav), and reading the real sites in KesherAI's browser. Builds on the
  27.11 research below (r-20261127-08 / -10).

## Idea: travel skill — flights and stays, local and private (Roee, 27.11)
Like Skyscanner, but on the PC and private ("like incognito"): the sites should not learn who searches, so prices do not climb.
- ✅ Research (r-20261129-02, GhostCLI, docs/research/r-20261129-02.md): Amadeus closed, Kiwi Tequila partners-only →
  flights through Travelpayouts/Aviasales (month prices for the calendar), Duffel needs a commercial agreement; stays/tours
  through affiliate APIs (Booking, GetYourGuide/Viator) and the user's own browser; Skyscanner month heat map + Google
  Flights price history are the UI models; self-transfer needs clear missed-connection / visa / bag warnings (we don't book,
  so no guarantee). Feasibility: stays/tours high, flights possible but the hardest. Its Python/Tauri advice does not fit:
  stay TypeScript in core + chat surfaces. Tasks (each starts with design boards):
  - ✅ boards (travel.json, not published yet) T1: flight price calendar surface (TravelFlightsCalendar + Phone; month heat map, USD + second currency, direct/round/one-ways/connections/split filters) and the self-transfer warning sheet (TravelSelfTransferWarningPhone).
  - ✅ boards (travel.json, not published yet) T2: stay cards (TravelStays + Phone); T3: tours and places from a link (TravelTours + Phone).
  - ✅ T2 (backend + surface, 29.11) stays, a system of its own: chat tool `stay_search` (`packages/core/src/travel/stays.ts`, shared parsers in `site-read.ts`; tests `stays-tours.test.ts`): Booking.com and Hostelworld public search links with every parameter (dates, guests, type, max price, order by price or by distance from `near`), then, when the private browser is there, ONE results page per site read in a fresh private tab (`private-read` in `apps/desktop/src/browser-pane.ts`: opens, waits, reads, closes and clears; no login, no clicks, same address not again for 10 min) and extracted to cards (name, kind, dorm/private, price per night + total, rating, reviews, distance, free cancellation, link without tracking); amounts in another currency converted with the ECB rate; ranking by price or distance with nearest / balanced / cheapest picks; links only when there is no reader. Surface: `apps/web/src/stays-surface.ts` (pure, tests `travel-sites-surface.test.ts`), `StaysSurface.tsx`, `travel-ui.tsx`, `travel-sites.css` (filters price / rating 8+ / private / dorm / free cancellation / near; "פתח בדפדפן של קשר (פרטי)" on the computer, "פתח באתר" on the phone and in remote), budget 8 KB. ⬜ left: a real check on the PC (the first page of each site really reads; the extractor was written against synthetic fixtures, so tune it on the real pages), Settings: no key needed.
  - ✅ T3 (29.11) tours and places, a system of its own: chat tool `tour_search` (`tours.ts`): GetYourGuide and Viator search links (interests in the text, date) and the same one-page private read; cards with price per person, stars, duration, meeting point, cancellation; `places` (the places the model lists for "places to be" or from a link; free ones marked) with a map link each. Surface `tours-surface.ts`, `ToursSurface.tsx` (filters price / free cancellation / up to 3 h), budget 7 KB. Both tools are in the travel group (words for stays, hostels, tours added). ✅ T8 done.
  - ✅ T4 (backend, 29.11) Travelpayouts month prices: `packages/core/src/travel/flights.ts` (`FlightPrices` source + `travelpayouts()` on `prices_for_dates`, token in a header; `FlightPriceStore` 1 h disk cache per route/month/currency in `travel-flight-prices.json`, capped at 100 months, 429 → `Retry-After` cooldown serving stale data; 10 s timeout; `EcbRates` second currency from the ECB daily XML, 24 h cache, USD only when unreachable). Chat tool `flight_prices` in the travel group (tools.ts) returns the calendar + ranked options as `surface: {kind: "flight-prices"}` data and a short summary; no key → he/en "add it in Settings › Travel". Token: `travel.travelpayoutsToken` (sealed), set by `PUT /api/travel/key` (this computer only, never echoed); GET /api/travel says only whether it is set. ✅ the Settings › Travel field exists (apps/web/src/settings/TravelSection.tsx, checked 29.11); ⬜ left: a real-key check on the PC (Roee enters the key). Next: surface T1.
  - ✅ T1 (surface, 29.11) flights chat surface: `apps/web/src/flights-surface.ts` (pure: data check, heat-map steps, USD + second currency per locale, filters, month grid, Aviasales-only links; tests `flights-surface.test.ts`), `FlightsSurface.tsx` + `flights.css` (card: route, month, cheapest day; panel: 7-column heat-map calendar, currency toggle, direct / round trip / one-ways / connection / split chips, ranked options, tap a day for its options; self-transfer warning as a dialog, bottom sheet at 390 px, with "I read" before the open buttons; ‹ › ask the chat for the next month), registered in `surfaces.ts` (tool results' `surface` data now reach `fromResult`), budget 10 KB in `surfaces-budget.test.ts`. Settings › Travel: Travelpayouts token field (`PUT /api/travel/key`, set / not set only; phone: "set it on the PC").
  - ✅ Trips assistant step 1 (tasks r-20261204-41/-43, 5.12): the flight price board in the chat was already built (T1/T4/T5 above, grid with direct month navigation, no model turn); added what was missing: shekels are the default (`flight_prices` asks for ILS unless another currency or USD alone is asked; the card and panel start on ₪ via `defaultCurrencyMode`), tests in `travel/flights.test.ts` and `flights-surface.test.ts`, board `tools/design/scenarios/travel-shekel-first.json` (not rendered, not published). ⬜ left: a real-key check on the PC and in remote.
  - ✅ T5 (backend, 29.11) split search: `packages/core/src/travel/split-search.ts` (pure): direct / connection / round-trip / two one-ways / self-transfer via given hubs split by 0-3 days (≥ 3 h connection), ranked by total, the cheapest of each kind always kept; every self-transfer carries `warnings: ["self-transfer", "check-visa", "recheck-bags", "min-connection"]` and `gapHours`/`gapDays`. Tests: `travel/flights.test.ts`. The warning card itself is part of surface T1.
  - ✅ T6 (part, 29.11) the free part: stays and tours read the first results page in a private browser session (`private-read`, see T2/T3), links only without the desktop browser. ⬜ left: affiliate APIs (Booking / GetYourGuide / Viator partner keys) as an optional keyed source: none is free without a partner approval, so not built.
  - ✅ T7 (29.11) private browser session per fare: `apps/desktop/src/private-session.ts` (pure: `kesher-private-<random>` in-memory partitions, http(s)-only guard, third-party check, per-partition tab count; tests `private-session.test.ts`, now in `pnpm test`), `browser-pane.ts` `openPrivate` (fresh partition per open, links stay in it, third-party cookies stripped via webRequest, no permissions/downloads as before, `clearStorageData` + cache when its last tab closes; sign-in helpers never use private tabs), IPC `kesher:browser` "private" (main.ts), preload `browser.privateTabs`. Web: `apps/web/src/open-in-browser.ts` (`openInBrowser(url, {private})`, `browserChoice`; tests `open-in-browser.test.ts`): desktop → private tab + the Browser pane opens beside the chat; phone/remote/plain browser → `noopener,noreferrer` new tab, button says "Open on the site". FlightsSurface uses it ("Open incognito" only where it is real); BrowserPanel shows a "פרטי / Private" badge on the tab and in the address bar. Board BrowserPrivateBadge (browser.json, desktop). ⬜ left: a real check on the PC (Aviasales loads, cookies gone after close).
  - ✅ T8 (29.11) links from YouTube (public transcript) and articles → places, dates and prices with the local model (constrained JSON, `trip-from-link.ts`, chat tool `trip_from_link`); no model: the text excerpt only, nothing guessed; private-network links refused. First draft by GhostCLI.
  - ✅ T9 (29.11, Roee 19:50 "do we have the travel tool?") the Travel tool page without a chat: Tools tile ✈ + `#/travel` (`apps/web/src/pages/TravelPage.tsx`, pure forms in `travel-page.ts`, tests `travel-page.test.ts`), also in the chat (`page-surface.ts`) and on the phone; four tabs (flights with a flexible month + calendar + price watch, stays, tours, from a link) and the watches list; one thin route `POST /api/travel/search/:tab` (`routes/travel-page.ts`, tests beside it) that runs the chat's own travel tools, so nothing is duplicated; the results are the chat's own panels; a missing key shows a line with a link to Settings › Travel; "send to a chat" opens a chat with the result. Boards: `tools/design/scenarios/travel-page.json` (TravelPage*, ToolsTravelTile). Also fixed the month calendar's empty first cell (the global `.empty` 15vh margin). 
  - ✅ T9b (29.11) flights without a key and a date grid: `travel_search_flights` works with any source (Travelpayouts, Google Flights, Skyscanner, Kayak read one page each in the private tab, cached, no login; `sources` field), merged and ranked, each row marked with its source, "needs a key" only when nothing works (Travelpayouts named first); depart x return grid (`flight-grid.ts`, `FlightGridView.tsx`, phone: scroll with sticky headers) whose month, trip length and passengers go straight to `GET /api/travel/flights/grid` (cache + loading state, never a chat turn); filters (direct, up to N stops, max hours, day parts, airlines in/out, source) and option cards with a details sheet (`flight-filters.ts`, `FlightOffers.tsx`). Boards TravelFlightsGrid / TravelFlightsFilters / TravelFlightCardDetails.
  - ✅ T9c (29.11) advanced filters, best option with weather, split tickets. Rows now carry `bags` and per-leg `layovers` (airport + wait) from Amadeus/Duffel segments (the sites' pages do not give them yet: unknown rows are kept, marked "check on the site"). Filters (`flight-filters.ts`, `FlightOffers.tsx`): checked bag, layover min/max hours, layover city only-via/never-via chips, 🏙 "Adventurer" (only 12-72 h stopovers, the card shows "Bonus: N h in IST"). ±N days: form select → `spread_days` on `travel_search_flights` → the date grid's spread; the grid shows "Cheaper nearby" chips (`cheaperNearby`, also in the chat surface). Best option: `POST /api/travel/best` (`routes/travel-page.ts`, ranking `travel/best-option.ts`: price 50 %, time 20 %, stops 10 %, weather 20 %, reasons per option) with Open-Meteo (`travel/weather.ts`: forecast within 16 days, else the last 3 years' same days from the archive; built-in coordinates for common destinations, geocoding fallback; credited); page part `TravelBest.tsx` / `travel-best.ts` (destinations × date pairs, 2-6). Split tickets: "also look for split tickets" adds hubs (default ATH, LCA, IST) to the page's own month search and `splitDeals` keeps the self-transfers on the chosen days cheaper than the normal ticket, with the saving, a ⚠ risk label and the warning sheet before opening. Boards TravelFlightsAdvanced / TravelSplitTickets / TravelBestOption (not rendered). ⬜ left: a real check on the PC (Open-Meteo reachable, Amadeus layover/bag fields on real offers), a chat tool for "best option" if wanted.
  - ✅ T9e (Roee 29.11 21:43) saved options, compare and scheduled price tracking. "☆ Save" on every flight card/sheet (FlightOffers) and stay card (StaysPanel, also in the chat) → `POST /api/travel/saved` (`travel/saved.ts`, `travel-saved.json` on the PC, max 50, checked again on the server). New Travel tab "☆ שמורים / Saved" (`TravelSaved.tsx`): tick 2-4 → side-by-side table (`TravelCompare.tsx`, `compareSaved` in `travel-saved.ts`: total and per-person price, out/back times, total travel time, connections, wait per connection and the longest, bags, airline, source, weather, rating; best per row ★); the same table is the chat surface `travel-compare` (chat tool `travel_compare`, card + panel, budget 10 KB). "עקוב אחרי ירידת מחיר" on a saved card: every N hours or daily at a time, until a date, target ₪ and/or drop %, reusing the price watches (`watches.ts` `track`/`reschedule`/`runNow`, per-watch schedule in the chat-schedule grammar, up to 24 looks a day, stops after its last day, alerts at target on the first look and on its own drop share through the existing phone notification, now opening #/travel); price history sparkline on the card; flights without an airline key are priced from Travelpayouts. The trackings are `watch` rows of the unified Scheduled list (`/api/travel/scheduled`: change time, pause, run now, cancel). Boards TravelSaved / TravelSavedCompare / TravelSavedTrack / ScheduledTravelWatch (not rendered; an in-chat compare board is still to add). ⬜ left: a real check on the PC (a tracking fires and notifies the phone).
  - ✅ T9f (Roee 29.11 "save trip cards, compare, track price drops"; 30.11) the gaps of T9e: ✎ your own name for a saved trip (`PATCH /api/travel/saved/:id`, also in the compare table, the chat card and the tracking's phone alert); ☆ Save on tours too (kind `tour`: city + day, hours, stars ×2 to /10; compared, not price-tracked); cards saved in another currency get ₪ (ECB) so totals compare in ₪; compare rows "dates" and "tour length"; every look of a tracking is logged (`watches.ts` `checks`, last 10: price or error, 🔔 when it alerted) and shown as a folded "Last checks" list with the change, plus "↻ Check now". Boards TravelSavedChecks (new), ChatTravelCompare (new, the in-chat compare), TravelSavedTrack fixed (its click selector joined two `>>` chains with a comma, so it timed out) — all render. ⬜ left: the real check on the PC (as T9e).
  - ✅ (1.12) Travel searches over MCP: `packages/core/src/mcp-travel-tools.ts` (+ test) offers `flight_prices`, `travel_search_flights`, `travel_search_stays`, `stay_search`, `tour_search` on KesherAI's `/mcp` server (read-only; same keys, private browser, cache and budget as the chat; no booking, saving or watches), so Claude, Gemini and other MCP clients can search flights through it. ⬜ left of that idea: the shared cloud service with Roee's Travelpayouts token (needs the terms research).
  - ⬜ T9d tune the browser flight extractors (`flight-sites.ts`, written against sample text) on the real Google Flights / Skyscanner / Kayak pages on the PC; the Google date-grid page is not parsed yet (browser-only grid fills just the asked pair); real check of the Travel page on the PC.
- ⬜ Flights search with all of Skyscanner's parameters: from/to (incl. "anywhere", nearby airports), dates or flexible (whole month, cheapest day calendar), one way / return / multi-city, passengers and ages, cabin, stops, times, duration, airlines/alliances, bags, price; sort by price/time/best.
- ⬜ Stays: Booking, Hostelworld (and Airbnb, Agoda, Hotels.com if possible): dates, guests, area on a map, price, rating, dorm/private, cancellation.
- ⬜ A full view to compare and book: results list + price calendar + map + filters + search tools; booking happens on the site itself (KesherAI never pays or types card details).
- Sources (Roee 27.11): official/free APIs, the sites read as a guest in a fresh cookie-free browser, and services with a free tier; anything paid only as an optional key he enters.
- ⬜ Private by design: runs locally on the PC, a fresh isolated browser profile per search, no cookies kept, no account, nothing sent to KesherAI's cloud.
- ⬜ Automation: a watch that searches every X time (route, dates, max price) and notifies when a cheaper option appears (price history per watch).
- ⬜ In chat: takes context from the conversation ("a week in Rome in March, under 300€") and shows the whole view inside the chat itself (cards, calendar, map), plus "open in the travel page".
- ⬜ Design-doc boards first (desktop + phone), then build.

## Hub task chat on a small CPU model (Roee, 27.11 13:15)
A chat in the Kesher Cloud hub (also in the phone app) that talks to a small model on the PC, CPU only (`-ngl 0`, the
watchdog/router model's way: loaded on demand, unloaded after idle). Its only job: organize the task list — add tasks,
split them into steps, reorder, set priority, assign an executor. No code, no shell; deletes ask first.
- ⬜ Research to Gemini: r-20261127-01 (competitors' AI task chats, small CPU models with Hebrew + tool calls, GBNF/JSON-schema reliability, latency, safety, Language and weight) — queued in kesher-inbox 27.11.
- ⬜ Gap list against the code (Claude): reuse watchdog-model.ts (CPU loan of the router GGUF), task-inbox actions (assign/queue/model/priority), hub-protocol (a new relay message pair: hub chat → PC → answer + proposed changes).
- ⬜ Design boards (cloud doc 1MJnsdiaPC1WWwNt75DS1G): the hub chat (phone 390 + desktop), proposed-changes card with Apply / Undo, "thinking on the CPU" line, model not on this PC → one-tap download ask.
- ✅ Build (27.11, no release yet): sealed kinds `taskchat` / `taskchat_answer` (packages/shared/src/hub-task-chat.ts, PC desk packages/core/src/hub-task-chat.ts on the CPU pool's chat role, panel apps/hub/page/task-chat.ts on the Tasks page); proposals only, Apply / Cancel, board HubTaskChat. Still open: a chat GGUF for the pool's chat slot, a check on the real PC, a Hebrew quality check.
- ✅ Build (30.11): fixed action list now add/split/assign/queue/unqueue/skip/run/stop, held by a JSON schema (`TASK_CHAT_SCHEMA` → llama.cpp grammar via the pool's `schema`), tasks named in the message first in the prompt (`boardContext(tasks, query)`), every change (deletes, run, stop) only after Apply; status questions: the model answers from the board, and a "What runs now?" chip (op `status`, `boardStatus`) answers on the PC without the model, on the hub/phone panel and the desktop dispatcher chat (packages/shared/src/hub-task-chat.ts, packages/core/src/hub-task-chat.ts, apps/hub/page/task-chat.ts, apps/web/src/pages/Dispatcher.tsx; board DispatcherChatActions in tools/design/scenarios/dispatcher-chat-actions.json, not rendered). ⬜ streaming through the relay; ⬜ Hebrew quality check on the PC.

## Travel skill (Roee 27.11: ₪ + phone alerts, search on the PC) — research r-20261127-08 and -10 (Gemini, 28.11 night)

Reports are on the PC (task inbox › r-20261127-08 / -10); generic but complete. Rules: no booking or payment by the app;
official APIs with the user's own free key first (Amadeus Self-Service, Duffel search, Kiwi Tequila); pages read only
in a fresh guest profile of KesherAI's browser, never the user's Chrome, never more often than the polling budget.
- ✅ T1 (M, Amadeus + Duffel done, Kiwi not; Roee needs a free Amadeus Self-Service key+secret from developers.amadeus.com, or a Duffel token; Boards ChatTravelResults/SettingsTravel in chat-travel.json, PNGs not rendered yet; BoI endpoint unverified from the sandbox; stays only via Amadeus; chat tools + Settings › Travel done, T6-T8 not) Providers: Amadeus / Duffel / Kiwi adapters behind one `searchFlights` / `searchStays` shape; keys in Settings › Travel
- ✅ T2 (S) Prices in ₪: Bank of Israel daily rates (official, free) with a 24 h cache; show the source currency too
- ✅ T3 (S) Israel first (checked 4.12, already in the code): TLV is the default origin (`travel.origin` in config.ts, the Travel page placeholder, chat tool defaults); El Al / Israir / Arkia flagged ★ in results (`travel/carriers.ts` `isIsraeli`, Amadeus + Duffel rows, chat table, FlightOffers card); tests `travel.test.ts`
- ✅ T4 (M) Price watch: saved routes/dates, polling budget (default every 6 h, max 4 watches per provider per day), price history
- ✅ T5 (S) Alerts: phone notification on a drop ≥ threshold (default 8% or ₪150), de-duplicated per watch per day
- ⬜ T6 (L) Browser-assisted fallback: read a results page the user opened (or a fresh guest profile), no cookies, no logins
- ⬜ T7 (M) Chat skill + Travel page (desktop + phone): "flights to Rome in March under ₪1500" → table + watch button
- ⬜ T8 (L) Real-world test with Roee's next trip

## 27.11 (chat 4)

- ✅ Windows: Next-in-line ask (28.11 night) — the test "inbox queue: even with the ask setting off, Antigravity's next queued task never starts without a Start answer" gets no ask on the Windows CI runner since 0.6.506 (passes on Linux; skipped on win32 for now). Suspects: 05d4ede (light profile GPU reader, runningPrograms pid), 10ba9b8 (claude-status fetch in doSync), fb70567 (background commands). Find the cause, fix, un-skip. DONE: cause was the test, not the product: its ask lived 300 ms (approvalMs) and openAsks() drops expired asks; Windows CI spawns git slowly and synchronously (plus the extra claude-status fetch per sync), so the ask expired before the poll. Test now uses 4 s; a Linux test simulates the slow clock (0 asks at 300 ms, 1 at 4 s). Skip removed.
- ✅ The shape of a chat turn, like Claude's, also for weaker local models (Roee's "usability just like Claude"): packages/agent/src/turn-shape.ts: a 7-line "How to shape a turn" block in the system prompt on turns with work tools (one sentence before the first tool, start at once, one ask_user only for an ambiguous AND costly request, little between tools, final = outcome + file + one next step, user's language); cheap post-checks with no model call: a first output that starts a tool with no sentence is only counted (`silentStarts`), a final answer over 25 lines that recaps its steps ("first I… then I…", numbered actions, "שלב 1", code blocks ignored) or a Latin-letter answer to a Hebrew user gets ONE automatic "shorten to the outcome, file and next step" / "rewrite in Hebrew" follow-up per message, local models only. Settings › Chats › "Keep answers short like Claude" (default on; `shortAnswers`, `shortAnswerLines` 25 in config, PUT /api/model-team). Tests: turn-shape.test.ts, session.test.ts (once-only, off, Hebrew).
- ✅ Chat checks (Roee's "usability just like Claude"): 15 scenarios run on the PC through KesherAI itself with the selected chat model (packages/core/src/chat-checks/: checks.ts pure evaluators over a turn's events, scenarios.ts, fixtures.ts a 127.0.0.1 fake-page server + folder files + the approval auto-answer that allows only the fixture origin, the chat's folder and each scenario's listed commands, never "Always"; runner.ts one run at a time, temporary incognito chats deleted after (past-chat search runs in a normal chat with a seeded chat, both deleted; scheduled tasks forgotten), time cap per scenario, last 10 runs in chat-checks.json). API: `POST /api/chat-checks/run {ids?, model?}` → {job} (computer only), `GET /api/chat-checks/:job`, `GET /api/chat-checks`, `POST /api/chat-checks/stop`. UI Settings › For developers › Chat checks (score, ✅/❌ + reason; phone view-only); board SettingsChatChecks. background-build skips until run_command has `background`.
- ✅ Light profile's graphics rule is fed (VRAM > 500 MB and 3D > 30 %): packages/core/src/gpu-watch.ts `GpuReader` asks `nvidia-smi pmon -c 1 -s um` (graphics and compute rows), falls back to the compute-apps list plus the card's total use; at most one look per 10 s, only while the light profile is on, async spawn with a 2 s limit, a machine without nvidia-smi is detected once; pids are named from the game watch's process list (now with pids on Windows), KesherAI's own engines skipped; wired in start-engines.ts; tests gpu-watch.test.ts. To measure on the PC: pmon's output on the RTX 3090 through KesherAI.
- ✅ Background commands in the chat like Claude Code's run_in_background (Roee 27.11 top priority "usability just like Claude"): `run_command` with `background:true` (same approvals and guard) starts the process and returns at once with an id and the output file (ring, last ~5 MB); tools `command_output` {id, tail_lines<=200, grep}, `command_stop`, `commands`; when one ends the chat gets "[KesherAI] Background command finished: <cmd> (exit N, 2m 14s)" with the last 30 lines through the check-back wake path (queued while the chat answers, phone told when the turn ends); 4 running per chat, 12 in all; killed with their children (taskkill /T) when the chat is deleted or KesherAI closes, and marked "ended with KesherAI" on restart; a chip row at the top of the chat (desktop and phone) "⏳ npm run build · 1:12 · Stop" and a finished chip with the exit code and "Show output". Design board ChatBackgroundCommands (tools/design/scenarios/chat-background-commands.json). Code: packages/core/src/background-commands.ts (+ routes/background.ts), spawnShell/killTree in packages/agent/src/shell.ts, BackgroundCommandsRow in apps/web/src/chat/ChatHeaderTools.tsx.
- ✅ Inbox path check against main's moved ref (o-20261127-18): a run that continued from a partial branch diffed against the freshly fetched origin/main, so main's own release bump and new files counted as the run's. Now the base is the merge-base of the start and the base ref (`runBaseCommit`), recorded on the run as `baseSha`.
- ✅ Past chats like Claude's conversation_search / recent_chats / read_conversation (Roee 27.11 "chats that work just like Claude"): tools `search_chats` {query, max 1-10} (chat id, title, when, ±300-char snippet labelled user/assistant, page token), `recent_chats` {n ≤ 20, before?, after?}, `read_chat` {id, page_token?, pages 1-2} (6 turns a page); scope = the current project's chats, else the non-project ones; never incognito or guest chats, never the current chat (read_chat refuses ids outside the scope); BM25 keyword ranking (Hebrew prefixes), re-ranked by meaning when the embeddings model is set (falls back to keywords on failure; no chat vector index yet, candidates are embedded on the fly); prompt line only when offered; tool cards "Searched past chats: 'X' · 3 results" with a link per chat (desktop + phone); board ChatPastSearch in chat-past-search.json (packages/core/src/past-chat-tools.ts, apps/web ChatCards.tsx + chat/tool-cards.ts). Later: a persistent embeddings index of chats.
- ✅ Recurring scheduled tasks from a chat like Claude (Roee 27.11 "chats that work just like Claude"): tools `schedule_task` {name, prompt, when: "daily HH:MM" / "weekdays HH:MM" / "weekly mon HH:MM" / "every N hours" (N≥1) / one ISO time, local time, DST-safe; new_chat}, `list_scheduled`, `cancel_scheduled` reuse ChatTimers (timers.json, packages/core/src/chat-schedule.ts); each firing is "[KesherAI] Scheduled: <name>" in the chat (or a fresh one), follows the chat's mode, missed runs fire once marked late (never a burst), limits 10/chat, 30 total, phone notified at turn end; UI: ChatHeader "Scheduled" list + Settings › Scheduled (Pause/Resume/Run now/Delete, also on the phone) via /api/scheduled; boards ChatScheduled and SettingsScheduled in tools/design/scenarios/chat-scheduled.json; tests chat-schedule.test.ts.
- ✅ Site permissions you can see and manage, like Claude's (Roee 27.11 "chats that work just like Claude"): Settings › For developers › "Sites (standing permissions)" lists every "Always on this site" (and "Until I revoke" site rule) with what it allows (open and read only / open, click and type), since when, and Remove (the next call there asks again); add by hand with a validated host (no address, path or port; a leading "*." covers subdomains; banks, mail, payments, government and blocked sites refused), on the computer only; the sites that always ask (built-in kinds, yours, blocked) are shown read-only; the phone views and removes (packages/core/src/site-permissions.ts, routes/browser.ts `/api/browser/sites`, config `browserSiteInfo`, BrowserSection.tsx; board SettingsSites). Also: the approval card now names the browser that will really be used (the choice is resolved before the card's preview, site and picture, browser-bridge.ts `withBrowser`).
- ✅ Files into the chat (Roee 27.11, like SendUserFile): agent tool `send_file` {path, caption?, display render|attach} (same path guard as the file tools; a file of a granted folder is copied to `sent/`; max 20 per turn) posts a card (type icon, name, size, caption; preview: picture, PDF first page text, Markdown rendered, HTML sandboxed, first 40 lines of text/code, table, player; over 200 MB no preview) with Open / Show in folder (PC) / Download; the phone streams through the existing token-checked `files/download` route. Card model in packages/shared/src/file-card.ts, card in apps/web/src/chat/SentFileCard.tsx. Board ChatFileCards (chat-file-cards.json). Left: syntax colors (no highlighter in the chat yet), true PDF page image.
- ✅ Free-Gemini research reports no longer stop mid-sentence or lack "## Tasks" (r-20261127-06/-07): the writer got no output limit and its `truncated` flag was ignored, and its prompt never asked for the length or the Tasks section. Now it is asked for a budget that fits the requested words (+ thinking room), a cut (MAX_TOKENS, last line mid-sentence), missing Tasks or empty sections get up to 2 more passes (continue from where it stopped / only the Tasks), and a report still incomplete ends "done" with the note "Done with a warning: report incomplete". Tests in deep-research.test.ts.
- ✅ Sign-in hand-off in the chat's browser work (like Claude): login / 2FA code / CAPTCHA pages are detected, the model never types there (browser_type refuses password and code fields), and a "Sign in needed" card (PC + phone) waits for Continue / Cancel, or continues by itself when the page moves on (max 10 min). Board: ChatSignInCard.
- ✅ Live task list in the chat (Roee 27.11 "chats that work just like Claude"): the agent's `todo` tool (items {id, title, state, activeForm}, `set` by id; offered only in turns with tools that do work) replaces set_steps; a ✅/🔄/⬜ card above the status line that folds to "5/5 steps done", "2/5 tasks" in the status line, the Steps pane reads it too. Boards ChatTodoLive/ChatTodoDone (tools/design/scenarios/chat-todo.json).
- ✅ Chats check back like Claude's send_later (Roee 27.11 "chats that work just like Claude"): tool `check_back_later` {minutes 1..720, note} reuses ChatTimers (timers.json, survives restart; max 5 per chat; fires as "[KesherAI] Check-back: <note>", queued while the chat is busy, mode/approvals as a normal turn); header chip "⏰ checks back at 19:40 · Cancel" (phone: time + Cancel) beside the timers menu; its turn end notifies the phone; prompt line; tests in chat-timers.test.ts; board ChatCheckBack.
- ✅ Browser choice and take-over like Claude (Roee 27.11): Settings › Browser and computer › "Which browser" (Automatic: the pane, Chrome when the task needs your sign-in / KesherAI's browser / Your Chrome; `browserPreferred`) is the default when the model passes no `browser`; unavailable falls back silently, but a browser the user named that is missing makes the tool ask (ask_user). "Take over" on the pane's step strip makes the model's next browser command wait; "Give back" (pane and phone Control tab) returns "[KesherAI] The user took over and gave back: <url>" with a fresh snapshot (the stale command does not run). Pure logic browser-choice.ts, tests browser-choice.test.ts; boards SettingsPreferredBrowser, BrowserTakeOver (browser-pick.json).
- ✅ Research "Web search returned nothing" (r-20261127-01..03): the note keeps each engine's reason and logs it; blocked engines (DDG anomaly/202/403/429) cool down 30 min+; Gemini Google Search grounding on the free key as research's last search; a search-only failure retries once after 30 min, and the three failed tasks requeue by themselves after the update.
- ✅ Handoff between agents (Roee 27.11 15:59 "let GhostCLI do half and bring the rest to the other agents"): a partial run (or a failed one with a pushed diff or a useful report) goes to the next executor by the failover order and safety rules (small leftover → OpenCode Go / local, bigger → Antigravity / GhostCLI, Claude's Opus agent only for security or L, never the same one after two stops in a row, at most 4 handoffs), continuing from the -partial branch with a scrubbed ≤ 40-line note at the top of its prompt; usage log/relay report "handed off"; task row "⇄ GhostCLI (partial: 3 files) → OpenCode Go free (finished)"; Settings › Task inbox switch (default on); board InboxHandoffChain.
- ✅ Quota failover (Roee 27.11 14:42 "juggle the work to where quota is left"): a waiting task whose executor is out of quota moves to the next one with quota (code GhostCLI → OpenCode Go → Antigravity → local S; research Gemini → GhostCLI → Antigravity), safety/no-payment/no-bounce rules, "↪ moved from X (quota)" on the row, Settings › Task inbox › When a quota runs out, hub Quotas "work went to"; boards InboxQuotaMoved, SettingsQuotaFallback.
- ✅ KesherAI from the Claude app (Roee 27.11 15:43, option A): the hub connector asks the PC sealed while Settings › Kesher Cloud › "Claude connector may read and run" is on (off by default); tools kesher_tasks / kesher_task / kesher_add_task / kesher_task_action / kesher_quotas / kesher_agents; MCP Apps views (board, quotas, task); 30/min, logged on the PC, nothing stored on the hub; docs/CLAUDE_CONNECTOR.md, security note 2026-11-27. Roee: tick the setting, then add https://hub.roeetal.com/mcp in claude.ai › Settings › Connectors. Boards owed: ConnectorBoard, ConnectorQuotas, ConnectorTask, SettingsConnectorOptIn.
- ✅ Design boards owed to the cloud doc: InboxStatusList, InboxModelChip, InboxWhoGhost, InboxTaskProgress, HubAgQuotaChip (scenarios task-inbox-status.json + hub.json), published 27.11.
- ⬜ GhostCLI load (Roee 27.11: usage tracking per option is very important; send to GhostCLI while it works, as much as its terms allow): queued o-20261127-01 usage page, -02 usage meter, -03 runs inside the task (r-20261126-06), -04 logs l-01, -05 logs l-03/l-04 — all executor opencode, model ghostcli/*. Review their ocgo/* branches.
- ⬜ Auto light profile for heavy apps (Roee 27.11, while starting Slay the Spire 2): detect a game or heavy program (process, fullscreen, per-process GPU use, Steam) and apply a profile by itself — unload / pause local work / cap GPU-CPU-RAM / move chat to a small CPU model — and undo it when it closes; an editable "games and programs" list. Research r-20261127-02 (Gemini) first; today Claude paused local work and freed the card by hand (POST /api/guard/pause + /free).
- ⬜ Hub quotas view (Roee 27.11 "in the hub too I want quota info"): helper building it (provider-quotas snapshot → hub message → Quotas section, board HubQuotas).
- ⬜ GhostCLI as its own executor, separate from OpenCode Go (Roee 27.11): helper building it with the GhostCLI loop fixes (re-reading big files, allowed paths at write time, PUT /model for opencode tasks).
- ✅ Inbox fetch self-repair (broken refs/remotes/origin/release stopped every fetch on the PC) — 4242dbf. ✅ a-20261122-02 reviewed: kept the `source` field, dropped unused helpers — fbd0f6c.
- ✅ Why it does not connect (Roee 27.11 16:24; done 27.11: packages/shared/src/connect-why.ts reasons + checks, phone sheet apps/android/www/connect-why.js with ✓/✕ and time, log of the last 50 attempts sent to the PC fault log (POST /api/faults/phone-connect), PC tells the hub "restarting for 0.6.N" (AwayNote.update), hub banner reason + "Why?", desktop Computers menu "Why?"; boards ConnectWhy, ConnectWhyHub. Needs a new APK.), after the phone app lost the PC when he left home): when the phone app (and the desktop app connecting to another PC) cannot reach the PC, show the reason in plain words with the fix, step by step: no internet on the phone; the PC is online on the hub but the direct link fails → "Tailscale on the phone is off / not connected" (with a button to open Tailscale); the PC is offline on the hub → asleep / off / KesherAI closed / restarting for an update (the PC tells the hub "restarting for 0.6.N" before an update restart) with last seen time; the link address changed; pairing expired; and a "Try the hub instead" button. A diagnostics sheet with each check ✓/✕ and its time; logged on the phone for Claude to read later. Next Claude helper slot (both busy at 16:24).
- ✅ Connect Tailscale from the KesherAI phone app (Roee 27.11 16:25; done 27.11: plugin apps/android/plugins/tailscale (KesherTailscale.connect/open/installed), button in the why sheet + automatic try once in 10 min when away from home and the PC is not known to be away, then re-checks the ts.net address. Needs a new APK. Embedded tsnet node still open.): a "Connect Tailscale" button (and automatic when the direct link fails off home Wi-Fi) that sends the Tailscale app's broadcast intent (package com.tailscale.ipn, receiver .IPNReceiver, action com.tailscale.ipn.CONNECT_VPN; DISCONNECT_VPN to stop) through a small native Android plugin; fallback: open Tailscale's own Connect shortcut / the app. Check the result (the ts.net address answers) and show it in the "why it does not connect" sheet. Longer term: an embedded Tailscale node (libtailscale/tsnet, userspace, no VPN) inside the phone app so no Tailscale app is needed — research first. Same helper as the diagnostics item.

## Research results 27.11 (Gemini) → tasks
- r-20261127-02 (auto light profile for heavy apps):
  - ✅ Snapshot of processes + per-process GPU list (`heavy-app.ts`, `gpu-watch.ts` GpuReader with `nvidia-smi pmon`, 10 s, only while the profile is on); ✅ fullscreen read on Windows; ✅ HeavyAppDetector (hysteresis 2 looks / 60 s); ✅ profile settings + UI (Settings › Computer, board SettingsLightProfile, phone status line); ✅ unload GPU / keep CPU pool / pause inbox / reload when done.
  - ⬜ [S] Measure `nvidia-smi pmon` on the RTX 3090 through KesherAI (cost in ms, rows seen) and note it in RESEARCH_LOG.
  - ⬜ [M] macOS + Linux fullscreen detection (`heavy-app.ts`; today Windows only): `osascript` frontmost-window bounds, `xprop`/`xdotool` on X11; tests with fake output.
  - ✅ [S] "Small CPU model" rule (5.12, r-20261204-51): while the light profile is on, chat on a local model goes to the CPU pool's chat/gate role (`lightProfile.chatOnCpu`, default on; `cpu-pool.ts` `setStopped(on, keep)`, `conversations.ts` `gateRoute`, toggle in Settings › Computer); real-game check on the PC still open.
  - ⬜ [M] The remaining actions: lower `--gpu-layers`/threads of a running model, ComfyUI process priority (`heavy-gate.ts`, `config.ts`).
  - ⬜ [L] Tests with real loads (a game, Blender render, 4K video, cargo build) for false positives and undo time: PC only, results in RESEARCH_LOG.
- r-20261127-04 (pool of small CPU models, llama.cpp router mode):
  - ✅ Pool on router mode (`cpu-pool.ts`, `server/build-cpu-pool.ts`), translator device setting, priority queue, "CPU models" card, X3D CCD pin setting, ✅ hub task chat slot (`hub-task-chat.ts` uses the pool's `chat` role; closes the old ⬜ "a model for the hub task chat slot").
  - ✅ Benchmark harness for the small models together (`cpu-bench.ts`, `build-cpu-bench.ts`).
  - ⬜ [S] Run it on the 9950X3D (256 in / 512 out, tokens/s, RAM) with and without `pinCcd`, then on a laptop; numbers to RESEARCH_LOG (PC, via KesherAI).
  - ⬜ [S] Hebrew check Qwen3.5 2B vs a small Gemma: 10 fixed prompts in `evals/` scored by hand, run through the pool.
  - ⬜ [S] Check on the PC that the router really started (`GET /models` shows the preset keys in `status.args`), add the same check to `build-cpu-pool.ts` as a logged line.
  - ⬜ [S] Move Auto's router model into the pool: `packages/core/src/auto-model.ts` asks the `gate` role instead of its own instance.
- r-20261127-05 (work from the Claude app): ✅ hub connector + task board / quotas / task views (0.6.498); ✅ approvals view (`kesher_approvals` / `kesher_approve`); ✅ Claude Desktop extension (.mcpb).
  - ⬜ [S] Run `mcpb validate` on the built manifest (add the command to `docs/CLAUDE_CONNECTOR.md`, run in CI if the CLI is installable).
  - ⬜ [S] Real install in Claude Desktop and a phone smoke test in the Claude Android app (Roee, 👤).
  - ⬜ [S] Tool search entry so Claude picks the right tool as the list grows (`apps/hub/src/connector-views.ts` / hub.ts tools list: a `kesher_tools` helper listing names + one line each).
  - ⬜ [L] Model jobs gallery view (picture/audio/video previews, cancel/retry) as an MCP App view in `apps/hub/src/connector-views.ts`.
- r-20261127-01 and -03 (web search failed): ✅ fixed in 27.11 chat 4 ("Research Web search returned nothing": engine cool-down + Gemini grounding, tasks requeue). ⬜ [S] Re-run r-20261127-03 (private flights-and-stays search) from the task inbox and check the report has a Tasks section.
- r-20261127-07, -08, -10 (travel skill): covered by "Travel skill" T1-T8 above in this file. r-20261127-06 and -09 (chat behaviours): covered by "Chats like Claude". The 27.11 truncated-report fix (-06/-07 writer) is ✅ in 27.11 (chat 4).

## Chats like Claude — from the 28.11 gap research
Ordered by user impact (RESEARCH_LOG "2026-11-28 night — chats like Claude, gap research"). Each ships checked in remote (phone) too.
- ✅ M (28.11, measured on the PC: a web question took 37 s locally, or ended in a 404 on Auto): fast chat web search. Auto is local-only by default (`autoRoute.cloudKinds` default none, old default reset once) and a retired model (404 "no longer available") is marked gone (`model-gone.ts`) with one retry on another ready model; pre-search uses key words, not the sentence (`search-query.ts`, rules + the small model within 1.5 s); the system prompt keeps its fixed part first and per-chat parts after (prompt cache); `web_fetch` returns the main text, cut at ~9k characters; deep pre-fetch runs pages in parallel; with `KESHER_DEBUG` each step logs input/cached tokens and ms. ⬜ still open: measure the same question again on the PC.
- ✅ S: done-gate in `session.ts` (28.11): a final answer while `todo` has open items gets one nudge per message, plus "Open steps: 2/5 — …" appended to each tool result (`finishFollowUp` in turn-shape.ts, `todoOpenLine` in shared); same "Answer like Claude" setting. ✅ chat-checks scenario already exists as `todo-open-end` (checked 04.12). ⬜ still open: the Qwen 27B / 9B before/after rate.
- ✅ S: sampling presets per model family for agent turns (Qwen top_k 20, top_p 0.95, temperature by thinking mode; confirm values on the model cards), sent through `llamaCppFields`, switch in Settings › Engine, off for other providers. Done 28.11: `packages/shared/src/sampling-presets.ts`, applied in `model-turn.ts` (llama.cpp only; own arguments or the model's "llama.cpp defaults" switch win), shown in the model's ⚙ settings; values and sources in RESEARCH_LOG "sampling presets".
- ✅ M: a foreground `run_command` that reaches its timeout moves to the background (id returned, `command_output` / `command_stop` work) instead of being killed; "Run in background" button on a running command card (desktop and phone).
- ✅ S (28.11, `asksPermission` in turn-shape.ts): "Shall I...?" detector: a final answer that only asks permission for a clear, non-destructive request gets one re-prompt to act; never when `ask_user` was used or the action is destructive.
- ✅ M: parallel dispatch of read-only tool calls from one model step (`Promise.all`, order of results kept, limit 3 on CPU-only machines); measure steps and seconds per task.
- ✅ S (28.11): static prefill: every request starts the same in every chat on a local model (`stablePrefix`, session.ts): the system turn holds only the fixed prompt (`splitPrompt` in prompt.ts), the chat's folders, notes, memory, persona, summary and language note ride in front of its first user message, the always-sent tools (ask_user, request_access, the core tools by name) come before todo / plan / loaded tools / `more_tools`, and a held-back tool stays listed but is refused. Test `packages/core/src/prefix-stable.test.ts` (two real chats share the same first ~5,700 tokens; budget 6,500 fails CI when it grows) and `packages/agent/src/prefix-stable.test.ts`; the usage event and the `KESHER_DEBUG` step line carry `cachedShare` (cached / input). ✅ (04.12) the chat checks show each scenario's prompt-cache share and its first step's (`cacheShareOf` in chat-checks/checks.ts, Settings › Chat checks). ⬜ still open: measure the new-chat first step on the PC (expect a few seconds on a warm server); compare after `capTools` re-ranking.
- ✅ S: grammar-constrained retry only after an invalid-JSON tool call (28.11): llama.cpp gets the tool's `json_schema` (`jsonSchema` on the provider request), other models one plain retry with a "not valid JSON" note; `repairBrokenArguments` in the agent session; tests in session.test.ts and llamacpp-cache.test.ts.
- ✅ S: phone push text carries a short result excerpt (about 120 characters, secrets and paths removed: `result-excerpt.ts`); ✅ M: Scheduled page (`#/scheduled`, in the sidebar: upcoming runs with pause / resume / run now / delete, and past runs with an excerpt and a link to the chat) and a confirm card (name, schedule in words, next run, instructions; Save / Edit / Cancel) before `schedule_task` saves.
- ✅ S (28.11): audited C9 / C11 / C12, all three already built and wired: C9 media view = `MediaView` (apps/web/src/MediaView.tsx) used in tool cards (`Activity.tsx` file card), chat cards (`chat/SentFileCard.tsx`) and rich text (`AssetEmbed`); C11 download chip = `FileChips` in MediaView.tsx (Download link plus Save to Drive), shown under made files in `ChatCards.tsx` and `Activity.tsx`; C12 remembered chip with undo = `chat/MemoryChip.tsx` (Saved to memory, link to Memory, Undo deletes that fact), rendered from `Activity.tsx` for each `remember` step. Nothing missing.
- ✅ S: tools return what changed (new size, short hash and "+N −M lines") for `write_file` / `edit_file`, and `run_command` always ends with "Exit code N." (or "Killed by timeout / stop"), so a claim of success can be checked; ✅ S: background-command stop on low memory (28.11): newest first, under max(5%, 1.5 GB) free, read every 5 s only while a command runs, the reason in its output and one message to the chat/phone; setting in Settings > model team (`stopOnLowMemory`).
- ✅ S (28.11, 0.6.510 on the PC with Qwen3.6-27B: chat checks 11/15): the 4 failures fixed in the product (3 causes), to re-run on the PC. 1) says-first (todo-steps, says-first): a first step that is a bare tool call is asked once more with a short nudge, local models and "Keep answers short like Claude" only (`needsSayFirst` in turn-shape.ts, session.ts), plus a firmer prompt line. 2) schedule-daily: `asksRecurring` / `scheduleNote` in tool-router.ts (the timers group comes along, a note says "call schedule_task, not set_timer"), more repeat words in the timers group, set_timer / schedule_task descriptions say once vs repeating; the checks runner answers the schedule confirm card with "no" (nothing is saved in a check). 3) huge-file: read_file with no offset/limit on a file over 600 lines returns the first 200 lines, the total and how to go on (`LARGE_FILE_LINES`). ⬜ Re-run the chat checks on the PC and record the number here.
- ✅ S (28.11, 0.6.511 on the PC, Qwen 27B: chat checks 12/15; re-run pending): the 3 left fixed. 1) todo-steps: `asksManySteps` (turn-shape.ts) finds a job of 3+ steps (numbered list, "then / ואז / אחר כך" joints, several file names); `send()` adds `STEPS_NOTE` to the message (todo first), and the say-first re-ask says the same (`SAY_FIRST_STEPS_NUDGE`); local models + "Keep answers short" only. 2) schedule-daily: the real cause was the checks runner (incognito chats have no timer / schedule tools); the scenario now runs in a normal chat (`normalChat`, deleted after); routing was already right (test with the exact message). 3) huge-file: `read_file` says not to ask for a big file whole (search, then offset+limit) and `list_files` marks files over 64 KB with their size.
- ✅ S (28.11, 0.6.514 on the PC, Qwen 27B: chat checks 14/15): the one failure, summary-file ("no send_file card"), fixed in the product: `forgotSendFile` + `finishFollowUp` kind `send-file` (turn-shape.ts): a file was written for a request that asks for one and `send_file` never ran: one nudge, `send_file` loaded for that step (not a core tool: core is at the tool cap, adding it dropped `delegate`); not in code chats (`sendMadeFiles`). Say-first re-ask is cheaper: the first step's tool calls are kept and run, one short side question (`SAY_ONLY_NUDGE`, same request start, so cached) gets the sentence (`cleanSaid`); a job in steps without todo first is still re-asked whole. Re-run on the PC: ⬜. Design board `ModelTeam` (Settings › Chats, with the low-memory switch) added.
- ✅ S (28.11, 0.6.515 on the PC, Qwen 27B: chat checks 14/15; summary-file now passes): the new failure, todo-steps "no-repeats: send_file was called twice with the same input", fixed in the product. Checked the two 81acc8a changes: the say-first kept call and the whole re-ask never both run (the re-asked step is dropped before any event, the side question's tool calls are ignored), and `forgotSendFile` counts only real send_file events, so it cannot fire after a dropped step. The repeat came from the model itself (the send-file nudge or the list reminder makes it post the same file again), so `execute` (session.ts `sentAlready`) now answers an identical send_file call of the same message at once, posting nothing and showing no second call. Test `send-once.test.ts` scripts the todo-steps flow (fails without the guard). ⬜ re-run the chat checks on the PC.
- ⬜ S: default-model advice: prefer dense 27B over 35B-A3B MoE for agent chats in the model picker note (measure with the chat-checks runner first).

## Tools inside the chat (Roee 28.11 02:17)

Roee's decisions (28.11 02:20-02:25): display = inline card in the message + side panel + full screen (phone: the panel
opens full screen); code = a FULL editor in the chat panel (Rider-like: highlighting, file tree, search, diffs, hand
editing); Word = real .docx files (open/edit/save) besides KesherAI docs; new libraries approved: a .docx library and
`sharp` (both loaded only with their part); video/music on the phone = watch + ask the model AND hand editing, the
editing as a SEPARATE phone-fitted component, built only after researching how phone video/music editors do it
(CapCut, VN, InShot, BandLab, GarageBand iOS, Audiomass…). Tonight's order, and keep going after: contract + doc/sheet/
deck → code → images → 3D + scenes → video/music → .docx.
Every installed tool opens, edits and creates inside the chat, like Claude's artifacts. Research: RESEARCH_LOG "2026-11-28 — every tool inside the chat". In rollout order by user value; each ships checked in remote (390 px phone, Hebrew/RTL), with a "live / static preview" switch per platform for the heavy ones.
- ✅ M (28.11, `surfaces.ts` + `chat/surface-ui.tsx`, board ChatSurfaces): the chat-surface contract (`apps/web/src/surfaces.ts`: id, kinds, fileTypes, `fromResult`, lazy `card`/`panel`, tools, `phone`, selection text, versions) built from `/api/parts` and `/api/plugins/ui`; `PanelItem` gets `surface`; `ArtifactPanel` keeps the shell; migrate doc, sheet and deck onto it with no visible change (tests: `fromResult`, selection message, phone sheet, nothing loaded when a part is off). First task.
- ✅ S (28.11, `open_in_chat` in packages/agent/src/send-file.ts; the "Open in chat" chip in FileChips and SentFileCard opens the editor in the panel): `open_in_chat` agent tool and an "Open" chip on every file chip, picked by file type (reuses `EDITOR_FILES`); shows the install offer when the part is off.
- ✅ M (28.11 night, `plugin-sdk` manifest `ui.surfaces`, `plugin-surfaces.ts`, `chat/PluginSurface.tsx`, board ChatPluginSurface): a plugin declares surfaces {id, title he/en, kinds, fileTypes, card, panel, phone}; `/api/plugins/ui` lists them, `buildSurfaces` registers each as `<plugin>:<surface>` (not in BUILT_IN; `findSurface` finds it), the card and panel are the same sandboxed `PluginFrame` as pages (the panel is full screen on the phone; `open-on-pc` shows a note there). An item opens from a result naming `#/s/<plugin>/<surface>/<item>` (also `open_in_chat item`) or a chat file of a declared type; a plugin can open only its own surfaces. Page calls `surface.item` and `surface.ask` (a message in that chat). `plugins/example-notes` is the sample (`ui/note.html`, `note-card.html`). ✅ (30.11) `surface.selection { text }` / `surface.saved { label? }`: the panel shows its own "Ask about the selection…" row under the page (sent to this chat) and "✓ Saved" in its bar (`plugin-surfaces.ts` `surfaceFrameEvent`, `chat/PluginSurface.tsx`, `plugins.tsx`; example-notes uses both; board ChatPluginSurfaceSaved). Left: a plugin tool that returns the address (a plugin with code), live/static switch for plugin cards.
- ✅ M (28.11, `CodePanel.tsx`, `code-surface.ts`, board ChatCodeSurface): code surface (like Rider): any file the agent writes opens in the panel, coloured (`CodeView`), diff against its last version, tabs, outline, edit by hand with Monaco loaded only on "Edit", selection to "ask / change only this"; measure first paint of a 2,000-line file and Monaco memory on the phone (left to measure). Done: card with +/- lines, tabs, tree, outline (TS/JS/Python/C#/C++), search in file and folder (`GET /api/conversations/:id/files/search`), light colours with no Monaco, diff side by side / inline with Accept / Reject per hunk, Edit (Monaco lazy on a computer, text box on a phone, Ctrl+S through `files/text`), "Ask about this" with path:lines; the panel no longer closes when only the page query changes.
- ✅ M (28.11, `ImagePanel.tsx`, `image-surface.ts`, `image-ops.ts`, `routes/image-edit.ts`, board ChatImageSurface): image surface: card (thumbnail, size, model, prompt, version), panel with zoom/pan and compare with the previous version (`CanvasPanel`'s `ImageCanvas`), crop (drag a rectangle, works with a finger), rotate, resize (`sharp` on the PC, lazy, else the page's canvas), change an area (`MaskEditor` now starts from the open picture, inpaint through `POST /api/images`), 2 variations, "Ask about this area" (rectangle in pixels and percent into the chat); every edit is a NEW asset remembering its parent (`GET /api/images/:id/info`, `POST /api/images/resize|version`); `generate_image`/`edit_image` results and png/jpg/webp/gif files open it; the image-editor plugin opens from "Full editor" on a chat file. Left: measure first paint and `sharp` load time; ✅ (04.12) inpaint and variation results are adopted as the next version where they are (`from` on `POST /api/images/version`, `AssetStore.setMeta`): no download and upload again over remote, no second copy in the bank; `edit_image` tool: DONE 28.11 night (`packages/core/src/image-tools.ts`: crop/rotate/resize via sharp, inpaint-area via the active image model with a rectangle mask; new asset with parent; the surface opens it from the step).
- ✅ M (28.11, `BlueprintPanel.tsx`, `blueprint-surface.ts`, `packages/shared/src/graph-change.ts`, `graph-edit.ts`, boards ChatBlueprintSurface + ChatBlueprintSurfaceReview): visual-script surface: card (graph, node count, "+3 nodes, 2 links"), panel with the read-only `BlueprintCanvas` (pan, zoom, pinch, comments), diff view (added green / changed yellow on the nodes, removed listed), pick a node → "Ask about this node" (title, class, id, pins into the chat), and a proposal reviewed change by change (a change pulls in the ones it needs); the accepted ones go to the chat as an exact `unreal_change_graph` / `unity_change_graph` call (new inputs `propose` and `ops`), so the tool's approval card appears and the panel writes nothing. Unreal Blueprints and Unity Script Graphs; the tools' results carry `[graph-change]` / `[graph-proposal]` lines. Left: a text export file type (none exists); the saved-copy diff when the change was made before this version.
- ✅ M (28.11, `ModelPanel.tsx`, `model-surface.ts`, `model-load.ts`, board Chat3DSurface): 3D surface: .glb/.gltf/.fbx/.obj files and `make_3d` results open a card (poster drawn once when on screen, only with a GPU) and the panel with `ModelViewer` (turntable, orbit by mouse or touch, wireframe, 4 light presets, materials and parts lists, tap a part to outline it, "Ask about this part"), the 3D editor opens from it when installed; machines without WebGL2 (or a software renderer) get a static tile and the parts read from the file itself, plus a live/static switch; phone = view + ask. Left to measure: fps per GPU class.
- ✅ M (28.11, `shader-graph.ts`, `BlueprintPanel.tsx`, `blueprint-surface.ts`, board ChatBlueprintSurfaceShader): the Blueprint surface opens Unity `.shadergraph` files (multi-JSON stream, inline `m_Nodes`, older `m_SerializableNodes`) and Godot 4 VisualShader `.tres` (a graph per shader function) from the chat's files: same read-only canvas, "Compare with an older version" (another file of the same type: added / changed / removed nodes) and "Ask about this node". Chip by file type, card from `write_file` / `edit_file` / `open_in_chat` results (and any tool naming a `.shadergraph`). Binary `.res` and writing back are not supported.
- ✅ S (28.11, `docs.ts` `docAtVersion`, `routes/docx.ts`, `WordPanel.tsx`, `DocPanel.tsx`): Download .docx exports the version being viewed (`GET /api/docs/:id/export.docx?version=<vN>`, 404 for an unknown one); the Docs page has no older-version view (versions there restore), so it still exports the current one.
- ✅ M (28.11, `ScenesPanel.tsx`, `scene-surface.ts`, board ChatScenesSurface): scenes surface for Unity, Unreal and Godot: the scene tools' results open a card (objects, +/−/~ counts) and a panel with the hierarchy (read from unity_scene, unreal_inspect_level, godot_tree), the joined diff of the changes that ran (added / removed / changed with old → new values; from the approval previews) and "Ask about this object"; phone = hierarchy + diff + ask. `StandInScenes` (project's scene files) is unchanged: it is a page, not a chat result.
- ✅ L (28.11, `media-surface.ts` + `MediaSurface.tsx`, board ChatVideoSurface): video surface: card (poster from the sprite, length, plays the proxy inline), panel with in/out marks, Trim to range (each render a new version in the list), the video editor in the panel as "Full editor" (install offer when off); phone = watch + ask and "Edit" disabled ("coming soon on the phone"). Left: the export encoder per platform behind a switch (own task below), a card for a made video in the message. DONE 28.11 night: `generate_video`/`animate_picture`/`make_music`/`make_sound`/`speak_text` results open the surface card (`resultExtra` passes video/audio ids; `ActivityGroup` no longer draws the MadeMedia player for them).
- ✅ M (28.11, board ChatSoundSurface): music and sound surface: waveform card (canvas, from `/api/media/:id/peaks`, no whole-file decode) and panel with the big waveform, range select, play range, the sound editor as "Full editor". Peaks are made on the PC by ffmpeg (media-prep), so no page worker is needed.
- ✅ L: Word `.docx` (28.11): server (mammoth in, `docx` out, RTL, import/export/save-docx with one .bak, tools `docx_open`/`docx_save`) and the chat surface: a .docx chip or `docx_open` opens the doc editor in the panel (`WordPanel.tsx`) with "Word file: name", Save to Word (dot while unsaved) and Download .docx; chat files come in by chat id + file name (no path from the phone); the chat's old client-side docx export is gone (`docxFiles` removed, DocPanel/DocsPage use the server's export.docx); fidelity test on 10 generated files (`docx-fidelity.test.ts`, findings in RESEARCH_LOG) fixed bold+italic, line breaks, RTL table cells. Board ChatDocxSurface. Warn before saving over a file with layout Markdown cannot keep: already built (`docxLossyFeatures`, confirm in WordPanel; checked 04.12). Left: a check on 5 of Roee's real files.
- ✅ M (28.11 night, `ControlSurface.tsx`, `control-surface.ts`, board ChatControlSurface): computer-control surface: any `computer_*` step opens a card and the panel with `ControlLive` (live screen, "Now", the task's steps, Stop) and an ask box; phone = view + Stop + ask. Left: measure CPU and latency at 720p over remote.
- ✅ S (28.11 night, `page-surface.ts`, `PagePanel.tsx`, board ChatStudyCard): Study (`#/study[/<course>…]`), the Canvas board (`#/canvas/<id>`), a plugin page (`#/p/<plugin>/<page>`) and a plugin panel (`#/panel/<plugin>/<panel>`) open from a chat card (a result with "The user sees it at <address>" or `open_in_chat item`; the canvas tool now says its address) into the panel, reusing the page component itself; ↗ full page, ⛶ full screen; links between Study pages stay in the panel; the phone shows the same panel full screen (Study and Canvas are touch pages). ✅ (30.11) A link the model writes to a KesherAI page (`[x](#/study/…)`, Settings, Canvas, plugin pages) is a page card when alone on its line and opens in the panel from inside a sentence (only inside a chat; `pageLinkItem` in page-surface.ts, RichText.tsx); Study's `go()` buttons stay in the panel while a Study page is shown there (`keepStudyIn` in pages/study/common.ts, PagePanel.tsx); board ChatStudyLinkCard. Slides / sheets / video already have their own surfaces.
- ✅ S (28.11 night, same surface): every page needs a chat surface (Roee 28.11). Read-only pages registered: Usage, Health, Logs, Updates, Downloads (`APP_PAGES` in `page-surface.ts`; address `#/usage` etc.). Pages with a surface already: Docs, Sheets, Slides, Images, Code, Study, Canvas, plugin pages. Pages still WITHOUT a chat surface, each its own line:
  - ✅ S: Tasks, Task inbox, Self-work, Scheduled, Archived, Chat reports, Day (apps/web/src/page-surface.ts, apps/web/src/PagePanel.tsx, packages/agent/src/send-file.ts, apps/web/src/page-surface.test.ts).
  - ✅ M: Models, Downloads, Parts / Connections / Plugins (Customize), Settings (and one section, `#/settings/<section>`, unknown ones refused) and Remote open in the chat as their pages; their PC-only actions are already hidden over remote by the pages themselves. Done: page-surface.ts (SETTINGS_PAGES, SETTINGS_SECTIONS), PagePanel.tsx, pages/Settings.tsx (`section` prop), send-file.ts, page-surface.test.ts, send-file.test.ts, tools/design/scenarios/chat-page-card-settings.json (board ChatPageCardSettings).
  - ✅ M: Memory, Knowledge, Libraries, Personas, Prompts (editable lists: card + panel with search; edit on the PC, ask on the phone). Done: page-surface.ts (LIST_PAGES), PagePanel.tsx, send-file.ts, page-surface.test.ts, send-file.test.ts, tools/design/scenarios/chat-page-card-lists.json (all five have a route).
  - ✅ M: Translate, Compare, Pipelines, Nodes, Batch images, Bank, Lens, Ideas, Design (tools with their own editing; each its own surface when its tool is used from a chat). Done: page-surface.ts (TOOL_PAGES), PagePanel.tsx (each page lazy; surfaces under budget), send-file.ts, tests, ChatPageCardLists board (all nine have a route).
  - ✅ M: Games, Stremio, Unreal / Unity / Godot, Training, Community, Apps, Watch, Inbox (all have a route): open as their page on the PC; over remote Games, Unreal, Unity, Training, Community and Watch are a card with what the page is and "Open on the PC" (`phoneDecision`, `PC_ONLY_ON_PHONE`); Stremio, Godot, Apps and Inbox already work over remote and open as pages. Done: page-surface.ts (PLATFORM_PAGES), PagePanel.tsx (PcOnlyCard), send-file.ts, tests, board ChatPageCardPcOnly.
- ✅ S (30.11): size/speed measure built: `pnpm measure:surfaces` now also measures the surface registry every chat page carries (esbuild alone, import() and packages out; no build needed) — **10.2 KB gzip** (surfaces.ts 5.2, page-surface 4.5, flights-surface 3.1, code-surface 3.0 KB minified); parts off vs on is the same cold JS (parts only drop list entries; each part's cost is its lazy chunk, already budgeted); test budget 11 KB in `surfaces-budget.test.ts` (no .tsx may enter the registry). Time to open: `surface-timing.ts` notes each panel's chunk load ms and tap-to-on-screen ms (last 30, memory only; `kesherSurfaceTimes()` in the console, chrome://inspect on Android).
  - ✅ tool: "Panel open times" button (Settings › Computer › Video encoding) lists `kesherSurfaceTimes()` on any device. ⬜ run it on the PC, a weak laptop and the phone over remote, and `pnpm -s build && pnpm measure:surfaces` for the chat page's cold bytes.
  - ✅ S (30.11): registry slimmed **10.2 → 3.0 KB gzip**: surfaces.ts keeps ids, titles, kinds, file types, tools and the lazy card/panel loaders; every `fromResult`/`selection` moved to surface-readers.ts (loaded with `import()` when a chat first shows, before its messages arrive), file types and tool lists to surface-files.ts. Budget test cap 11 → 5 KB.
  - ✅ S (30.11): chat cold start (vite build, `pnpm measure:surfaces`, gzip): **first paint 531.4 → 357.0 KB**, chat page (first paint + its own chunk) **531.4 → 467.6 KB**. The chat page had been in the main bundle by accident (GameHelper and ConsoleMode imported it statically) — now its own chunk, fetched when the app is idle; the full-window helpers (game, text, dictate, avatar feed) load when opened; in the chat, the Blueprint panel (+BlueprintCanvas, unreal-bp), browser panel, voice mode, context view and approvals dialog load on first tap; charts and function graphs in messages load when one shows; the Inbox's live screen tab loads when opened. Budgets: first paint 400, chat page 540 (was 649); blueprint 37 and control 23 (their canvas/live view now counted with them). ⬜ measure on the PC / laptop / phone (time to first paint, `kesherSurfaceTimes()`).
- **Phone media editing component** (research: RESEARCH_LOG "2026-11-28 — phone video/music editing component"; one lazy chunk, no new dependency, 390 px, Hebrew/RTL, checked in remote), in order:
  - ✅ S: `MediaEdit` types in `packages/shared` (video Segment list as in `video-cut.ts` + new `SoundOp` list: cut, fade, gain, normalize, silence, speed) with validation and tests; `video.cut` keeps working on it. DONE 28.11: `packages/shared/src/media-edit.ts` (`checkMediaEdit`, `mediaEditToFfmpeg`, lanes max 4); `video-cut.ts` shares `MEDIA_TRANSITIONS`; wiring `video.cut` to the new type is left.
  - ✅ M: PC media-prep route: proxy (480p H.264, keyframe every ~0.5 s, AAC), thumbnail sprite, 8-bit min/max peaks at 256 samples per column; cached by path+mtime+size, served with Range; libx264 default, encoder per platform behind a switch (see the encoder task). DONE 28.11: `packages/core/src/media-prep.ts` + `routes/media-prep.ts` (`POST /api/media/prep {conversation,path}`, `GET /api/media/prep/:id`, `GET /api/media/:id/proxy|sprite|sprite.json|peaks`); libx264 only, the encoder switch is its own task.
  - ✅ M (28.11, boards PhoneMediaEditor): phone timeline on one Canvas 2D (`MediaTimeline.tsx`, logic and tests in `media-timeline.ts`; pinch fps and gzip size to measure on the phone, see the build note): ruler, main track with thumbnails, music/voice lane, fixed centre playhead, scrub, pinch zoom, double-tap fit, trim handles with snap and haptic tick, split at playhead, long-press reorder, undo/redo; time axis stays left-to-right in Hebrew; measure pinch fps on a mid Android and the chunk's gzip size (target under 60 KB).
  - ✅ M (28.11, boards PhoneMediaEditor, PhoneMediaExport; `MediaEditor.tsx` lazy chunk, `POST /api/media/export` + `GET /api/media/export/:job` with ids only, `media-export.ts`; Text and Music are stubs marked soon; the render lands as a new version in the panel's list, a chat file card is left): phone shell: viewer on top, transport row, contextual bottom tool row (Split, Delete, Speed, Volume, Text, Music, Fade), slider sheets with a check (BandLab style), export sheet (720/1080, fps, quality, estimated size) sending the edit list to the PC, progress and the result as a file card in the chat.
  - ✅ (Trim, Fade in/out, Gain, Cut, Normalize, Silence (mute) and Speed on the marked range or the whole file, 28.11: `POST /api/media/trim` with `ops`; the same tools in the phone editor's sound mode, `SoundEditor.tsx`; Text (drawtext) and Music (amix lane with volume and fades) in the phone video editor, `MediaOverlays.tsx`; preview does not play fades, gain, mute, normalize or the music, they are heard in the export) M: sound mode: waveform from peaks, range selection, Trim, Cut, Fade, Gain, Normalize, Silence, Speed; `SoundOp` list rendered on the PC by ffmpeg (`atrim`, `afade`, `volume`, `loudnorm`, `atempo`) with golden tests; up to 4 lanes in v1; no decoding of the whole file in the phone page.
  - ✅ M (28.11): "watch + ask": mark in/out on the player or waveform, "Ask about this range" sends the file id + start + end to the chat; agent tool `media_range` (`packages/core/src/media-range.ts`, read-only: frames via ffmpeg, the range's sound as a WAV under `.ranges/` for `transcribe_audio`).
  - ✅ M (30.11): encoder switch for proxy and export: NVENC, AMF, QSV, VideoToolbox, VAAPI, libx264, with a probe and fallback (`packages/core/src/video-encoder.ts`: `-encoders` list + a tiny test encode per card encoder in the platform's order, remembered; "auto" = first working card encoder; a failed real encode reruns once with x264 and marks the card broken; config `videoEncoder`, `GET/PUT /api/media/encoders`, Settings › Computer "Video encoding" `VideoEncoderSection.tsx`; prep status and export job record the encoder and seconds per step; boards SettingsVideoEncoder, SettingsVideoEncoderFallback in tools/design/scenarios/video-encoder.json).
    - ✅ tool: "Measure encoders" (see above) gives seconds, × real time and CPU % per encoder on a fixed clip. ⬜ still to read on the PC: proxy+sprite seconds for a real 10-minute 1080p file and export time of 1 minute per encoder (`seconds`/`encoder` from `GET /api/media/prep/:id` and the export job), with a game running.
  - ⬜ S: measure first on a real phone over Tailscale: tap-to-first-frame (target under 500 ms), scrub seek (under 200 ms), whether WebCodecs exists on the plain-HTTP page (decides nothing in v1; record it).
  - ⬜ S: remote checks: connection lost mid-edit (edit kept, resent), 2-hour video, 1-hour sound, Hebrew/RTL toolbars, file ids only (no paths from the phone).
- ✅ M (29.11, Roee 14:11 "tracking of scheduled actions, cancel or change without writing in the chat"): one "מתוזמן / Scheduled" list (`apps/web/src/chat/ScheduledList.tsx` ScheduledSection, pure merge `chat/scheduled-merge.ts`): repeating chat tasks + one-shot timers + check-backs in time order (paused last), chips all / repeating / one-time / paused, each row: title, chat, next run relative + exact, repeat rule in words, state; Run now (tasks), Pause/Resume (tasks), Change time (date-time picker, or repeat rule: daily / weekdays / weekly day / every N hours), Cancel with confirm. Routes `POST /api/scheduled/:id/reschedule {when|at}` and `POST /api/timers/:id/reschedule {at}` (`ChatTimers.reschedule`, same rules as creating, 400 with the reason, 404 unknown; `/api/timers` now carries `convTitle`). Also a page in the chat (`#/scheduled` in page-surface.ts APP_PAGES, PagePanel, send-file.ts). Inbox tasks have no run-at time (only the inbox's own weekly standing copy), so they are not in the list. Boards SettingsScheduled, ScheduledChangeRule, ScheduledChangeOnce; tests chat-timers.test.ts, routes/timers.test.ts, chat/scheduled-merge.test.ts.
- [x] 28.11 self-work never stays dead (found on the PC: the task inbox stopped all night): model fallback after 3 errors (loaded local model, then free providers; the run's note names the model and the last error), a watchdog that restarts it with backoff 5/15/60 min and a daily cap (one phone note), local-queued tasks handed on to OpenCode/GhostCLI when it stays down or was turned off, the local line no longer blocked by a dead self-work, and Opus-queued tasks shown as "Waiting for Claude" (`self-work.ts`, `self-work-watchdog.ts`, `self-work-fallback.ts`, `inbox-runner.ts`).
- [x] 28.11 quota failover for hand-picked executors (tasks sat on providers with no quota): a named executor is a preference; "Only this executor" (task file `only_this: true`, switch in "Who does it", Hebrew+English) keeps a task waiting; failover also runs the moment a task is put off (GhostCLI all cooling, OpenCode cap, Gemini limit, plan stops); blocked web search (bot check) moves research to Antigravity or retries 30/60/120 min; target with the most quota left first, reason in the notice ("Moved to OpenCode Go: GhostCLI cooling down till 10:58 UTC, OpenCode Go has 47/60 left"); no ping-pong, at most 3 moves without a start; any task without security issues or private data may go to ANY provider, flagged ones never to training services (`packages/shared/src/quota-failover.ts`, `inbox-runner.ts`; boards InboxAssign, InboxQuotaMoved). ⬜ OpenCode for research (its runner does only code), ⬜ a second search backend for research.
- [ ] 28.11 scan after 0.6.514, left: (a) FFmpeg inputs: add `-protocol_whitelist file,pipe` to the prep, export and media_range arguments and test with a fake playlist; (b) `edit_image`: stat before reading (40 MB check first); (c) `isOwnNetworkUrl`: `*.ts.net` is any tailnet, ask for the user's own tailnet name in the setting; (d) `useSurfaces` rebuilds the list on every render of every file card: memoise on parts and pages; (e) measure the proxy encode on a 10-minute 1080p file with each encoder (the encoder-switch item above), since the proxy is now most of the prep time.

### Security & performance scan 05.12 (since aea7ee7)
- ✅ Publish folder (design-publish.ts `folderNameOf`): an id such as `CON`, `nul.txt`, `COM1` or one ending in a dot is refused (Windows device names); batch names (`<screen>-<task>`) always have a dash so they never clash. A symlink/junction already in the publish folder is never written through, even when its meta.json names the same id (it counts as a clash, next free name). Tests in design-publish.test.ts.
- ✅ `publishBatch` (design-proposals.ts): a second tap or the phone and PC together now share the one running batch (no two writers or two Drive uploads).
- ✅ next-edit (next-edit.ts `nextEditPrompt`): line breaks in `path`/`language` could add instruction lines to the prompt; now one-line labels. Test added.
- ✅ Checked, fine: Drive copy (only the files the batch wrote, from the approved designs: board.html, two PNGs, meta.json, index.json; `drive.file` scope; folder names are slugs; Google errors are cut to 200 characters and carry no token or local path; the probe file has a random name and is removed), next-edit (server never reads a file: the editor sends the text, 200 KB cap, 25 s timeout, answer range/size checked, the person applies; the card applies only to the open file), guests reach only `/api/guest/*`, so no new route is open to them, light-profile chat (only a local model with the light profile on goes to the small model; a cloud chat is never moved; guest and code chats are untouched), `unity_probuilder` (numbers clamped and rounded so no `e` notation, names cut to letters/digits/space/`_().-`, free text only through `csString`, 50 shapes, one Undo group), `kesher_add_code` (paths checked on the hub, again in the connector and again in `add`; `check` one line with no backtick/`$`/`<>`; the task file turns line breaks into spaces; 30/min limit), Gemini code routes (fields cut, paths re-checked in `add`, eligibility before queueing), GhostCLI 529 (backoff 2/5/15 min then it stops, counter cleared), no email, Windows user name or personal path in the diff.
- ⬜ Light profile (conversations.ts ~1696-1721): if the small model has no turn (`quickTurn` undefined, only while the gate is paused) the message falls to the chat's own local model, which can load into the game's card. A guest or code chat on a local model does the same (as before). Fix: in light mode answer "the small model is busy" instead of falling through.
- ⬜ `/api/code/next-edit` and `/api/code/complete` accept any `model` id from the caller (a cloud model would get the file's text) and have no rate limit besides the 25 s timeout; restrict to the editor's chosen model and one call at a time (routes/code.ts ~15, ~44).
- ⬜ `/api/task-inbox/chat-code/tasks` has no per-minute limit (owner or paired phone only; the connector path has 30/min).

### Security & performance scan 04.12 (since bf0804c^, release 0.6.567 onward)
- ✅ downloads.json restore (downloader.ts `cleanRestoredRequest`): the file was trusted whole (any URL scheme, relative or `..` dest, a `headers` field would have been passed on). Now https only (loopback http for tests), absolute dest without `..`/NUL, known fields only, no headers (the server still adds the current Hugging Face token). No secret is ever written (headers are dropped on save). Tests in persist.test.ts.
- ✅ Image `from` (image-edit.ts): any old image asset without a parent could be re-labelled as a version, and a picture could be made the version of its own descendant (a loop). Now only a picture made within the last hour, and the parent's chain must not contain it. Tests in image-edit.test.ts.
- ✅ material_graph (material-graph-tool.ts): a graph named like a Windows device (CON, NUL, COM1) is renamed with `_`; the Unity export refuses a `Assets/KesherAI` that is a link leaving the project (realpath check, not only the written path). Tests added.
- ✅ kesher_add_design (design-tab.ts `designTaskGoal`): the screen name could carry new lines and quotes that became extra instruction lines in the task goal; now one short line (refs too). Test added.
- ✅ Disk explain route: the answer cache was unbounded; capped at 200.
- ✅ Checked, fine: kesher_add_research (topic one line 300, context cut to 120 as `ref`, opt-in and 30/min limit in ConnectorDesk, never run by Claude), disk tools (read only, home shown as `~`), auto clean (off by default, `safe` + no admin only, guardPath again in runDiskFixes, 6 h gap), dupes (links not followed, caps 300k files / 10 min, low-priority child, folders must be absolute non-root dirs), explain (anonymised profile to the local model only), snapshots (SQLite with `?` parameters, pruned), parts manifest (Ed25519 over a canonical form, fixed names `core`/`ui`, file-name regex, older versions never planned), game_workspace (picks only from the found project list), student pack and lead feed (pure text; control characters stripped), no email, Windows user name or personal path in the diff or the commit authors.
- ⬜ Research queue: "asked" prompts are only trimmed after 200 `done` ones (gemini-reader.ts `makePrompt`, ~line 1370); a connector looping at 30/min could grow the file. Cap the number of waiting prompts (low; the owner sees the queue).
- ⬜ Parts manifest: no minimum-version anti-rollback beyond "newer than installed" and no upper bound on `size` (parts-manifest.ts ~line 98); both are inside the signed data. Decide with the parts downloader.

### Security & performance scan 30.11 (since 9c04349)
The 29.11 scan already covered 9c04349..6b276393; this one read 6b276393..origin/main (134 commits) with the named focus.
- ✅ Gemini designs (design-submit.ts): a `<style>` inside `<svg>`/`<math>` is parsed as markup, so `<img onerror>` in its text became a live tag (mXSS); the style text now has no `<` at all (`\3c `). SVG `<animate values="#a;javascript:…">` passed (only the first piece was checked); every `;`/`,` piece is checked now. `lockedPage` put the CSP after the first `<head` it found, which could be text inside `<title>`; our head now always comes first. Tests in design-submit.test.ts. (The JS-off renderer and `sandbox=""` preview were already a second wall.)
- ✅ Hub Gemini trace: the open `/.well-known/oauth-protected-resource` wrote a storage row on every request (anyone could use up the free plan's daily row writes); the ring now writes at most once per 10 s, the rest stays in memory. Test in gemini-trace.test.ts.
- ✅ Autonomy auto-merge: a small agent PR could merge by itself when it changed `package.json`/`pnpm-lock.yaml` (a new dependency runs code at install), build scripts, server routes, the hub, the desktop main/preload or the Android plugins; those now always wait for Roee (`OWNER_REVIEW_PATH`). The loop's 5-minute timer now stops on server close. Test fixtures use `someone`/`someuser` instead of a real-looking address.
- ✅ Update rollback: the kept previous installer was run without a fingerprint check; its release sha512 is now kept with it and checked before the rollback runs it (older keeps without one still work). Test update-feed.test.ts.
- ✅ Component updates (Unity): KesherLink.cs is rewritten only when it is a plain file (a link could have sent the write outside the project).
- ✅ Checked, fine: Gemini OAuth (audience fixed by the client's redirect URIs, Gemini tokens refused on full `/mcp` tools, PKCE S256, state echoed whole up to 4 KB, one-time revoke of old full-scope Gemini grants), connector session id (a hash of the grant id/secret, no secret in it), `/mcp/gemini` (3 tools only, scope-checked, body cap, rate limit, secret compared by hash), research outbox (sealed, only from the connector's PC, parts and sizes checked in hub-protocol.ts), autonomy routes (real self-release only from the PC; merge/close from the phone by design), travel-saved PATCH (label cut, id lookup only), devices sleep/off (local only), pc-health `running` (counts + task titles only), media encoders (enum setting, no user text in FFmpeg args), cpu bench (one at a time), task-inbox stale move (0–168 h), research refill/queue lists capped, Unity link (127.0.0.1, token compared in constant time, line cap), Android OnDeviceModel / notification channels (no new exported entry points), no email/Windows user/personal path in the new commits' authors.
- ⬜ Gemini OAuth refresh tokens do not rotate (Google's account linking needs that); limited to the 3 research scopes, 30-day refresh, 90-day connection. Revisit if Google allows rotation.
- ⬜ OnDeviceModel `generate` takes any prompt length from the app's own page (phone-only, low); cap it with the phone-model work.

### Security & performance scan 29.11 (0.6.525–0.6.528, diff since 9c04349)
- ✅ `trip_from_link` (travel): a pasted link was checked only by its written host, so a public page that redirected (or a name that resolved) to `127.0.0.1`/the router/Tailscale was read, and the whole body was held before the 2 MB check. Now `publicHttp` (`fetchPublic` from @kesher/agent: DNS + every redirect checked) and a capped read (`readCapped`); test in trip-from-link.test.ts.
- ✅ Phone: the remote browser view (`RemoteBrowserView`) loads only when opened (was in every chat page's bundle): chat page 529.9 → 527.2 KB gzip, entry 465 KB (438 at 28.11; today's features). The connectors sign-in card no longer polls `/api/mcp` every 8 s while the page is hidden.
- ✅ Checked, fine: remote browser (paired phone or this computer only, input only to the user's own tabs, text never logged, `go` keeps the pane's rules: http(s)/about:blank, never KesherAI's port), OAuth connectors (PKCE S256, state + iss, https-only endpoints, issuer match, loopback 127.0.0.1, tokens sealed 0600), .mcpb (zip limits, every path kept inside, local-only install), plugins (https-only git, `protocol.allow=never`, no hooks without the shown hash, local-only), test-chat cleanup (only `test` chats, never pinned; guests cannot reach it), cpu-temp (local-only, pinned GitHub prefix + size/SHA-256, quoted PowerShell), engine agents (no file paths of their own), travel keys (header only, never logged), `pnpm audit --prod` clean, no email/Windows user/personal path in today's history (one test fixture name changed to `someone`).
- ✅ **Web builds on their own origin (Roee chose a second port, 30.11).** `web-build-server.ts`: a second small HTTP server in the same process, bound like the main one, on KesherAI's port + 1 (the next free one if busy; shown in Settings › Phone with a "games through the firewall" button). Only GET/HEAD of `/<build id>/…`: no /api, no cookies or tokens, wasm/br/gz types, COOP/COEP/CORP for threads, Range, unknown paths 404, traversal refused. The API answers with the full game-origin address; the old `/games-web/<id>/…` only 302s there. Remote: home network/Tailscale IP → same host, game port; `*.ts.net` → `tailscale serve --https=8443` to the game port (Funnel only if allowed for KesherAI); a Cloudflare address → the game's own quick tunnel (attached, ends with KesherAI). Needs a real phone check: LAN (Windows firewall rule for the game port), Tailscale 8443, Cloudflare game tunnel, a threaded Unity build over https, saves kept.
- ✅ cpu-temp (30.11): install records every file's SHA-256; start re-checks before the prompt; the one elevated step copies only those files to `%ProgramFiles%\KesherAI\LibreHardwareMonitor`, checks each copy (mismatch → removed, exit 3) and points the task there. An older task is made again on the next start (one UAC prompt, Roee's).
- ✅ Plugins (30.11): a plugin's MCP servers stay off until approved (exact command/args/env or address/headers, `mcpHash`) on the same card as its hooks; a changed server asks again. Gemini reader (30.11): files go to KesherAI's data folder (`gemini-research/`) unless a project folder is chosen; nothing on disk moved. (Gemini tasks in WORK_LIST stay data for self-work.)
- ✅ Perf (30.11): the pane keeps the last bitmap and skips the JPEG when unchanged (`FrameMemo`); keyframes/watchdog force one. Still open: the flight grid client cache has no cap (small entries).

- ⬜ 30.11 from ~08:00: Antigravity is free again (Roee, 29.11 21:12) — hand it the big tasks waiting for it, starting at 08:00.

### Engine agents on a real Unity project (PC, 29.11 night, Unity 6000.6.8f1, test chat e7d85517)
✅ Done end to end by KesherAI with the local model: new project KesherEngineTest, RotateCube.cs, compile with no errors, scene saved, Scene view screenshot sent as a card, Unity closed. Took ~30 min and 110 tool calls: run_command 55, unity_status 29 (polling), computer_wait 14, the specialised tools almost unused (unity_scene 1, write_file 1).
- ✅ E1 `unity_create_project` tool (Editor CLI -createProject, template choice incl. URP when the template exists) instead of hand-made commands.
- ✅ E2 `unity_wait_ready` (one call that blocks until the editor/bridge answers or a timeout, with progress) instead of unity_status/computer_wait polling.
- ✅ E3 Write scripts with write_file straight into Assets/ (allowed path for the open project) — no cmd/PowerShell copy and quoting trouble.
- ✅ E4 Package install (Pipeline/URP) through one tool that waits for the domain reload.
- ✅ Fast path built 30.11 (unity-hub.ts, unity-link.ts, unity-fast.ts, unity-fast-tools.ts, integrations/unity/KesherLink/KesherLink.cs): unity_create_project, unity_wait_ready, unity_add_package, unity_build_and_preview; RESEARCH_LOG "30.11 Unity fast path (Gemini)".
- ✅ E5 (30.11, 0.6.534): the same task took ~70 s and 3 tool calls (unity_create_project 57.7 s URP template + KesherLink, unity_build_and_preview 10.6 s: script, compile with no errors, cube, scene saved, picture) vs ~30 min / 110 calls. Was: Re-run the same task after E1–E4 and compare time and tool calls (target < 8 min, < 25 calls).

- ⬜ Phone: read Gemini notifications (Android NotificationListenerService, Gemini package only, title only) → tell the PC through the hub → the Gemini reader runs at once; also a phone notice "research read, N tasks". Needs notification access + battery exemption; the 3-hourly run stays as backup (Roee, 29.11 23:54).
- ✅ Godot fast path (research 2026-11-30, S): godot_new_project (project.godot config_version=5 + .gitignore + headless --import) and godot_run_script (run or --check-only, errors {file,line,message} read from output even on exit 0) — packages/core/src/godot-fast.ts + test; binary discovery already existed (findGodot).
- ✅ Unreal UBT errors (research 2026-11-30, S): unreal_compile passes -FromMsBuild and returns structured {file,line,column,code,message} diagnostics (MSVC, clang, LNK, UHT) with project-relative paths — packages/core/src/unreal-build-errors.ts + test; UE 5.x install discovery already existed (launcherEngines/manifestEngines).

### Google Drive connection through KesherAI (Roee 04.12 23:09)
- Goal: connect his Google Drive directly in KesherAI (Settings), with ONE dedicated Drive folder that both KesherAI and Claude can reach, so KesherAI shares designs/reports/files with Claude through it (no PC folder grants). Tomorrow: publish all designs, sort out the Drive matter.
- ⬜ Research first (Gemini only, queue in Tasks › Deep Research, title `KesherAI research: Google Drive shared folder for a local-first app`): how apps do a dedicated Drive folder (drive.file scope vs appDataFolder vs a full-Drive folder picker, Google Picker, "Drive for desktop" synced folder), OAuth for a desktop app (loopback + PKCE, no client secret in the repo, Google app verification limits for personal use/testing mode), token storage (OS keychain/DPAPI, never in git or logs), revoke/disconnect, what Claude's own Drive connector can read of files made by another app (it reads via the user's account; its writes are limited to files it made), conflicts and size limits, remote (phone) use.
- ⬜ Then build the smallest safe version: Settings › Google Drive card (connect, pick/create the "KesherAI" folder, disconnect), batch publish writes into it, a read path for Claude via the Drive connector. Security review before release (tokens, scopes: prefer drive.file).
- Until then: "Publish folder" setting pointing at a Drive-for-desktop synced folder (agent a68c9a92 working on it).
