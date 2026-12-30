# Moving to a new Claude chat (Roee, 2026-11-20: about once every 1–2 weeks)

A long chat makes Claude re-read everything on every message. Everything needed lives in git and in Claude's memory,
so a new chat starts from a few small files.

## Standing rule: parts and cards (owner, 27.12)
**Rust parts carry their switch (owner, 30.12):** in every next part of the Rust move, the switch is built inside the part (off), not left to the end. This rule is for the Rust work only.

Every category, and every new one added to WORK_LIST, is split into parallel parts in [WORK_PARTS.md](WORK_PARTS.md) (same
change), so the number of agents can be chosen. Search first: built rows are listed apart, with where. No two parts of
a category write the same file at once. Who: C Claude only (security, keys, deleting, starting programs), G GhostCLI or
Codex, L local model (small, no risk), P the owner's computer or phone, O the owner.

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|

Every part gets a card `docs/parts/<category>-<part>.md`, at most 40 lines, written by the time it starts. Its agent
starts from the card without reading HANDOFF or WORK_LIST.

    # <category> <part>: <title>
    Base: <branch and sha>   Who: <C/G/L/P>   Hours: <guess>   Waits for: <part or ->
    Files: <path: exact line ranges or symbols, one line each; new files marked new>
    Do: <3-6 lines>
    Not in this part: <neighbours' files>
    Done means: <checks that can be run or seen>

- Agents check long-running builds or tests at least every 4 minutes (so the prompt cache does not expire).

