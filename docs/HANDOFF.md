# Moving to a new Claude chat (Roee, 2026-11-20: about once every 1–2 weeks)

A long chat makes Claude re-read everything on every message. Everything needed lives in git and in Claude's memory,
so a new chat starts from a few small files.

## Start a new chat with this one line
> המשך עבודה על KesherAI: קרא docs/HANDOFF.md, docs/LEAD_GUIDE.md ו-docs/WORK_LIST.md, ותמשיך מהמשימה הבאה ברשימה.

## Before leaving the old chat (the old chat's Claude does this)
1. Wait for running agents to finish, or note in WORK_LIST what each was doing and where it stopped.
2. Push everything (main clean; no uncommitted agent work).
3. Usage: run `python3 -I docs/usage/track.py`, then copy docs/usage/usage.json to
   docs/usage/history/<date>_chat<N>.json and commit (a new chat cannot see old chats' transcripts).
4. Copy the design marks: the scratchpad's design_marks.json → tools/design/design_marks.json, commit.
5. Update WORK_LIST ("Now" section) and this file's "State" below.

## First steps in the new chat (the new chat's Claude)
**HARD LIMIT (Roee, 2026-11-21, after one night of ~66 Claude helpers ate 41% of his weekly usage): at most 2 Claude
helper agents running at any time.** Every other helper job goes through KesherAI's task inbox instead: the local model
(self-work) on his PC or Antigravity. Group small tasks into one helper rather than one helper per task, prefer Sonnet,
keep Opus for complex or security code, give each helper a small focused task, and do small fixes yourself.
**Actively hand work to the PC agents too (Roee, 2026-11-21):** when planning, split the work and keep the task inbox
stocked for KesherAI's local model (small, precise tasks) and Antigravity (research, larger isolated tasks), check what
they finish, and review it before it ships. Don't let the PC agents sit idle while Claude helpers do everything.
0. Helper agents: launch them as general-purpose agents with the `model` named in .claude/agents/kesher-research.md
   (sonnet), kesher-build.md (opus) and kesher-lookup.md (sonnet; haiku is not offered), telling each to read that file and docs/AGENT_BRIEF.md
   first (LEAD_GUIDE "How the work runs").
1. Read this file, LEAD_GUIDE.md, WORK_LIST.md. Read AGENT_BRIEF.md only before launching an agent.
2. Clone if needed: the repo is Deadchu-R/KesherAI, worked on in /home/claude/kesher.
3. Design doc tools: `export DESIGN_DIR=<the new scratchpad>`, copy tools/design/design_marks.json there, and read the
   design doc (artifact 225udEzmNSSZPHUewaCh7U, read with out_dir $DESIGN_DIR/design2) before the first board.
   Scripts: tools/design/shotboard.py and design_marks.py.
4. Hub: pair this chat once so its agents show in the hub's Agents tab (Claude chat):
   `node --import tsx tools/hub-report/hub-report.ts pair <hubUrl>` (LEAD_GUIDE "Show agents in the hub").
5. Usage: the tracker only sees this chat; compare with docs/usage/history/*.json for the savings over time.

## What does not carry over
- Background agents of the old chat (finish them first).
- The old chat's scratchpad files (anything needed is copied to git above).
- Reminders set "into this chat" (send_later); scheduled tasks on the account stay.

## How Roee wants the work done (full list also in Claude's memory, which every chat sees)
- Hebrew only, one answer. After each task a ✅/⬜/👤 report that ends with what is next, then start it (no waiting).
  A short update on every task switch. The work list is docs/WORK_LIST.md; tell him what changed, in text.
- At most 2 Claude helpers at a time (see the hard limit above); the rest go to the local model or Antigravity via KesherAI.
- Tokens first: agents per LEAD_GUIDE (Opus builds, Sonnet research/docs, Haiku lookups), small tasks to the task inbox
  (local model / Antigravity), short reads and reports, little browser work. Remind him to /compact after each build;
  a new chat every 1–2 weeks with this file.
- Daily feature review (Roee, 2026-11-20; moved to Gemini 2026-11-21): research no longer runs on Claude. The Claude scheduled task "KesherAI daily feature review vs competitors" is DISABLED. Each review area goes to the task inbox as a `kind: research`, `executor: gemini` task (free key, automatic, KesherAI 0.6.421+); big research goes to Antigravity (one Run tap). Claude only reads the result files, writes the dated section in docs/FEATURE_REVIEW.md and the ⬜ lines in WORK_LIST. Rotation: next area after the last section in FEATURE_REVIEW.md.
- Research competitors end to end before any new feature; every research goes into docs/RESEARCH_LOG.md with
  "Stopped at:". AI editors: in-depth research (Photoshop, Affinity…).
- Quality: readable, documented (TSDoc), efficient, secure code; Hebrew + English for every text; works at 390 px and in
  remote (phone ↔ PC); editors are independent plugins.
- Tests: only for what changed while working; the full suite AND `pnpm -s lint` before each build (lint broke CI twice).
  Security/performance scan every 5 builds (dated scans are listed in docs/SECURITY_REVIEW.md).
- Research: never on Claude (Roee's subscription). Gemini first; GhostCLI and other providers are allowed too (Roee 27.11) as long as no private data leaves: the leak guard and safeForRelay apply, nothing personal or secret in the task text. Every research of a new feature has a "Language and weight" part and covers EVERY
  platform (Windows/macOS/Linux/Android, NVIDIA/AMD/Apple/CPU-only): KesherAI is for all users (Roee 25–26.11).
  Keep Gemini reports short ("under 1,200 words"): long ones came back cut off or empty.
- Screens: design-doc board first (cloud doc for inbox/hub). Every report ends with what's next, then start it.
- Releases: follow the "Release recipe" section below; then three updates (building / available / status).
- Testing on his PC: only through KesherAI itself; close what you open (Unreal etc.), leave KesherAI open.
- Usage credits: he may spend credits already loaded, never reload or buy more; stop when they run out.

## The design docs (split by category 2026-11-22; each Design canvas holds at most 512 files)
- Design fallback (Roee 2026-12-04): if provider models (OpenCode, GhostCLI, Antigravity) fail a design board, Claude does it itself, or queues it to the Gemini design area (kesher_add_design / Designs tab, Gemini returns it); never leave a design failed.
- Publishing boards (Roee 2026-12-04): NEVER re-render in the sandbox (doubles usage); the render happens on his PC (Design page "צלם שוב" at #/design, also on the phone, or `pnpm design:render`).
  - The out folder is `tools/design/out/kesher` (design-render.ts, OUT_DIR), relative to the working folder of the running KesherAI server, NOT ~/.kesher (~/.kesher/canvases is canvas.ts, a different thing). `~/source/repos/KesherAI` has no `tools/` on his PC, so the app may run from another copy. Find it without opening ~/.kesher: look for `publish.json` or `BASE_VERSION` in connected folders; if none, device_request_folder_access to the repo copy the app uses (never the home folder).
  - It holds `project/canvas.json`, changed `project/*.dc.html`, `shots/*.png`, `publish.json`. `publish.json` resets after each publish: if missing, no render since the last publish, ask him to press "צלם שוב" first.
  - Order: read the live artifact, write its canvas.json to project/ and its version to BASE_VERSION; publish_files with the publish.json entries and base_version = BASE_VERSION; write the new version to BASE_VERSION (tells KesherAI it was published). Window: no artifact updates 00:00–10:00; if 23:45 is missed, publish at 10:00.
- General (chat, app, settings, personal): https://claude.ai/artifact/225udEzmNSSZPHUewaCh7U
- Kesher cloud, tasks and agents (hub, inbox, helpers, computer tasks, free cloud): https://claude.ai/artifact/1MJnsdiaPC1WWwNt75DS1G
- Study: https://claude.ai/artifact/VmchG2PaCNxb4hzBUAqncE
- Editors and games: https://claude.ai/artifact/9HE8rw5ZptUf7ftitvTqhd
- Archive (first redesign mockups): https://claude.ai/artifact/2LQpfCwcC6GaRz7fHtuTgk
- Publish each rendered board to the doc of its category (scenario group: Hub/Agents/Browser/Free cloud/Computers → cloud,
  Editors/Games → editors, Updates → general). A newer board of an existing screen replaces the old one in its place
  (Roee 2026-11-22); old boards are never deleted otherwise.
- **Every night (Roee 2026-11-27): two design-doc updates — one at 21:00 and one in the morning around 10:00.** No artifact updates between midnight and about 10:00 (artifacts need a special approval). Schedule both as reminders into the running chat each evening (send_later), and send him the link after each.
- Every new or changed screen goes in before the build, in the interface's own style, desktop (1280) and phone (390);
  real Playwright screenshots of the built screen are preferred over mockups. No approval needed; open the doc for him
  after each publish.
- The newest boards get the "השינוי הכי חדש" note (earlier ones gray "עודכן"), also when an existing board changes.
  No glow behind the newest board, no auto-zoom, no marker covering a design; every board visible on the canvas.
- Steps: read the live doc first (keep his edits), tools/design/shotboard.py → design_marks.py → Artifact publish
  (file_path design2/project/canvas.json, root design2, files map) → open.
- KesherAI renders boards itself (2026-11-20, `packages/core/src/design-render.ts`): one JSON per group in
  `tools/design/scenarios/` (page, desktop/phone, he/en, mocked API with fixed times `{"$ago":"40m"}`, steps, title).
  Render: `pnpm design:render [BoardId…]` (needs `pnpm build` + Playwright), or "צלם שוב" on the Design page
  (#/design, also on the phone). It shoots the built app against a fresh empty server (no real data), and writes
  `tools/design/out/kesher/`: `project/canvas.json` + changed `project/*.dc.html`, `shots/*.png`, `publish.json`.
  Only new/changed boards (tolerant picture compare) get the newest note, above the board or beside it, never on one.
  Roee's notes from the Design page go on the canvas beside the board (`dn-<Board>`, from notes.json).
- Sync (Claude publishes; KesherAI never has Claude credentials): 1) pull: read the live artifact and write its
  canvas.json to `tools/design/out/kesher/project/canvas.json` and its version to `tools/design/out/kesher/BASE_VERSION`;
  2) KesherAI renders (or `pnpm design:render`); 3) publish_files with the entries of `publish.json` and
  base_version = BASE_VERSION; 4) write the new version to BASE_VERSION (that tells KesherAI it was published: the
  newest marks and publish.json start over at the next render). New boards: add a scenario, not a one-off script.

## Work order (Roee 2026-12-05)
- ALWAYS work by the priority categories of docs/WORK_LIST.md "Order of work by whole categories" (0a Autonomy, 0b, 0c, then 1, 2, 3 …, then the backlog categories 7–14 in that order). Finish a category, release it as a set, then the next. Give every helper agent an item of the category in progress; do not spread agents over new requests unless Roee says so. Taking over a failed provider task: do it, but keep the category order for new picks.
- Don't waste time (Roee 2026-12-05, nights and long runs): always keep 4 helper agents busy; the moment one finishes, start the next item of the category in progress (by the category order) without waiting for a timer or for Roee; set the check timer only as a safety net; send each helper one item with the files, rules and report size it needs so it doesn't re-read the chat; Rust/native/CI-heavy items go on their own `night/<name>` branch (never main); one release per set (full suite alone first); when a category runs out of agent-doable items continue to the next one; keep the PC load light (the full suite runs alone, no parallel heavy jobs); items that only Roee can do are collected in the morning report instead of blocking the work.
- Keep docs/COMPETITORS.md current (Roee 2026-12-05): whenever something new ships (at the end of each task and each release), update its tables, mark shipped items ✅ and keep "Next up" listing only what is truly missing; update the "Last checked" line. Never delete history.
- 06.12 Windows CI: tests use `packages/core/src/test-util.ts` (`retry`/`rmRetry`/`waitFor`/`lf`), never fixed sleeps or bare temp `rm`; state files are swapped with `replaceFile` (retries EPERM), not a bare `rename`.
- 05.12 cat 8: OS sandbox for plugin servers/hooks built (sandbox-plan.ts, sandbox-runtime.ts, setting claudePlugins.sandbox, badge + network switch on the plugin card, chat surface plugin-sandbox). Not checked with a real bwrap/sandbox-exec; Windows has none (badge says so); .mcpb extensions not sandboxed yet.
- 06.12 stale-Run backup chain (setting `staleChain`, default GhostCLI → auto → Claude lead channel `waited-too-long`; StaleChain.tsx in Settings and the stale-move surface). Design board needed; not released.
- 06.12 three pages inside the chat: surfaces app-updates / autonomy / stale-move (tools app_update_status, autonomy_status, stale_move_status; StatusSurfaceShell.tsx). Boards owed (in-chat card + panel, 4 states); surface budgets unmeasured (the web build was killed for memory).
- PC Health 0a 05.12: winapp2/CleanerML rule import + dev-artifact project/git checks (disk-import-rules.ts, disk-dev-projects.ts) and other drives + macOS/Linux rules (disk-drives.ts, `?drive=`); design board for the rules card and drive chips still to make; mounted non-Windows volumes need a same-volume quarantine.
- 0a night 05.12: agents overlay can shrink to a dot (phone bar "–" + dot, PC window "–" + dot, `autoMinSec` setting, opens by itself for a waiting approval; shared `overlayMode`); board tools/design/scenarios/agent-overlay.json still to render on the PC; not released, not checked on a real phone/PC.
- 0a night 05.12: disk manager quarantine on mounted volumes outside Windows now uses the same-volume `.kesher_trash` (disk-fix.ts `trashRoot`/`mountedVolumeRoot`); not checked on a real Mac/Linux mount; the walker does not yet skip `.kesher_trash` itself.
- engines night 05.12: chat tool `fanout_synthesize` (fanout-tool.ts, wired in conversations.ts `delegateFor`; hops as live progress on the tool card, label in tool-cards.ts); hops are not stored with the chat yet; not tried with a real model.
- 0a night 05.12: imported cleaner rules now support file-name masks (`*.log`, winapp2 RECURSE, CleanerML glob; disk-import-rules.ts `fileMasks`), still `check` + 7-day quarantine; the skipped-reason text for masks changed.
- 0a night 05.12: the phone "drive almost full" alerts open `#/health/disk` (HealthPage `focus`, DiskManager scrolls to the drive map once; `DISK_ALERT_PATH` in big-folders.ts); not checked on a real phone.
- 0a night 05.12: duplicate finder can replace extra copies with hard links to the oldest (disk-hardlink.ts, re-checks size/bytes/same drive/guard per copy, `POST /api/pc-health/disk/dupes/link`, button per group on Health, phone + chat share the card); chat tools `disk_media_review` and `disk_dupes` (read only). Board PcHealthDiskManager needs a re-render on the PC (new button). Not checked on a real disk by Roee.
- 06.12 day/copynext: "Copy next for Gemini" button in ResearchTab (CopyNextForGemini.tsx, `pickNextForGemini`) and Health card "KesherAI's memory" (`GET /api/pc-health/app-memory`, `appMetrics` option from main.ts); both need a design board and a check on the PC/phone.
- 0a night 05.12: two new design boards to render on the PC (not rendered, selectors untested): tools/design/scenarios/pc-health-disk-extra.json (PcHealthDiskImportRules, PcHealthDiskDriveChips); also re-render PcHealthDiskManager (hard-link button) and AgentOverlayMinimize (agent-overlay.json).
- Companion (0a) 05.12: entry points done (sidebar System group, Apps, PC Health link, chat surface `companion` via the `companion_status` tool); it restarts itself when its files change, and KesherAI's in-app update starts it again (apps/desktop/src/companion-restart.ts, note in the data folder); update helpers now one file packages/shared/src/update-helpers.ts (the Companion's copy is made by tools/sync-companion-helpers.mjs, checked by its test); version bump covers 6 files. Still to check on the PC: the restart after an update.
- Companion stage 2 (05.12): chat with Claude Code built (claude-cli.ts runner, handoff.ts JSON handoff + approved folders, chat.ts approvals with number match, CompanionChat.tsx on `#/companion`/panel); to check on the PC with a signed-in `claude`; hotkey window still open.
- Companion native tray + quick chat (05.12, branch `night/rust-tray`, not merged): kesher-tray.exe (packages/companion/native, Rust) replaces the PowerShell tray when present (KESHER_TRAY=powershell forces it), Ctrl+Alt+K / tray item opens `/quick` (companion-quick.html) in an Edge app window; CI builds it on windows-latest; Windows build never compiled locally: check CI, then the icon, menu, notices and hotkey on the PC.
- Companion phone link (05.12): the Companion is its own hub device (kind `companion`) polling `/api/companion/poll`; phone seals start/repair/update (companion-remote.ts); pair from `#/companion` then approve on the hub page; card "KesherAI is off" on the hub dashboard. To check on the PC; next release rebuilds the hub (deploy) and the page JS.
- 05.12 0c: number match for high-risk asks done in code (not released, not checked on a real phone): PC card shows a 2-digit code, the phone picks it among 3 before Approve (server check in routes/library.ts approvals; shared/number-match.ts; chat/NumberMatch.tsx; Settings > Phone toggle, on by default). Design-doc board still owed (watch-approvals scenario).
- Copy many for Gemini (05.12, not released): ONE selection across design, research, Deep Research and Gemini code tasks on every Tasks tab → ONE batch prompt in copies (gemini-batch.ts shared + core, pages/GeminiBatch.tsx, chat tool `gemini_batch_status`, connector `kesher_batch_items` / `kesher_batch_plan` = plan only; research marks use `batchSource`/`markBatchSent` in gemini-reader.ts). One state model (waiting → in progress at Gemini → done/returned) and a limit on items at Gemini (default 10; `GeminiBatchLimit` in the card and in Settings). 06.12: 10 per copy by default (`GEMINI_BATCH.maxItems`, range 1-12); a sent item keeps its slot until its answer is seen (core `away()`, reader `batchDone`), never freed just because its source stopped offering it. 06.12 eve: design items are shortened in a batch (`shortDesignBrief`, 2500 chars) so 10 fit one copy; split copies are labelled "Copy 1 of N: items a-b" with a "N more copies" button; a saved per-copy below 10 shows with "Use 10". Needs a hub deploy. Board `tools/design/scenarios/gemini-batch.json` still to render on the PC; budget `gemini-batch` in surfaces-budget.test.ts to tighten after a build.
- Gemini batch handshake (06.12, not released): copies carry a copy id and claim steps; Gemini connector `kesher_batch_claim` / `kesher_batch_done` (hub `geminiBatchAsk` → PC ops `batch-claim`/`batch-done`, no Claude opt-in needed) ack in words; marks `copied` → `claimedAt` → `done`; unclaimed copies re-offered after 30 min; card auto-fills the next copy by priority (`autoBatchKeys`). Needs a hub deploy and a design board.
- 05.12 cat 0 Research tabs: waiting inbox research tasks (executor gemini) get a reader prompt automatically (research-adopt.ts, ref `inbox:<id>`), so Tasks › Research / Deep show them at once with `#n`, Copy, Open Gemini, Mark as sent; to verify live on the PC and phone, not released.
- 05.12 slow screens: git file reads batched (git-blobs.ts), `[perf] spawns/min` line in main.log (spawn-stats.ts), web GET cache (api-cache.ts). Not released. Next: read the `[perf]` lines to find what spawns PowerShell.

## Research → tasks (Roee 2026-11-22)
- Every research report must end in tasks: the research prompt asks for a `## Tasks` section. When a report is merged,
  Claude checks its tasks against the code and WORK_LIST and adds the real ones to docs/WORK_LIST.md (with the report's
  file name), then hands them out: S and precise → local self-work, M code → Antigravity (Opus), L → Claude.
- HOW research is started (Roee 04.12 22:01): never by pasting a prompt for him and never by Claude researching. Claude sends it as a task from the Tasks page into the research column (normal research) or the deep-research column (in-depth research), so Gemini runs it; the research number goes first in its name. In-depth prompts live in tools/research/ (deep-gap-prompt.md). The report comes back through KesherAI's Gemini reader into docs/research and is then broken into tasks.
- docs/research/SYNTHESIS-2026-11-22.md holds the breakdown of all research up to that day, with a coverage table.

## Autonomy loop (Roee 2026-11-22, at 70% Claude usage)
- Goal: KesherAI does almost all the work by itself in loops: research → tasks → work (local, Antigravity, Gemini)
  → updates → research again, with new insights each round. Claude only leads, reviews PR batches and releases.
- Decisions: research merges itself into main (docs/research only); code goes through PRs Claude approves in batches;
  updates install by themselves when the PC is free, and KesherAI is split into components that update separately
  (agent host r-20261122-04, model runtimes) so an update never breaks a running task.
- Waiting in the inbox (kesher-inbox): a-20261122-01 research self-merge, -02 (partly done by 0.6.448), -03 PRs,
  -04 auto-update by component, -05 loop scheduler.

## Permissions Roee already gave (and limits)
- Push to main; release by `git push -qf origin HEAD:release` (never force-push main). Commit without asking.
- Use his Chrome / the built-in browser for his own accounts when he asks (Cloudflare, Google Cloud, claude.ai): no
  passwords, no purchases, he enters keys/tokens himself; close the tabs opened.
- Create/edit scheduled tasks on his Claude account for KesherAI (the hub's cloud task exists).
- KesherAI may push only agy/* and kesher-inbox. Antigravity only on his own Run tap (PC or phone), one task at a time,
  10 a day by default, Gemini's default model.
- Downloads only with his yes; permanent deletes only with his yes. Nothing in git may show his email, Windows user
  name or personal paths.

## Priority order (Roee, 2026-11-20)
1) Agents; 2) everything from a normal chat like Claude (auto tool choice: computer, browser, documents, code); 3) game-engine features that work without the engine open, offline and remotely; 4) the rest. Details: top of WORK_LIST.md.

## The full wish list
- docs/WORK_LIST.md (now / next / waiting on Roee) and docs/FUTURE_FEATURES.md (longer term).

## Release recipe
- Version in the six package.json files (root, apps/desktop, apps/web, packages/agent, packages/core, packages/companion); commit `0.6.NN: …`
  with the Desktop-he / Phone-he lines (AGENTS.md "Commits").
- In a clean clone: pull --rebase → lint → build → hub build:page → full tests (NODE_OPTIONS=--max-old-space-size=4096)
  → bump all package.json → commit with the repo's configured git identity (name and GitHub nickname only; no email)
  → push main → `git push -qf origin HEAD:release`.
- Then send_later ~20 min to check `gh run list -b release` and /api/version → updates 2/3, 3/3.

## State (update on each move)
- 06.12 night design audit (not released): ResearchMoveMode built (pages/ResearchMove.tsx: mode chip, reasons, Undo 8 s); board render on the PC still owed. Logs "ignored but surging" (brief 06) built: ratio, Keep ignoring baseline, actions, phone More (LogsPage.tsx, log-patterns `surgeRatio`/`recentPerHour`); in-chat logs card and design board still owed. Brief 13 RunsAttemptsFold was already built; RTL chevron fixed; board owed. Brief 09 RemoteWakeNote built (wake states, Retry now); chat-card variant and board owed. Brief 10 (Wear) skipped: Kotlin, no Android SDK here.
- 06.12 night design audit (not released): ModelLoadSettings3090 marks built (`presetChangedFields`, ModelLoadSettings.tsx); board render on the PC still owed.
- 06.12 server in its own process (not released, untried on Windows): Electron utilityProcess `server-host.ts` + supervisor + bridge (apps/desktop), `server.separateProcess` default on with automatic in-process fallback; web busy strip ServerBusy.tsx needs a design board; see WORK_LIST "white window".
- 06.12 server process review (not released): crash loop (3 in 2 min, or 5 failed restarts) → in-process for the run (`fallBackInProcess` in main.ts); a failed start waits for the child to end (port free); no Electron in the child → fallback; release.yml runs `scripts/smoke-desktop.mjs` on the packaged Windows app (fails if the server fell back). Verify on the PC: main.log `[perf] server: separate process ready`.
- 06.12 night team answer (not released): fanout_synthesize hops stored with the step and shown as a "Team answer" card + panel (FanoutTrace.tsx, fanout-surface.ts, shared fanout-trace.ts); design board needed.
- 06.12 dispatcher in the chat (not released): `dispatcher_status` tool → `dispatcher` surface (pages/DispatcherSurface.tsx: on/off, order with reasons, "why?", its chat); design board needed. Lint fails on apps/web/public/boot-guard.js (commit 478c027, not this work).
- 06.12 phone model P7 (not released): voice note in the phone's Voice tab, dictate → tidy on Gemini Nano or plain rules (`voiceNoteBlock` in local.html; shared phone-model.ts `voiceNotePrompt`/`readVoiceNote`/`basicTidy`); design board needed; untried on a phone.
- 06.12 never crash, renderer (web, not released): friendly timeout/offline errors + one read retry (net-errors.ts), boot guard against a white window (public/boot-guard.js), hidden-tab pause for 60 pollers, long lists in parts (list-window.ts / WindowedRows), memoised RichText; see WORK_LIST "never crash, renderer".
- 06.12 never crash, memory (not released): knowledge index streamed from disk (knowledge-store.ts: `<id>.<gen>.idx` JSON lines + `.vec` + small `<id>.man.json` in memory; old `<id>.json` migrated by a streaming scanner; unchanged reindex writes nothing); code-intel cache word-bounded + yields; task-board read cached by mtime; watchdog drops caches over 1.5 GB; `[perf] mem` line every 5 min + `[perf] heap limit` at start; main.log appended in the background (log-buffer.ts); Unity `freshPath` reg query async. ⬜ check `[perf] heap limit` on the PC (js-flags may not reach the main process).
- 06.12 agent bar (not released): green bar off by default (Appearance `agentBar`, shared `agentBarOn`), only on-PC runs (`runsOnPc` in shared agent-overlay.ts, core route filters; PC corner window too); design board still needed.
- 06.12 PC load, task worktrees (not released): inbox git through `inboxGit` (bg-git.ts, 2 at a time, build-inbox `runner`); one reused folder per executor slot (worktree-pool.ts `pool-<runBy>-<n>`, 4 per lane; released = forced detached checkout + `clean -ffdx -e node_modules` + `<folder>.free` marker; any doubt → old per-task folder); OpenCode/GhostCLI refuse a disallowed model and duplicate starts before fetch/worktree; daily idle `git gc --auto`; main.log `[perf] worktree add|reuse|reset|remove ms=N lane=…`, `[perf] git op=gc-auto`. No screen change.
- 06.12 design-proposal dedupe (not released): key = screen + task id (shared `proposalDupKey`/`dupKeys`; rev- redo shares its original's); older arrivals become state `superseded` (kept), a newer one after an approved design gets `updateOf`; one-time pass on load (`resolveDuplicates`, idempotent); a second approval of a key answers 409 `approved-exists` until "replace" (default) / "keep both"; Designs tab + research view show one card per key with ×N and older versions folded; counters by key; design queue no longer re-offers tasks whose design is published or redone. ⬜ design board for the card (queue it).
- 06.12 design-task dedupe (not released): one open design task per screen (design-auto.ts `designScreenKey`, `findOpenDesignTask`, `planDesignDedupe`; inbox-runner `openDesignFor` on every add path, fold on load). WORK_LIST cat 0.
- 06.12 web (not released): chat travel panels (flights/stays/tours) get ✈↗ "Open in the Travel page" with the form filled (travel-prefill.ts, sessionStorage hand-off read once); Connections › MCP shows "💤 asleep / ישן" for lazy packaged servers (`asleepBadge`). Boards: the ✈↗ button in the travel panels and the asleep pill on the Connections board.
- 06.12 cat 8 leftovers (not released): PreToolUse hooks can rewrite a call's input (`updatedInput`; re-gated, chat note; plugin-hooks.ts, session.ts `SessionHooks.preTool`); packaged MCP servers (.mcpb/plugin) sleep until the first call and stop after 10 min idle (mcp.ts `isLazy`, `mcp-tools-cache.json`, status `asleep`). The "asleep" label on Connections is done (McpSection.tsx). Categories 0b/0c have only device checks left.
- 06.12 loop blockers 1 + 3 (not released): `/api/task-inbox?since=<rev>` sends only changed tasks (core + web inbox-delta.ts, through api.ts); Runs steps/transcript, peek, handoff, voice, usage read an open chat's events from memory (`liveEvents`), folder lookups use `library.summary`. 6 confirmed on the PC (0 perf lines, 4 commits/15 min). Left: 2 rest (stringify of run events).
- 06.12 pollers (not released): every-page bars pause while the tab is hidden (`startPolling` `whenHidden: "pause"`, poll.ts); 6 fast page polls on `startPolling`. No screen change. WORK_LIST cat 0 "slow screens".
- 06.12 loop blocker 4 (not released): sealed hub bodies can be gzipped before sealing (`SealTo.compress`, off everywhere; readers open both) — turn it on in senders after the next release + hub deploy. Surface budgets measured and tightened (engine-workspace 22, gemini-code 7, design-publish 5).
- 06.12 loop blockers 2 (not released): research/design adds do not wait for the inbox push (`mirror`), inbox.json without indent, an open chat's GET answers from memory (`openSummary`). Then 2: a running chat's 300 ms save no longer reads+parses its file (uses the in-memory summary) and overlapping saves fold into one more write (`saveNow`). Left: suspects 1 (deltas), 2 rest (stringify of run events), 3 (other readers), 4 (Roee), 6 (needs main.log from the PC).
- 06.12 loop blockers (not released): `[perf] loop-lag` / `[perf] slow route` lines (perf-monitor.ts); chat gzip off the main thread (library.ts); inbox saves coalesced and add() no longer waits for the branch push (inbox-runner.ts). Ranked suspects left: WORK_LIST cat 0 "server loop blockers".
- 06.12 remote-under-load (not released): agy restart wait after a quick failure (`agy-start.ts`, `taskInbox.agyRestartGapSec`, default 90 s), `[perf] agy start task=… running=N` in main.log; web list reads shared (api-cache.ts: conversations, task-inbox, runs); hidden tabs skip the Downloads/RemoteBanner polls. WORK_LIST 06.12 entry.
- 06.12 load fix (not released): llama-server restarted per watchdog check (60 s idle < check gap); now reused, idle floor 10 min, `[perf] llama-server start/reuse` in main.log; inbox git commits batched (commit-batch.ts; round 2: files written at once, commit 2 min after the last write / max 5 min); pollers cached (ttl-cache.ts). Check the `[perf]` lines after the next release. WORK_LIST "Load on Roee's PC".
- 06.12 research tasks (not released, not seen on a screen): "Use RTX 3090 settings" button in the model ⚙ dialog (shared `gpu-presets.ts`); archived runs lose their step log 7 days after archiving (`deleteArchivedRunLogs`, runs.ts, `run.logDeletedAt`); Runs list shows one row per task with "N earlier attempts" folded inside (`groupRunsByTask`, RunsPage.tsx). No new design board yet for the button and the attempts row.
- 06.12 research tasks 2 (not released): connector tool `kesher_tools` (tool search, hub deploy needed); full-screen detection for macOS (osascript) and Linux/X11 (xprop) in `fullscreen-posix.ts` with switch `lightProfile.fullscreenOff`, never run on a real Mac/Linux; source-level overflow guard `apps/web/src/overflow-guard.test.ts` (model dialog, Runs list; a rendered 390/1280 check on the PC is still open); design prompts 12 and 13 in docs/design-prompts/ to send through `kesher_add_design`.
- Research mode (06.12): a waiting research moves between Research and Deep Research with the card button or `kesher_research_move` (explicit `deep` wins over `isDeepTopic`, which now reads the topic only); `kesher_tasks` shows `kind`; `kesher_cancel` added; `kesher_add_research` never guesses deep.
- Deep-link security (05.12 night, platform): `kesherai://connect?server=` from another app now shows a confirm card with the host (new screen: apps/web server-link-card.ts + launcher `askToConnect`; needs a design board); parser `packages/shared/src/server-link.ts`; in-app QR scan still pairs directly. Not seen on a real phone. 06.12: a link that LAUNCHES the app (cold start) now also asks first (index.html `askToConnect(launch)`), and OnDeviceModel caps its prompt at 9000 chars; both need Roee's real-phone check.
- Flight grid cache (05.12 night, platform): the page cache keeps at most 30 grids (`setBounded`, apps/web/src/bounded-cache.ts); reusable for other page-lifetime Maps.
- Light profile (05.12 night, platform): no small-model turn in light mode now answers "the small model is busy" (`busyGateTurn`, gate/busy-turn.ts) instead of loading the chat's model into the game's card; picture/"big" messages still go to the big model.
- Parts manifest (05.12 night, platform): a part larger than `MAX_PART_BYTES` (600 MB) makes the manifest unusable (parts-manifest.ts); anti-rollback still undecided.
- Research queue cap (05.12 night, platform): at most 150 "asked" prompts (`MAX_WAITING_PROMPTS`, gemini-reader.ts); the manual route answers 400 with the reason, auto adopt/refill stop quietly.
- Rate limit (05.12 night, platform): `/api/task-inbox/chat-code/tasks` allows 30 per minute (429 after); reusable sliding window `rateWindow` in packages/core/src/rate-window.ts.
- Code-editor routes (05.12 night, platform): `/api/code/complete` and `/next-edit` take a caller's `model` only when it is not a cloud model (`pickCodeModel`), and refuse a 4th/3rd simultaneous call with 429 (`concurrencyGate`); code-complete.ts.
- Team check per chat (05.12 night): `Conversation.debate` "on"/"off" over the global switch (model menu row "Team check", PATCH /api/conversations/:id), grey note after a checked answer (`onChecked`). Board for the menu row still to draw (ModelTeamCheck).
- Critic evidence (05.12 night): `evidence(answer, messages)`; `toolOutputSources` feeds `quoteEvidence` with the chat's tool outputs, so made-up quotes reach the critic.
- Logs l-02 (05.12 night): an ignored pattern whose last 3 trend slices run at 3x the earlier rate (and 6+ lines) is flagged "Ignored, but surging" and shown again; `isSurging` in `log-patterns.ts`, set in `LogReader.patterns`, also in `recentErrors`. Left: the opt-in phone note for a new error pattern in KesherAI's own log.
- Phone status pill (05.12 night): the status chip in a task row is a link, to the run (`#/runs/<id>`) when the task has one, else to the task page (`task-status-link.ts`, `TaskInboxPage.tsx` QueueRow; same page in chat and remote; no new board).
- Fast disk scan, 0a (05.12 night, branch `night/rust-disk`, not merged): Rust `tools/kesher-disk-scan` (MFT reader + USN watch) + `core/disk-mft.ts`; merge after CI `disk-scan.yml` is green on Windows and Roee tried one scan on the PC.
- Wear OS app, 0c (05.12, branch `night/wear`, NOT merged): high-risk Approve stays on the phone (Deny + "Open on phone" -> kesherai://open), screen-lock rule, countdown, Tile + complication (pending count), contract apps/android/wear/CONTRACT.md + shared fixture. Not compiled here; android.yml builds the branch — check its wear step, then a real watch, then merge.
- Remote control, 0b (05.12): chat surface `remote-control` (tool `remote_control_status`, RemoteSurface.tsx), "Pull window here" + "Follow cursor" under the monitor picker (core `RemoteDesktop.pullWindow/cursorDisplay`, backend `foregroundRect/placeForeground/cursor`); trackpad/pinch were already there. New/changed screens: the picker's second row and the in-chat card/panel (design boards not drawn). Not tried on the real PC.
- Lead morning pass + decision memory (05.12, 0a): `shared/lead-morning.ts`, `core/lead-morning.ts` (+ tests), `MorningCards` in LeadLive.tsx, Settings > Task inbox > Morning pass (off by default); routes `GET /api/lead-chat/morning`, `POST .../decide`, `POST .../run`. New card on the lead chat/surface and a settings card: design board still owed (LeadMorning). Not measured: surface size budget.
- Remote 0b night (05.12, branch `night/remote`, not merged): monitors off -> keep-awake while watched + black-picture note + Wake (`POST /api/remote-desktop/wake`), no-display keeps the session; native capture skeleton (Rust `native/remote-capture`, `native-capture.ts` selector behind `KESHER_NATIVE_CAPTURE=1`, napi deps await Roee). Plan + what to measure: docs/REMOTE_CAPTURE.md.
- Next-edit on the phone (05.12, r-20261201-10): code editor toolbar "Next edit" -> `POST /api/code/next-edit` (`next-edit.ts` core) -> `NextEditSheet.tsx` bottom sheet (Apply/Dismiss, swipe down, tap code); board `next-edit-sheet.json` (not rendered). Chat IDE panel uses the same editor.
- Gemini code tab (04.12): Tasks › Gemini code (`GeminiCodeTab.tsx`, `GET /api/task-inbox/chat-code`, actions add/release/reoffer, chat tool `gemini_code_status`, boards in `task-inbox-gemini-code.json` not rendered yet; surface budget unmeasured). Release only frees the PC side; the hub's lease for that letter ends by its time.
- Security scan 04.12 (WORK_LIST): fixed downloads.json restore checks, image `from` age/loop, material_graph device names + link export, design goal one-line screen, explain cache cap; left: research queue cap, parts manifest size bound.
- Game-engines backlog 2026-12-04 (no engine needed): board WorkspaceCode 1d4aa22; Materials/Animation/Graphs tabs c09b8bd; `game_workspace` chat card 80dce5e (surface budget unmeasured); `material_graph` tool 4ae05c4. 2026-12-05: `unity_probuilder` tool added (its C# needs one real-Unity check). Left: PC/Unreal-open items, UE6, VFX Graph (needs a compiled editor module).
- **Open / next (from Chat 4, 2026-11-27; still open):**
  1. Review + merge a-20261122-02's branch (done on GhostCLI Opus); rerun a-20261122-03 (failed on OpenCode mimo — give it GhostCLI or Antigravity Opus).
  2. Load GhostCLI with heavy safe tasks (Roee wants its "unlimited" tested); watch the relay report.
  3. Design doc (cloud doc 1MJnsdiaPC1WWwNt75DS1G) owes boards: filters, fail line, Antigravity model button, quota line, GhostCLI in Who does it, progress bar/steps, hub chips. A Sonnet helper started 26.11 and stopped on the usage limit (nothing published) — redo.
  4. Inbox runs flooding the chat list → build per r-20261126-06 (runs inside the task, "continue as chat").
  5. Travel skill idea (WORK_LIST "Idea: travel skill"): research first (Gemini), then design boards.
  6. Hub: Antigravity quota already on its chip; Kaggle batch worker follow-ups; updates in parts.
- Roee's answers 27.11: (a) GhostCLI: load it with EVERY safe (non-sensitive) code task, nonstop, during the trial;
  (b) travel skill sources: official/free APIs + reading the sites as a guest in a fresh cookie-free browser + paid
  services with a free tier — anything paid only as an OPTIONAL key he enters.
- Antigravity quotas: a 5-hour window + a weekly one per group (Gemini / Claude+GPT); KesherAI shows them. Gemini 4 Carbon/Argon/Neon show 0% (not on his plan).
- PC API cheat sheet (built-in browser at http://127.0.0.1:7420): /api/task-inbox (state, tasks, agQuota, agQuotaWhy, relay), /tasks/:id (+/queue, /run, /skip, /reassign {to}, PUT /model {model}), /api/free-cloud, /api/chat (SSE), /api/logs/search?source=kesher-main&q=…, /api/version, /api/guard, POST /api/comfy-ui/flows/:id/smoke (ComfyUI smoke run; also the Test button). Results of runs: branch kesher-inbox results/<id>.md.
- Lesson (gotcha, can recur): helpers' tests twice failed only on Windows CI (POSIX paths, case). Tell helpers: path tests must branch on process.platform.
- Next: verify a task runs on beam-free; OpenCode queue s-20261122-01..05 (scene stats/previews); a-04, a-05, r-35/r-39 inject_input; token-savings deck + site chart.
- PC models (23.11): main chat Qwen3.6-27B Q4_K_M (E:, loaded, active); DictaLM-3.0-24B kept for Hebrew writing; research helpers = gemini-flash-latest (free key, no billing); Qwen-Image; Qwen3 Embedding. Auto router small model (Qwen3.5 2B) recommended, not downloaded (needs Roee's yes).

## Updating KesherAI on Roee's PC (2026-11-20)
Use the Claude desktop app's built-in browser (remote-devices Claude_Browser tools) at http://127.0.0.1:7420/#/updates: "בדוק עדכונים" → "הורד והתקן", then poll /api/version. No computer-use approval needed (computer-use access expires after 30 min and blocks at night). Overnight runs: no design-doc publishes (prepare boards under tools/design/out/, publish once in the morning with Roee).

## Standing rule (Roee, 22.11 10:04): move work to KesherAI
Where KesherAI supports it, send work to it instead of Claude helpers, to save Claude usage: research → Antigravity/Gemini inbox tasks; code tasks → Antigravity inbox tasks with a model (Claude Opus 4.6 via Antigravity for conversions/builds, Flash for small); PC actions → POST /api/control/tasks (computer tasks) instead of Claude screenshots. Claude keeps: leading, task writing, review of agy/* branches, merges, releases, Roee's updates. Claude helpers only for what KesherAI cannot do yet.

## Standing rule (Roee, 22.11 11:25): "what to research next" results
Every time an Antigravity "what to research next" task finishes (c-20261122-16 and the standing c-<date>-next-N copies), Claude reads its report, writes Roee the insights in Hebrew in the chat (industry moves, what we are missing, the proposed tasks), and adds the proposed tasks to the inbox (oldest-first order).
- Research reports land on agy/* branches (Antigravity) or kesher-inbox results/ (free Gemini). Claude copies each finished report into docs/research/<id>.md on main (redacted) and refreshes docs/research/INDEX.md, so later research agents see it and don't repeat topics.
- Token savings (Roee, 22.11): every new way we find to save tokens → add it to docs/token-savings/README.md, update the interview deck (Slides artifact slug 0ad86683-0df1-4379-ad7a-d3526e600b53, practices slide; charts when numbers change) and regenerate docs/token-savings/kesherai-token-savings-en.svg / -he.svg (for his website).

## Standing rule (Roee, 29.11 21:05): test chats
Every chat Claude (or a chat check) opens on the PC for testing gets a test name ("בדיקה: …") and the test flag, so it sits in the closed "בדיקות" section of the chat list, not among Roee's chats. Claude also keeps the list of the test chats it opened (id + name) in docs/TEST_CHATS.md. Every morning Claude deletes the test chats that are no longer needed (POST /api/conversations/cleanup-tests, or one by one from that list), never one of Roee's own chats.

## Night permissions (Roee, 29.11 23:57; renewed 30.11 18:11)

Self-release (Roee 30.11 18:11): switch autonomy `release` from dry-run to real once 2–3 agent PRs merge cleanly
(06.12: the loop sends "Self-release ready to go real" to the phone and the lead channel at 3 clean merges).
GitHub: KesherAI signed in through Git Credential Manager (Deadchu-R, 30.11 18:05); the GitHub MCP in chats is ready.

- Claude may answer KesherAI approval cards itself ONLY in its own test chats (actions on test projects, opening/closing Unity/Unreal). Never sending, paying or deleting outside the test project.
- Unreal S6 runs on a new empty test project (Blank, no Starter Content), deleted in the morning.
- Downloads at night: only Unity/Unreal packages for the test projects (no programs, no new models).
- Stop at 70% of Claude usage.
- Claude is expected to delete what it created and no longer needs on the PC (test chats, test Unity/Unreal projects, temp files) so the disk does not fill (Roee, 29.11 23:59). Save tokens.

## 01.12 afternoon (state for the next chat)
- Released 0.6.546 (category order for tasks and Antigravity, CRD-style remote, agent overlay) and 0.6.547 (Google + PIN remote, research queue by category, adjustment layers, Unity-like workspace, H.264 remote, watch app, green-screen fix, stale-shell reload). Both installed on the PC.
- On main, not released yet: whole-drive disk scan with free-space history (0a574e5a); watch-notification + research-closing fixes (helper running).
- Claude weekly usage hit 82% (cap he approved 80%, resets Thu 04.12). Since 15:24: critical work only (watch notifications, task system synced with Gemini, disk). Everything else → PC agents / Gemini.
- Disk C: 8 GB free at 15:20 (63 GB in the morning). WSL vhdx 83 GB = Roee's Android mega-emulator side project (on hold) — never delete; offer move to E: (`wsl --manage <distro> --move`), waiting for his word "move".
- Waiting on Gemini research (top of queue, 0a): full disk manager in PC Health (WizTree-like, admin via one UAC, recommend + fix); "Kesher Companion" separate app (chat like with Claude, runs official Claude Code on his subscription, short sessions, can open/update/repair KesherAI even when it is closed); FreeLLMAPI as a free provider for non-private tasks.
- Gemini agent C 14:00 scheduled run: no pull seen; asked Roee for a screenshot of the agent C chat.
- Later (Roee asked 01.12): a slide deck of everything learned building KesherAI + a guide to writing future prompts (what works with Gemini agents, helpers, PC agents, token savings). Draft content via Gemini/PC agents to save Claude usage; Claude reviews and publishes as a Slides artifact.

## 04.12 morning (state for the next chat)
- 04.12 23:00: r-20261204-71 done in code (214af49b, not released, not checked at 390/1280px or from the phone): Designs tab "Publish to folder" writes approved proposals and Gemini boards to ~/.kesher/design-publish (Claude can read it). Next: after the release is installed, Roee approves, then Claude reads that folder and publishes (window: not 00:00-10:00). PC clones in source/repos are old (no tools/design); app config repo = KesherAI.
- 04.12 23:30: Designs "Publish all to folder" batch (folder per design + index.json + batch id, result line, write check, Drive-for-desktop hint) and optional upload of each batch to Roee's Google Drive with the existing `drive.file` sign-in (switch, off by default); chat card `design_publish_status`; not released, not checked on a phone; boards in scenarios/design-publish-batch.json (not rendered). Roee must sign in to Google and turn the switch on.
- 04.12 lead-chat 0a: "task too big" to the Claude channel when the quota guard holds a Claude Code task (sendTooBigForClaude; not released).
- 04.12 lead-chat 0a: daily summary card in #/lead (finished in 24 h + waits for Roee; typed "סיכום יומי"); board LeadDailySummary in scenarios/lead-chat.json, not rendered yet.
- 04.12 lead-chat 0a: check-before-add also against docs/research/INDEX.md (research-done, number first).
- 04.12 lead-chat 0a: proactive cards in #/lead (stuck task, release waiting, Claude week resetting unused); board LeadProactive.
- 04.12 lead-chat 0a: lead_status chat tool + lead-status surface (card with approvals, live panel); boards in scenarios/lead-chat.json await a render; budget 12 KB unmeasured.
- 04.12 19:02 STATE: released 0.6.565 (success, on the PC) and 0.6.566 (a0baf88: model picker reorder + Freebuff in the code page agent bar; build running). Freebuff is interactive only (no headless, issue #947), so not an inbox executor yet: RESEARCH_LOG 2026-12-04. Next: Gemini design prompt rebuild, design boards r-26.
- 04.12 20:30 STATE: downloads now survive closing KesherAI (DownloadManager.restore/flush, downloads.json in the data dir, no HF token in the file; running/queued restart from .part, paused stay paused). Not yet released (goes in the next set with 0.6.567 follow-ups). Next: Distill GGUF download on the PC, design boards.
- 04.12 21:20 STATE: new-chat picker (App.tsx) now has the Fast (CPU)/Auto entries like an open chat (it only had the section order); Cloudflare models listed by @cf name, not UUID. Not released yet.
- 04.12 22:10 STATE: research KesherAI#76 (feature gaps vs competitors) queued in Tasks › Deep Research (waiting for Gemini); the earlier free-key run r-20261204-44 was stopped (Roee: Gemini only through his plan, never the API key).
- 04.12 chat helper: chat checks show prompt-cache share per scenario (cacheShareOf, ChatChecksSection); not released.
- 04.12 chat helper: image panel inpaint/variation adopt the made picture as the next version on the server (no re-upload over remote, no extra asset); not released.
- 04.12 platform helper: "Send KesherAI to a student" card in Settings > Study (student-pack.ts, StudentPackCard.tsx: copy, share, WhatsApp, e-mail; board StudentPack); not released.
- Disk manager (helper, 04.12): chat tools disk_browse / disk_recommend (disk-tools.ts; read only, home shown as ~, fixes only by the person on #/health).
- Disk manager (helper, 04.12): snapshots per scan (disk-snapshots.ts: SQLite, JSON fallback on Electron Node 20) + GET /api/pc-health/disk/growth + "Growing fastest" in DiskManager; big-folders.ts compare still there.
- Disk manager (helper, 04.12): Tier 1 auto clean (disk-auto-clean.ts, config diskAutoClean, off by default; safe+no admin+no Recycle Bin, every 6 h at most, phone note) in the DiskManager card.
- Disk manager (helper, 04.12): duplicate finder in a chosen folder (disk-dupes.ts, heavy job "dupes", /api/pc-health/disk/dupes, keep oldest + quarantine the rest); no hardlink option yet.
- Disk manager (helper, 04.12): "What is this?" explainer (disk-explain.ts, POST /api/pc-health/disk/explain, local model only, anonymised profile). Board pc-health-disk-manager.json updated for all 4 UI parts; not rendered or published.
- Disk manager (helper, 05.12): disk-win-tasks.ts (fixed list: cleanmgr /sagerun, DISM StartComponentCleanup, Windows.old, hibernation off; one elevated helper via runElevatedScript, confirm required) + disk-vhdx.ts (compact only after approving WSL stop; move = steps with `wsl --manage --move`, never delete) + routes win-tasks / win-task / vhdx / vhdx/compact; web: treemap.ts + DiskTreemap.tsx (canvas), DiskWinTools.tsx, Reclaim card + growth badges in DiskManager. Nothing run for real; board pc-health-disk-manager.json not yet updated for these (lead).
- 04.12 18:35 STATE: CI on main fixed (62363eb: hub page JS, provider-usage budget 11 KB, unref'd timers in dispatch-ask tests and tool-diagnostics, test file timeout 600 s because inbox-runner takes ~294 s on Windows; split = r-24 on OpenCode). Released 0.6.565 (f2affc2) with /home/claude/rel.sh (rebuilt: `rel.sh VER "summary" "Desktop-he" "Phone-he"`, run after the full suite). After it: model picker reorder (c4572ec: search first, CPU model on top, "On this computer", then "Providers" with Auto; Roee's urgent ask), not released. r-21 closed (done in code), r-18 queued on OpenCode, r-25 Freebuff research (Gemini; Roee wants it in as an executor), r-26 picker design board (Gemini). The old workspace's gemini-design-prompt.md and design board 01 did NOT carry over to this chat: rebuild the prompt from the "Screens ... owed" line below. Waiting on Roee: Antigravity Google verification + Run, GGUF download for Distill, failure-alerts choice.
- 04.12 17:45 STATE (old): CI on main is RED since 3e48af75 (Windows + Linux `pnpm test`): (1) hub page JS stale, run `pnpm --filter @kesher/hub build:page` and commit; (2) "every surface is its own lazy chunk within gzip budget" fails; (3) reasonLater timing tests (dispatch-ask) fail on Windows; (4) inbox-runner.test.ts fails on Windows. Fix these first, then release 0.6.565 (rel.sh needs version and notes). Board: r-18 (auto TASK_LOG) and r-02/03/71/76/01 waiting on OpenCode; r-19 failed (Antigravity: Roee saw its QUOTA is spent, 04.12 — not an account check); r-21 done in code; design tasks 07-16, 22, 23 retry by themselves when the quota returns. Gemini design prompt: tools/design/gemini-design-prompt.md (rebuilt 04.12); only design board 01 arrived (saved in /home/claude/incoming).
- 04.12 10:10: design boards now flow Gemini -> Kesher by themselves (commit 3e48af75, r-20261204-21, in main, not released): chat marker `KesherAI design:`, saved to tools/design/incoming/, `.PARTIAL.html` for cut-off blocks. Prompt: /home/claude/gemini-design-prompt.md (13 screens in 4 groups). Antigravity design tasks 07-16 end at once: its quota is spent (Roee checked in Antigravity 04.12; the earlier "Verification Required = account check" note was wrong); they retry when it returns; r-19 classifies it. r-18 = auto task log (docs/TASK_LOG.md, short HANDOFF block). Completed-task tracking lives in TASK_LOG, HANDOFF stays short.
- Released 0.6.563 and 0.6.564 (installed on the PC). 0.6.564: Designs "published" section, autoDesign switch, observation masking (off by default, lossless), usage telemetry + free count_tokens preflight, CI fixes. First 0.6.564 release run failed on a new dompurify advisory (fixed: dompurify ^3.5.1). One release per night session is the rule.
- Claude weekly usage reached about 99% on 04.12 morning (resets Fri 04.12 13:00). All agents were stopped; none running. Claude stays on Sonnet as lead; Opus agents for heavy build tasks only. The usage meter in kesher_quotas lags, so do not trust it while agents run: count tokens (about 470k tokens was 1% on this plan).
- On main since 0.6.564, NOT released yet (next release, check CI on main first, the last commits were pushed by parallel agents and their CI runs were still queued): 0a lead-chat alerts to Claude (lead-alerts.ts, settings card "Alerts to Claude", off by default; leadEstimate chips on the proposal card; sendFailedOnMost), CIMD OAuth client metadata for connectors (hub serves /kesherai-client.json only after the next hub deploy; risk: servers that require the exact loopback port will refuse it, test against a real connector first), dispatcher picks a clear win at once (214ff514), prompt cache keeper + 1h TTL (cache-keeper.ts, telemetry in telemetry-db.ts; Electron runs Node 20 without node:sqlite so the PC app writes no telemetry rows: task r-20261204-02), `observationMasking` setting (Settings > Agents > Context, off), installer watchdog (silent update failure recorded and told), "Engines and tools" card on Health, Distill compression of long command output (distill.ts, off by default, no measured numbers yet; needs a small GGUF model on the PC: Roee must approve the download), Provider usage tab + in-chat card, Gemini chat cap default 20 -> 60/day.
- Screens new or changed that the design doc still owes (designs go to another provider, Claude reviews and publishes): task search, "waiting for my approval" section, refresh-now button, minimizable agent bar, Designs "published" section, autoDesign switch, Settings > Task inbox "Alerts to Claude" card, proposal card size/priority chips, Settings > Agents "Context" box, Health "Engines and tools" card, Updates page "did not install" line, Settings > Model team "Distill" box and Usage page Distill card, Task inbox "Providers" tab and its in-chat card, Gemini chat cap picker (60/200). Not checked live at 390px and 1280px or in remote: the Distill boxes, the Alerts card, the Context box, the Engines card.
- Open tasks on the board: r-20261204-01 done by an agent (alerts), r-20261204-02 (telemetry on Electron Node 20), r-20261204-03 (Usage page as a chat surface; it is not one yet), r-20261203-71, -72, -73, -74, -75 failed or waiting (OpenCode no-output or free-cloud quota; reopen only with a clear small goal), r-20261203-58 blocked by the privacy guard (two files with emails; run on a local model or remove those files from its context).
- Work list: categories 2 and 3 done; 4, 7, 8, 9 have no item left that Claude can finish without Roee (his PC measure runs, phone checks, sign-ins, real-connector tests); 5 had its small item done (D3), the rest needs model downloads Roee must approve; 0a lead-chat items done, the big disk-manager items (Rust MFT scanner, USN journal, auto-clean) remain.
- Roee's proposal pending his answer: alerts for repeated failures reach Claude only when a session or a scheduled task reads the channel (no push), so either a cheap scheduled check every few hours, or alerts straight to his phone (no Claude usage), or both.
- Lessons: an OpenCode "done" can still fail typecheck: build before merging its branch; watch OpenCode and take over failures myself (it ran only 4 of 100 tasks overnight, 3 failed on free-cloud quota or no-output). The release script needs more than 3 GB free in the build box (updater tests): delete old /tmp clones first. Parallel agents pushing to main: tell each to re-fetch, re-rebase and rebuild if rejected.
- Next: when the weekly usage resets (13:00), check CI on main, then merge/finish what is above, one release for the next session, update the design doc through another provider, run the PC measure runs when Roee is free.

- 04.12 models helper: model harness has 20 JSON checks and a video-memory spill verdict (model-harness.ts); the pre-load badge and spill warning were already built (RatingBadge, FitPreview).
- 04.12 models helper: packages/agent role-report.ts (typed RoleReport contract) and fanout.ts (fanoutSynthesize); code and tests only, not wired into the chat yet.
- 04.12 models helper: team check critic: `debate.model` "auto" (loaded local model of another family) + evidence hook; card row "Who checks the answer"; board ModelTeamCheck JSON updated, not rendered.
- 04.12 models helper: page-warm.ts reads the next GGUF into the OS cache while AutoModel.load swaps models; WORK_LIST lines for cooldown hand-over and auto-route were stale (already built).
- 04.12 models helper: Models > "Test model" (harness-run.ts, ModelHarness.tsx, /api/models/harness); board ModelHarnessResult added, not rendered (no browser here); not run on the PC.
- 04.12 models helper: approval card has a "For 24 hours" grant (approval-grants.ts, GrantChoice.tsx); WORK_LIST line for long-term approvals was stale.
- 06.12 chat backlog: critic gets "tests pass" vs a failed run (`runEvidence`, debate.ts) and a newer curated model list can be dropped in as `curated-models.json` (model-recommend.ts `parseCuratedUpdate`/`mergePickModels`); Chat/UI and Game engines backlogs had nothing left without a PC, design approval or a GPU.
- 06.12 futureitems helper (branch day/futureitems, not released): Logs page got file:line links that open the PC's code editor (`log-open.ts`, POST /api/logs/open, local only), a Merge view (up to 5 logs by time) and a "Usage log" view (`UsageLogView.tsx`); "Gemini writes code" and GitHub sign-in were already built (marked done). Needs a design board for the three Logs changes and Roee's check on the PC (editor opens at the line).
- 06.12 platform helper: `pnpm release:check` (scripts/release-check.ts, shared release-check.ts: 5 versions equal + extension manifest ready for Chrome/Edge/Firefox stores; manifest got Firefox `data_collection_permissions`); `installerFor` no longer gives an Intel Mac the arm64 .dmg (updates.ts); registry test "no single provider needed". Not released.
- 06.12 connectors helper (day/connproc): plugin hook events Notification (approval card waits) and PreCompact (auto and /compact), an hourly in-process timer that updates marketplace plugins (setting `claudePlugins.autoUpdate`, off by default; chat surface `plugin-updates`, Connections row), and import of `~/.claude/settings.json` hooks from a button on `#/claude-import` (PC only, read only, masked preview, confirm, saved as the plugin `claude-settings-hooks` that still needs approval; commands with secrets refused). Not released, not seen on a real phone/PC; design boards for the new rows still owed; surface budget `plugin-updates` unmeasured.
- 06.12 notifications helper: "What reaches the phone" (WORK_LIST 0a [M]): 9 categories in packages/shared/src/notify-categories.ts (6 phone, 3 quiet), saved in `notifications.categories` via PUT /api/notifications (phone may change them; untagged security/disk alerts never silenced), applied in Notifier.send/phone + Android channel mapping; card in Settings › Notifications and chat surface `notify-categories` (tool `notify_categories_status`, PhoneCategories.tsx). Board "Phone notifications settings" needs an update (in-chat card, PC-only labels); surface budget unmeasured; not seen on a real phone.
- 06.12 editors helper (day/editors): image editor tone layers (curves, shadows, highlights; adjust.js `toneLut`), Figma comments engine + routes (figma.ts, no screen yet), persona keeps its web sources (personas.ts `sources`); the Figma comments screen still needs a design board and a chat surface.

## History (summary)
- 5.12 COMPETITORS.md checked against v0.6.569: stale rows fixed, "Next up" now lists only what is still missing (signed installer, real-ComfyUI runs, other training kinds, Magic Tab in any app, start-screen layout, reviewed-plugin mark, VS Code inside KesherAI); shipped items marked, nothing deleted.
- 21–22.11: research tasks in the inbox, phone approvals and background recording, Open mind, web search fallbacks, translator, engine plugins, hub tasks (0.6.421–0.6.435).
- 22.11: night summary (design doc 104 new + 55 updated boards); Unreal plugin 0.1.32 in all 5.x projects; release 0.6.443.
- 22.11: autonomy loop built in 0.6.448 (research-tasks.ts, GET /api/task-inbox/research).
- 23.11: release 0.6.463; OpenCode Go cooldown + fallback; all model categories checked on the PC; scan 23.11 in SECURITY_REVIEW.md.
- 24–27.11: releases 0.6.468–0.6.497 (free cloud providers, GhostCLI relay, task inbox progress/filters, Antigravity quota); scans after 0.6.497 and 0.6.502.
- 26.11: research r-20261126-02…09 turned into tasks in WORK_LIST; OpenCode scratch files dropped; lazy pages.
- 4.12: WORK_LIST research sections (26.11, 26.11 evening, 27.11) checked against the code: done items ✅ with places, open ones are small [S]/[M]/[L] tasks with files; 8 [S] sent to the task inbox. Research stubs from 29.11 on (docs/research/INDEX.md) still need breaking into tasks.
- Expired: Antigravity quota out until 29.11; next-focus list of 20.11 (agents in hub, token routing, Unity toolset).
- Earlier "next for the new chat" lists (22–23.11) and the 22.11 design-doc publish list are replaced by the State section above.
- Duplicate rule lines (2-helper limit, research off Claude, daily review disabled) are kept once, at the top and in the rules sections.
- Night 01→02.12 permissions (Roee 19:59): agents resume automatically when C: > 30 GB (drive guard pauses < 20 GB); approval cards only in Claude test chats; Unity/Unreal test projects open/close/delete OK; Claude helper agents allowed (save usage but keep efficiency); small Claude use for the morning report + install. 0.6.550 installed 19:50 (janitor, checkpoints cap, drive guard, data drive on E:).
- TOP PRIORITY (Roee 01.12 21:15): a dedicated "lead" chat inside KesherAI where Roee works at the context level like with Claude in this chat (knows HANDOFF, WORK_LIST, categories, rules, task status; works from the phone). The chat itself runs on a light CPU model that routes each request to whoever is needed (Claude Code on his subscription with short sessions, Gemini, OpenCode, Gemini code, local model, research queue, task inbox actions). Builds on Kesher Companion (stage 1 done, ad8bb9b4) and the task-management chat (2226a3f5). Next release must bump packages/companion/package.json too.
- 4.12 (phone/hub helper): updates in parts, step 1: signed parts manifest builder (packages/core/src/parts-manifest.ts, scripts/parts-manifest.ts); still needs the release.yml step, the public key and the downloader.
- Trips assistant step 1 (flight board in chat, ₪ first) done on main, unreleased; real-key check on the PC and remote still open.
- 5.12 r-20261204-51: light profile sends chat (local-model chats) to the small CPU model (setting `lightProfile.chatOnCpu`, default on; the pool keeps the chat/gate role loaded in game mode); unreleased, check on the PC in a game and in remote.
- 5.12 security/perf scan (since aea7ee7): fixed Windows device-name and link handling in the publish folder, one batch at a time, next-edit prompt labels; open: light-profile fall-through to a local big model, `model` choice and rate limit of /api/code/*; details in WORK_LIST "Security & performance scan 05.12".
- 5.12 night (chatui): sidebar drag rule shared in apps/web/src/list-order.ts (`reorderOver`, tested); WORK_LIST "Apple-style menus" and "Look" were already built, closed. Chat and UI has no code-only item left: Full design refresh (design board first), Train kinds (GPU), overlay "mouse near" (PC window).
- 6.12 security/perf scan (aea7ee7..75ea248): Companion state saved before a command runs + rate limit kept on disk, privacy scan on inbox research prompts, parts-manifest anti-rollback (`vetManifest`, `parts-floor.ts`; the downloader must call it), Google rotated refresh token stored; open: pin the elevated disk helper, phone-started admin tasks; details in WORK_LIST "Security & performance scan 06.12".
- 6.12 scan 2 (v0.6.574..0.6.579): fixed worktree-pool release resetting the user's checkout when a slot lost its `.git` (a108b18), Gemini batch claim/done/copy race (one read-change-write at a time); open for Roee: hub compression leaks body sizes to the hub (keep off for mixed secret+outside text), self-work.ts `reset --hard` in a worktree has no own-checkout check, batch_done does not check which copy claimed.
- 6.12 night (travel): flights by passengers and ages (`childAges`, Skyscanner/Kayak/Google links, Amadeus/Duffel, Travel page field, group price by seats); unreleased; design board needed for the flights form; left: multi-city, anywhere/nearby, alliances.
- 6.12 night (travel): stays also link to Airbnb, Agoda and Hotels.com (link-only, `moreStayLinks` in travel/stays.ts); unreleased; design board needed for the stays panel's site buttons; left: stays on a map.
- 6.12 night (travel): WORK_LIST "Private by design" and "Automation: a watch" were already built (T7, T4/T5/T9e), marked ✅; travel code-only leftovers: multi-city, anywhere/nearby, alliances, stays map (map has no research yet).