## Standing rules added 11-14.12 (also in AGENT_BRIEF for every agent)
- Decisions update the WORK_LIST at once (Roee 21.12): every decision about priorities, order or scope is written into docs/WORK_LIST.md in the same turn, before the next step. If the category order changes, `TASK_CATEGORIES` (packages/shared/src/task-category.ts) changes with it. WORK_LIST and the task board are one list (see the 0a item "One list").
- Urgent fixes ship at once (Roee 21.12): an urgent fix is done right away, tested and released in its own build; it is not held for the next set. Install on the PC (connector `kesher_updates` now) only when the user says so.
- Always keep the order (Roee 21.12, "תמיד תמיד לדאוג לסדר"): every agent and every executor works in WORK_LIST priority order (0a, 0b, 16, then the rest; oldest first only inside a category). Check the order on every timer and fix any task running out of order at once.
- Status report = by categories (Roee 21.12: "כשאני מבקש דוח מצב זה דוח קטגוריות"): when Roee asks for a status report, give the WORK_LIST categories in order: which are closed (nothing open), which are waiting or partly built, what runs now and whether it follows the order. Source: `node tools/worklist-items.mjs --summary`; say how many items have no category.
- Open order (Roee 21.12): when the version with phone-providers3 (option A, `hub.sendProviders` switch, keys in the app's secure storage) is installed on Roee's PC, turn the switch ON there himself-free (connector or the PC's local settings API) and check his phone got the providers. Default stays off for everyone else. Roee confirmed this clearly; do not ask again.
- Timer rule (Roee 21.12): never end a turn idle while work remains. Before ending any turn, arm a timer (`send_later` or a scheduled task that wakes this session) so the session continues on its own; an agent that waits for helpers or a build sets the timer first.
- No pauses (Roee 21.12): work without pauses. While a build runs, keep writing code; the same while research or design runs. Work with the other providers connected to KesherAI (GhostCLI, OpenCode Go, Z.ai, Codex when there is quota, free Gemini for research, the local model only 23:00-08:00 and never during a game; never Antigravity; sensitive tasks only to Claude) the whole time, and keep them busy with small non-sensitive items.
- HARD RULE (Roee 21.12): a lead session never ends a turn idle. Before ending any turn (also right after a build) it must have a running agent or a next timer, and it picks the next WORK_LIST items itself (category order, up to 2 Claude agents at once, 2-3 items per agent in a row, release in sets every few hours). It never reports "nothing open" while WORK_LIST has open items. When there is nothing to do, it makes sure a task is in the queue (Roee 21.12): when the current category runs out it takes the next category's items, or breaks the latest research into tasks and queues them, so its queue is never empty.
- Design look (Roee 9.12): every screen follows docs/DESIGN_RULES.md (tokens, spacing, type, radii, states, RTL); Gemini's boards are the reference and the brief for a new board starts with "follow docs/DESIGN_RULES.md".
- Cloud tasks any hour; local-model work only 23:00-08:00 and no local model loaded from 08:00; a game always wins.
- Everything through the connector: a task added through it is started through it (see Connector rule).
- Antigravity starts clean inbox tasks by itself (Roee 26.12; rule in docs/INBOX.md); chat messages to it and sensitive or private tasks still need Roee's OK per run. Send work to GhostCLI (Roee 12.12) rather than waiting on a tap.
- Outside projects (Bootkeh, game launcher…) stay separate from KesherAI's code (Roee 12.12).
- Claude helper agents: at most 2 at once; other agents (providers) unlimited (Roee 11.12 evening).
- Every provider has a model picker and a reasoning-level choice, with an explicit cheap default (Roee 14.12: "עד עכשיו בנינו בצורה הזאת"). Never leave a provider on its own default model: on 14.12 Codex's empty model meant Codex's default, gpt-6.3-astra, and 24 runs used the ChatGPT Plus 5-hour window in about 2 hours. A new provider ships with both choices and a written cheap default in the same change; an existing one without them is a bug (WORK_LIST 12-MP lists them).
- The night plan follows WORK_LIST's category order and is packed (Roee 14.12: "תכנית הלילה היא השערה מושכלת שצריך להכניס בה כמה שיותר עבודה"): every open code item of an earlier category (0a, 0b, 0c, 2, 3, 5, 7, 8, 9…) goes in before a later one (10, 14, 16…), spread over every agent that is up (Codex on Sol, GhostCLI, the local model 23:00–08:00 for small tasks, Claude for sensitive ones). A provider that is out (Antigravity without Roee's OK, a spent plan) does not hold its tasks: they move to one that is up, by the privacy rules. Checks that need Roee are left out of the plan, not counted as work.
- Tools in the chat is a standing rule, not a closed category (Roee 14.12): every tool or setting added from now on is also reachable from the chat (a chat tool, `change_setting` key or chat surface), in the same change, next to the 28.11 rule that every page also works inside the chat. Missing ones go to WORK_LIST category 3.
- Every provider answers quick asks (Roee 14.12, "כל פרוביידר אמור לתמוך בפעולה כזאת"): `/v1/ask` and the connector's ask take `prefer: "<provider>"` for each one, same pattern as Codex (12-CQ): low reasoning (medium only with `think`), its own daily cap, its own line so it never blocks that provider's task work, and stopped while it is signed out or its limit is reached. A new provider gets this in the same change that adds it (quick-named.ts). Exceptions are written there with the reason (Antigravity: runs only inside its editor; the local engines go through prefer "local").

## Keep agents running (Roee, 23.12: "לא אמרנו שהם אמורים לרוץ בלי הפסקה?")
- The lead keeps cloud Claude agents running without a break, also while a release is built. When one ends, take its commits and start the next by WORK_LIST order at once.
- Never end a turn without a running agent or a next timer (send_later) that checks they run.
- One standing dispatcher agent works with KesherAI through the connector (Roee 23.12): it keeps each PC provider busy and fills the board from WORK_LIST when it empties; the lead starts a new one when it ends. Lead checks every 20 minutes; when code items run out, give review, test, research or design-board work.
- Spread the Claude weekly quota so it lasts until its reset (Friday noon) and is used; check kesher_quotas at each check.

## One night version (Roee, repeated 22.12)
- Between 23:00 and 08:00 (Israel) there is ONE consolidated version, close to the morning (from 07:00), with all the
  night's work. It holds for the lead session and for KesherAI's self-release (`releaseDue` in autonomy.ts). On the night
  21→22.12 three went out (0.6.674 by the lead at 00:52, 0.6.675 at 02:17 and 0.6.676 at 04:23 by the self-release).
  Only a fix Roee calls urgent ships in the night.

## Connector rule (Roee 14.12: "הכל צריך לפעול דרך המחבר")
- Every task added through the Claude connector (`kesher_add_task` / `_code` / `_research` / `_design`) is started through the connector right away (`kesher_task_action` run, or assign then run); never leave it waiting for Roee's Run on the PC.
- Why: on 13→14.12 the lead session stopped after 22:32 (likely cut off by the 0.6.637 auto-install around 00:00), so the night's Claude work never ran and nothing else started it. Two tasks answer that: r-20261214-07 night lead watchdog (checks every 2 h that the lead answers, wakes it if not) and r-20261214-08 (an update waits while the lead works and the lead resumes after the restart).

- Lead auto-resume ON (Roee 14.12 morning): `taskInbox.leadAutoResume` = true in the PC's config. A lead that does not come back within 10 min after a KesherAI restart is started again as a headless Claude Code run (2 h cap) in the task inbox's project with its plan (server/build-lead-session.ts). Check it is still true after the next install (0.6.637 does not know the key and may drop it on a settings save); set it again if gone.

## Lead chat from the connector (0a, 30.12)

- `kesher_lead_send` (message, optional `conversationId`) and `kesher_lead_read` (status + the last 24 hours of changes,
  optional `sinceId`) talk to the lead chat through the same desk as the page (`HubClient.leadChat`), so approvals,
  rate limits and the "Claude connector may read and run" switch are shared, never bypassed. They are on the local
  MCP server (`/mcp`, `packages/core/src/routes/mcp-server.ts`); the hub's connector is unchanged.
- Failures the connector hits are recorded in `docs/LEAD_GAPS.md` (what was asked, what failed) via `logGap`
  (`s.faults.add` in `mcp-server.ts`); a refused ask counts too.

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
- Releases: follow the "Release recipe" section below; then ONE message only (Roee 2026-12-07, replaces the three updates): when the version is available in the app, say the version number and what was added. At most two more per release, each only if it applies (Roee 2026-12-07): one message about a problem in the build, and one message about the check done during the build. No "building" message, no status/next-steps report, no per-agent or per-fix messages; failures that block him or decisions only he can make are the only other messages.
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

- 9.12 (branch next-i): Deep Research step 2 runs in a regular Gemini chat (DEEP_STEP2_RULE in the prompt, Copy-many and board hint); done research cards say "Submitted" with the task count; board DeepResearchSubmitted not rendered yet.
## UI check (08.12)
- `node scripts/ui-overflow-check.mjs [outDir]` (after the web build) opens this week's screens headless in Chrome (he/en x 390/1280), saves pictures and fails on overflow, clipping or a touch target under 40 px; run it after any screen change. `pnpm ui:check:all` runs it with ui-check.mjs and overflow-check.mjs (before every release; `release:check` reminds). Results: RESEARCH_LOG "2026-12-08 UI check". A real device check is still open for each item.

## How a category is worked (Roee 13.12)
1. Research: how competitors did it end to end (broad research → Gemini; code-dependent → Claude); results in RESEARCH_LOG.
2. Break into tasks in WORK_LIST, incl. the fastest/lightest language/runtime per part.
3. Design: every new screen/change goes into the design doc first (other models design, Claude reviews and publishes).
4. Build in category order, helper agents on items of the current category; everything works in the chat and in remote (phone).
5. Tests: only what changed while working; full suite before each build.
6. Release the finished category as one set, then the next; security + performance scan after every 5 releases.
7. Update COMPETITORS, HANDOFF and the task list.

## Work order (Roee 2026-12-05)
- Claude quota pace (Roee 23.12, 15:22: use it up by the night between Thu 24.12 and Fri 25.12, about 02:00 Israel): about 10 Claude agents at once, Claude Code on the PC included. Check kesher_quotas every ~2 h: above 1.15% of the week per hour, drop one; below 1.05%, add one. Watch the 5 h window. Prepare GhostCLI tasks ahead for after it runs out.
- TOP PRIORITY (Roee 23.12): Rust tasks (kesherd and the other crates) come before the category order and are spread over many agents, Claude and GhostCLI. See WORK_LIST "Order of work" and the split in docs/KESHERD.md.
- GhostCLI gets large tasks too, not only small ones (Roee 24.12, a standing rule). Only a task its sensitivity filter would refuse (words like keys, tokens, passwords) goes to another agent from the start.
- Rust library code may go to main whenever it is needed, without asking each time (Roee 23.12: "כן, להכניס" / "תמיד להכניס שצריך"). Library only: app wiring and releases stay as before.
- ALWAYS work by the category order in docs/WORK_LIST.md "Order of work by whole categories" (the one numbered list, same order as the task inbox's `TASK_CATEGORIES`); HANDOFF keeps no numbers of its own. Finish a category, release it as a set, then the next. Give every helper agent an item of the category in progress; do not spread agents over new requests unless Roee says so. Taking over a failed provider task: do it, but keep the category order for new picks.
- Don't waste time (Roee 2026-12-05, nights and long runs): always keep 4 helper agents busy; the moment one finishes, start the next item of the category in progress (by the category order) without waiting for a timer or for Roee; set the check timer only as a safety net; send each helper one item with the files, rules and report size it needs so it doesn't re-read the chat; Rust/native/CI-heavy items go on their own `night/<name>` branch (never main); one release per set (full suite alone first); when a category runs out of agent-doable items continue to the next one; keep the PC load light (the full suite runs alone, no parallel heavy jobs); items that only Roee can do are collected in the morning report instead of blocking the work.
- End every message to Roee with the time it was written, in his local time (Israel, `HH:MM`), on its own last line (Roee 2026-12-07, so he knows when it was written). Get it from the clock tool, never guess it.
- Never stop working (Roee 2026-12-07, overrides every "wait" or "quiet" reading): work ALL night and ALL day, nonstop, until Roee says otherwise in the chat. A "don't update me on small things" request only means fewer messages, never less work. Claude only runs when something wakes it (a message, a finished agent, a timer), so ALWAYS leave a next timer ("Work loop 45min": collect finished agents, full suite + release when worth it, start new agents, set the next timer) before ending a turn, and keep a queue of agent-doable items ready (gaps in "Known gaps", WORK_LIST by category, Backlog sections, design orders to Gemini, research orders) so the 4 helper agents never sit idle; when nothing is left that needs no device, order designs/research from Gemini and re-check the gaps list.
- Keep docs/COMPETITORS.md current (Roee 2026-12-05): whenever something new ships (at the end of each task and each release), update its tables, mark shipped items ✅ and keep "Next up" listing only what is truly missing; update the "Last checked" line. Never delete history.
- 08.12 Android plugin methods run on Capacitor's "CapacitorPlugins" thread, and any exception there ENDS THE APP (Bridge rethrows). Never touch the WebView there (use the main thread, see NotifyPlugin `onOwnPage`); catch and reject. Crash files: app files/crashes (3), shown in phone Settings › "Last error" with the JS breadcrumb (www/crash-note.js).
- 06.12 Windows CI: tests use `packages/core/src/test-util.ts` (`retry`/`rmRetry`/`waitFor`/`lf`), never fixed sleeps or bare temp `rm`; state files are swapped with `replaceFile` (retries EPERM), not a bare `rename`.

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

## Permissions Roee already gave (and limits)
- Push to main; release by `git push -qf origin HEAD:release` (never force-push main). Commit without asking.
- Use his Chrome / the built-in browser for his own accounts when he asks (Cloudflare, Google Cloud, claude.ai): no
  passwords, no purchases, he enters keys/tokens himself; close the tabs opened.
- Create/edit scheduled tasks on his Claude account for KesherAI (the hub's cloud task exists).
- KesherAI may push only agy/* and kesher-inbox. Antigravity without his Run tap only for an inbox task that is surely not sensitive or private (26.12, docs/INBOX.md), one task at a time,
  10 a day by default, Gemini's default model.
- Downloads only with his yes; permanent deletes only with his yes. Nothing in git may show his email, Windows user
  name or personal paths.

## Priority order (Roee, 2026-11-20)
1) Agents; 2) everything from a normal chat like Claude (auto tool choice: computer, browser, documents, code); 3) game-engine features that work without the engine open, offline and remotely; 4) the rest. Details: top of WORK_LIST.md.

## The full wish list
- docs/WORK_LIST.md (now / next / waiting on Roee) and docs/FUTURE_FEATURES.md (longer term).
- Future, not now (Roee 15.12: far but relevant, don't lose it): exact math tool in the chat (calculator + sandboxed Python/SymPy) and research of a small math model vs Qwen3.5-9B for step-by-step explanations; both are ⬜ in WORK_LIST "Backlog 17 – Far future".

## Writing tests that don't flake
Three releases failed one CI test each (Windows file import, racy queue test, Ubuntu random ciphertext). Rules; `pnpm test:flake-scan` (scripts/test-flake-scan.mjs) checks rules 1, 2 and 3.
1. Never `import(<absolute path>)`: use `import(pathToFileURL(file).href)` (Windows reads `C:\` as a URL scheme). A bare package name or a relative literal is fine; mark such a line `// flake-scan-ok: why`.
2. Never assert that random text (ciphertext, base64, hex, an id) does NOT include a literal under 8 characters: any 3-4 letters turn up by chance in a few hundred random characters. Decode the bytes and look for a whole sentence from the plain text, or check the structure (length, shape).
3. No fixed `setTimeout` wait followed by an assertion that something HAPPENED: use `waitFor(cond)` from packages/core/src/test-util.ts (other packages: a short polling loop). A fixed wait is fine only to show that something did NOT happen: mark it `// flake-scan-ok: absence` (the scan flags any statement-level sleep directly before an assert).
4. When a fast fake must not finish before the test reads state, hold it with a gate (a promise the test releases), as in design-proposals-resume.test.ts. Never rely on "the fake is slower than my read".
5. Order by clock or file time: set the time yourself (a fake `now`, `utimes`), never sleep to get a later one; stay away from the second or minute edge (use a fixed `Date`).
6. Paths: build expected paths with `join` / `resolve`, never a hand-written `/` or `\\`; compare case-sensitively only what you created; do not assume `/tmp` (use `tmpdir()`), and use `lf()` from test-util.ts for text read back from disk.
7. Run a changed test file 5 times (`for i in 1 2 3 4 5`) before committing; one red run in five is a flake, not luck.

## Core stays light (Roee 9.12)
No dependency is mandatory in the core: each loads only when its tool is used, and nothing heavy loads at app start.
- Heavy, feature-specific packages (`HEAVY` in scripts/scan-core-deps.mjs: docx, mammoth, sharp, tesseract.js, ts-fsrs, node-pty, ACP sdk, fflate) are listed under `optionalDependencies` of packages/core and are never imported at the top of a file. Use `lazyImport` (async) or `lazyRequire` (sync, CommonJS build) from packages/core/src/lazy-deps.ts; zip code imports from `fflate-lazy.ts`, the study scheduler from `fsrs-lazy.ts`. Types: `import type` is free.
- A missing package throws `MissingDependencyError` (code KESHER_DEP_MISSING, status 424, Hebrew `messageHe`, `installId` = the installable). The server answers 424 with `{error, errorHe, code, installId, pkg}` (setErrorHandler in server.ts); a tool error in the chat ends with `[offer_install:dep-…]`. Every page gets the calm one-tap card (`DepInstallCard`, shown by `DepMissingHost` in App.tsx on a 424, under the answer in the chat, and in Settings › Parts › Optional tools).
- One-tap install (lightcore2): `OPTIONAL_DEPS` (optional-deps.ts) gives each optional package an INSTALLABLES entry (`dep-docx`, `dep-sharp`, …, folder "deps"). `optional-deps-lock.ts` is GENERATED (`pnpm gen:optional-deps`, from pnpm-lock.yaml; run it after changing an optional dependency, optional-deps.test.ts fails when stale): each package's whole tarball closure with sha512 integrity, placement, os/cpu/libc and size. `dep-install.ts` downloads them through the app's downloads, checks the hash, unpacks into `<engines>/deps/<pkg>/node_modules`, writes `.kesher-dep.json` last; `lazyImport`/`lazyRequire` fall back to that folder (dep-store.ts). Nothing installs at app start. The agent package loads mammoth through `optionalImport` (the core hands in `lazyImport` via `setOptionalLoader`).
- Lean installer: `apps/desktop/electron-builder.config.cjs` adds `lean-excludes.json` (the packages only the optional ones need, 79 names) to `files`; CI passes `--config electron-builder.config.cjs`. Full installer: `KESHER_FULL_INSTALLER=1` (`pnpm --filter @kesher/desktop dist:full`); the app then finds the packages in its own node_modules and shows no card.
- Audit of the next batch: apps/web (37 deps) is bundled by Vite and already split (pages lazy, Monaco in its own chunk); dist is 60 MB, about 20 MB of it Monaco + its workers + Excalidraw + three + mermaid: candidate for a downloaded "code editor" part (not done, needs the editor to load its files from the PC). packages/plugin-sdk (zod only) and apps/android (Capacitor plugins, wllama) have nothing optional that is cheap to split; the Android bundle is native, so it is untouched.
- `pnpm scan:core-deps` fails on a new top-level import of a heavy package (a deliberate exception: `// core-deps-ok: why`); `pnpm scan:core-deps --measure` (after `pnpm build:packages`) prints the boot import time, the packages the boot really loads and each heavy package's own load time. Run it when adding a dependency; a new dependency goes in `optionalDependencies` unless the server cannot start without it (fastify, ws, zod, ignore).

## Release recipe
- Version in the six package.json files (root, apps/desktop, apps/web, packages/agent, packages/core, packages/companion); commit `0.6.NN: …`
  with the Desktop-he / Phone-he lines (AGENTS.md "Commits").
- In the clean clone, after the pull: `git remote remove origin` (21.12: something in the checks ran `git pull` there and the
  release took commits that were never checked); compare `git log -1` before and after the checks, and push exactly that commit.
- In a clean clone: pull --rebase → lint → `pnpm test:flake-scan` (must print "no flaky patterns found") → build → hub build:page → `pnpm ui:check:all` (needs the web build; Chrome via `CHROME_PATH` or /usr/bin/google-chrome) → full tests (NODE_OPTIONS=--max-old-space-size=4096)
  → bump all package.json → commit with the repo's configured git identity (name and GitHub nickname only; no email)
  → push main → `git push -qf origin HEAD:release`.
- `node tools/gen-repo-map.mjs --check` must pass (stale: `pnpm repo-map` and commit docs/REPO_MAP.md; CI runs it too).
- Every 5th release (with the security + performance scan): run `pnpm audit:checklist` and work through `docs/audits/audit-<version>.md` (6 points: security, sandbox, quota, 390 px, RTL, performance).
- Then send_later ~20 min to check `gh run list -b release` and /api/version → updates 2/3, 3/3.
- After the release is available: nothing to do by hand. KesherAI prepares itself (the drain: no new inbox task or agent routine starts),
  installs once the running work ends, and continues it after the restart; a running game never holds an update.
- Generated hub page JS (`apps/hub/public/js`, committed because the hub deploys `public/` as it is): after changing `apps/hub/page/*.ts` or a shared file it imports, run `pnpm --filter @kesher/hub build:page` and commit the output; CI fails otherwise (`pnpm check:hub-js`).

## State (update on each move)
- 30.12, night (lead branch `claude/loving-gates-opboam`, draft PR 561 only for CI, not merged): merged the task engine gaps and TR11 (switch and owner lock, off), KS-01..15 (settings and keys, switches off, `ready: false`) and UA-01..27 (libraries only, nothing wired). UA-28/29 not started: the ports have no real hosts yet. Nothing released or switched on. The 30.12 security read-through is done (settings, unattended agents, front checks) and its high and medium items are fixed; the app-side fixes need the next version. Low items are open (ask the lead session). Owner, 30.12 morning: the UA switches (UA-28/29, with the missing hosts) come before the next version; keep 10% of the Claude week. Open for ready: not tried on a real PC; engine gaps in docs/KESHERD.md "Not built"; the disk ledger id fix needs the next version.
- 29.12 19:40: **0.6.698 is released** (main = release = 4e64894b6, Roee: yes, hub page included): engine switch card (off), answer-length limit, three security fixes, privacy setting for published test samples (off; Roee turns it on), task-folder cleanup. Night: task engine + TR11 by 08:00 30.12, draft PR 561 for Windows checks only (not to be merged without Roee). Keep 10% of the Claude week.
- 25.12 12:20 Roee: release 0.6.688. It carries K10 step 3 again (reverted in 0.6.687 after a Windows CI hang; several Windows runs passed on this branch since). After the install: turn the work feeder on in Settings, and do the Codex window check below.
- 25.12 morning: merged last night's Codex and GhostCLI branches and the K51 ZIP reader. Left out: codex r-20261224-81 (chat lazy loading: the image surface goes to 39.8 KB, budget 10.7) and two GhostCLI test files (port_chat_reports.rs, port_folder_size.rs: their routes answer 503). Task r-20261225-24: the settings list now offers 100%; changing the stop from the connector is still to build.
- 24.12 evening, Roee: the next version waits for tomorrow (25.12); no release and no merge of PR 557 tonight. PR 557's CI passed on 95d740662, Windows included. To look at before the release: Codex branches codex/r-20261224-80-16 to 83-16 (a plan for the no-Electron trial, chat lazy loading, archive and media bank, timers), reported finished and not merged, code not reviewed.
- After the next version is installed: check on the PC (Windows) that a Codex task starts with no terminal window and ends as usual (KesherAI now starts the npm package's codex.exe itself, `findCodex`). Draft PR 557 runs CI for the next version; it is not to be merged without Roee.
- 24.12 evening: **0.6.687 is released and installed** (main = release; it lacks K10 step 3, reverted after a Windows CI hang, cause not found). The next version is on branch `claude/loving-gates-opboam`, not released: the Rust wave (kesherd stays off by default), one path guard for kesherd, crate licences, footprint fixes, work feeder (off by default; Roee approved turning it on on his PC only, after the install), WORK_LIST items, Codex and Claude Code PC tasks r-51..58. Before release: full checks, then Windows (CI runs only on main or a PR; only the GNU target was compiled), verify the queue-store saving on Windows with `hang-watchdog`, ask Roee. Open with Roee: category 16 "stays in the app" rows; phone messages typed while the PC is off (send later or only note); may the night self-check move a sensitive task to the local model.
- 21.12 midday: 0.6.669 = 0b monitors (default monitor, badge), 0c watch gate, `worktree_cleanup` chat tool, kesherd workspace/launcher/CI. Not in main yet (next set, on local branches): next-cats2, 16-kesherd4 (Electron starts kesherd, off by default), board-trio (approval double-tap returns the first decision; live steps on running rows), board-duo (Esc + yield-to-human; taint lattice model, not wired), board-sched (Gemini schedule cap helper, not wired), board-ui, board-ui2. Board tasks already built/obsolete to close once these ship: r-20261205-216 exists, r-20261203-13 (ONNX Runtime Web is not used).
- 21.12: 0.6.668 = the number match for risky approvals is off by default (`numberMatchAsk`, Settings > Phone turns it on; Roee 21.12: one press approves). A fingerprint check, in remote (phone) only and never on the PC, is the later task r-20261221-14.
- 21.12 morning: 0.6.667 = 0b take-over for computer control, kesherd first slice (docs/KESHERD.md, off), routing fix (no move to an off local model or a failing provider; Claude Code idle = nothing running). Old waiting Claude tasks from 1.12 (r-20261201-28..50 and others) now start at night when Claude Code is idle: close the obsolete ones. Seven code tasks (r-20261220-94..98, r-20261219-73, r-20261220-25) still sit on local.
- 20.12 night: 0.6.666 closes the 0a code (hang watchdog `taskInbox.hangMinutes`, `since` on `kesher_task`, phone router label + quota skip, no local model by day `engines.noDayLoads`, Batch API behind `taskInbox.batchApi` off by default, shapes unverified without a paid key). Phone test list: docs/TEST_CHECKLIST_0A.md. Tasks r-20261220-82 (session-file parser on real files) and -83 (CLI flags) wait for Claude Code on the PC: fold their branches in. Next: 0b remote control and Rust (kesherd), max 2 Claude agents, morning build before 08:00.
- 20.12 night (earlier): 0.6.664 (eighteen 0a helper branches) is released. 0.6.665 closes 0a: eight more branches (r-12 Antigravity slot, r-39 `since`, r-65 first assignment, r-73 tests, r-75 REPO_MAP check in CI, r-17/18/19 phone question router, r-20261218-37/-40, r-20261205-236 research + `planBatch`), details in the top 0a line of WORK_LIST. Check on the PC after the install: a phone question goes to a loaded CPU model or a provider (the answer label names why); an L task is no longer given to Antigravity; the next Claude Code task shows haiku at low effort when small. Cloud helper agents must `pnpm install --offline --frozen-lockfile --ignore-scripts` and `pnpm -s build:packages` in their worktree; CI also runs on Windows, so never compare raw paths (git prints `/`, temp dirs can be 8.3 short names: realpathSync.native + lower-case).
- 18.12 evening: 0.6.659 released, bug fixes only (Roee: "רק התיקונים לבאגים שאמרנו לפני הבילד"). Not tried in the real app yet; check each after the PC installs it.
  - r-20261218-58: Claude Code inbox runs ended "partial" after 10-15 minutes of real work because the task's check was a sentence (English or Hebrew), which KesherAI tried to run as a command and marked FAIL "not on the allowed command list". The "2 minutes" was Antigravity afterwards (out of quota, needs Run). Now a sentence check is prose (`isProseCheck`, task-inbox.ts): not run, not a failure, left to the report and the review; a part that starts with a program or script path is still a command. A partial Claude Code run stays on Claude Code and resumes from its -partial branch (`claudeKeeps`); a handoff never goes to a Run-gated executor (Antigravity); unfinished on two executors goes to the lead chat (`partialOnTwo`).
  - r-20261218-42: GhostCLI answers POST with a 307 to another ghostcli.cloud host and Node's fetch drops Authorization there. `fetchFollow` (providers sse.ts) follows redirects itself: the key goes on to the same origin, or on a 307/308 to a host of the same registered domain, never to another domain. A 401 marks the key refused (`keyRefusals`): GhostCLI stops taking tasks with a message; the health check is an authed call (not /v1/models); the relay probe still tries a refused key every 15 min and a good answer clears it. GhostCLI tasks that failed with 401 today go back to waiting at start and after a good probe (`requeueKeyRefused`). Check: one GhostCLI task finishes.
  - r-20261218-18: typing in the desktop window. Could not be reproduced live (the log of that hour was already rotated). Fix aimed at the known Electron-on-Windows focus loss: confirm, alert and prompt give the keyboard back, and a click into a field while the page has no keyboard focus heals it ("soft" refocus: only the page, no window blur, so the foreground never goes to another app). Also a connection's key always wins over an `Authorization` in its own headers. Check: type in Settings and the lead chat; if it still fails, the cause is elsewhere (look at what has focus: the agent overlay bubble is an always-on-top window).
  - r-20261218-57: every executor's line goes by category order (taps, urgent, then 0a, 0b, 0c, 1 … 17, then the dispatcher's rank, then the oldest; `lineOrder`, dispatch-order.ts); a title's leading number names the category. Waiting rows show their place and why (with the dispatcher on, its own reason). A task queued for Claude Code starts by itself when the current one ends.
  - Not in 0.6.659: r-20261218-37 (models at boot) and r-20261218-40 (connector 8 s stalls) were still running or waiting on GhostCLI.
  - Known test failures, the same on 0.6.658: heavy-jobs.test.ts "heavy jobs run one at a time…" and "the janitor sweeps a big temp tree…" (the background job ends with code 1). conversations.test.ts and google.test.ts can time out in a full run and pass alone.
- 15.12 (r-20261215-27, on main, not released): Codex is marked out only on the plan's real usage limit with the reset Codex named ("try again in …", "try again at 8:59 AM"); a 429, "too many requests" or a concurrency refusal, a limit with no reset named, and stderr log lines (`rate_limits` snapshots) no longer mark it out: only that task waits 10 min (`CODEX_HELD_MS`) and stays on Codex. The failover never moves a task to a provider whose last 3 runs of the day failed (`keepsFailing`, quota-failover.ts; GhostCLI from its relayLog): the task stays where it was put or goes to a healthy one. Codex already ran one task at a time (`codexRun`); the rest wait in its queue. Not seen live yet: check the next Codex "limit" note names Codex's own reset time.
- Night 14→15.12 plan (Roee 23:34: category order, packed; code only, no checks that need Roee). Agents: Codex on gpt-6.2-sol from 00:06 (13 small boards given, takes more from the queues by itself), GhostCLI (44% used at 23:30; 15 moved from Antigravity), the local model 23:00–08:00 (small queued tasks), Claude (this lead + ≤2 helpers) for sensitive tasks and chat paths. Antigravity is out: its clean tasks in 0b/7/9 moved to GhostCLI/Codex at 23:45; its sensitive ones stay for Claude.
  - 0a: model-load reason; closeWindow for local tasks now on a cloud executor (Claude).
  - 0b: r-20261214-29 pre-execution safety hooks (GhostCLI, L); connector kesher_approve Edit answer (Claude).
  - 0c: watch/BLE/ADB tasks are sensitive native work (Claude only): at most one tonight, the rest stay open.
  - 2: r-20261214-37 already built (marked); r-20261201-192 (Claude).
  - 3: 3-CX, 3-QA, 3-QL, 3-WT, 3-RS chat paths (Claude, tonight).
  - 5: r-20261214-07 watchdog (GhostCLI partial: review and finish), r-20261214-88 installer watchdog (local).
  - 7: r-62/67/69/70 (GhostCLI), r-58/59/60/61 (local), r-65/68 (Claude), r-63 (in Antigravity's run), relays 2/3 (Claude, later).
  - 8: r-20261205-49 extension sandbox supervisor (Claude, L).
  - 9: 26 design boards (GhostCLI/Codex), phone items r-07/15/22 (local); sensitive: relays 1/3 and 3/3, credential storage, trusted devices, -130 and three boards (Claude).
  - 10: r-20261204-68 Models board (GhostCLI), r-20261203-19 audit script (Claude).
  - Then 12, 13, 15, 14, 16, 17 by whatever is left.
- 14.12 evening: 0.6.650 released (quick answers: model and device per call, the daytime large-model switch with an end, connector `kesher_quick_large`, thinking off). Roee's PC runs 0.6.648; 0.6.650 installs when free.
- Quick answers (13.12, task r-20261213-13): connector tool `kesher_ask` (one prompt, one short answer, no task) for outside agents such as the Bootkeh test game's AI players; code in `packages/core/src/quick-ask.ts`, op `ask` in shared hub-connector.ts; docs in CLAUDE_CONNECTOR.md. Check after the PC updates: kesher_ask "Reply with the word READY" answers READY in under 20 s.
- Codex (ChatGPT Plus trial from 14.12, docs/CODEX_TRIAL.md): CLI installed and signed in on the PC, executor ON (20 a day, no heavy tasks); first comparison against Fable running.

**New rules 11.12 (also in Claude's memory):**
- Tasks may run at any hour (cloud agents, task inbox). Only local work that uses the PC's own compute (local models, self-work) is limited to 23:00-08:00, and a game always beats everything.
- Keep giving the providers (GhostCLI, OpenCode Go, Antigravity, Gemini) work all day; a morning report must be current (fresh counts, PC state) or not sent.
- Before sending any report, re-check the facts it states (PC online, counts, what is running).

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

## History (summary)
Moved to docs/HANDOFF_HISTORY.md (finished history and old states; add new history there, not here).

## PC goes off on 26.12 around 15:00 Israel time (maybe 1-2 weeks)
Before then: install 0.6.688; if Roee approves a release of the desktop design, have it out by about 12:00 so it can be installed and looked at; PC tasks push their branches to GitHub by about 14:00.
Waits for the PC after that: installs, memory and speed measurements, kesherd on real Windows (CI covers build and tests), faults that only show there.

0.6.688 is installed (25.12, seen 16:58 Israel). The work feeder is off until Roee ticks it in Settings > Task inbox (the connector cannot change settings). Still to see: a Codex task starting with no terminal window.

**Times (owner, 27.12):** when a cloud part ends, add one line to `docs/part-times.jsonl`: date, part, the estimate given before (hours), agent minutes from start to report (waiting included), and what held it up.
