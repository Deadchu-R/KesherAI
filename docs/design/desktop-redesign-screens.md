# Desktop redesign: Models, Chat, Task inbox, Settings

Preparation only. **No restyle until the desktop design boards are approved.** Paths are under `apps/web/src/` unless said otherwise. Sizes measured 2026-12-25 on origin/main (`pnpm -s build && pnpm measure:surfaces`).

## What the phone design (0.6.687) gives
The phone redesign is in `apps/android/www/` (plain HTML, `phone-shell.css`, `phone-home.js`, `phone-more.js`), not in `apps/web`. No component or class can be imported. Boards: `tools/design/scenarios/phone-redesign.json`.

- **Colors:** already the same tokens as `styles.css` (`--bg`, `--panel`, `--raised`, `--accent`...). The phone's status colors are hard-coded (`#8fe0a8`, `#f0b37e`); on the computer use `--good`, `--warn`, `--bad` (light theme needs them).
- **Patterns to copy:** card with a status stripe on the start side (good / warn / bad / idle; phone class `.hm-card`), status pill, one segmented bar, small grey group heading, settings row (name, value or chevron), radio row, a title and one state pill on top.
- **Web pieces to use:** `.card`, `.pill.good|warn|bad` (styles.css 125-134; `.pill.warn` is defined again at 225), `ui/Segmented`, `ui/ChipRow`, `ui/Rows` (`CardHead`, `StatusRow`, `SwitchRow`, `WarnBox`), `ui/StateViews`, `ui/LoadState`, `ui/Menu`, `ui/Select`. Missing: the stripe and the group heading. Add them once, in `styles.css`.
- **Not for the computer:** the four-item bottom bar. The computer keeps the sidebar.

## Shared rules for all four screens
Keyboard (combinations can be changed or turned off in Settings > Keyboard; `keyboard.ts`, `packages/shared/src/shortcuts.ts`):
- `Ctrl+K` search and commands (`CommandPalette.tsx`; arrows, Enter, Escape). The code editor keeps its own `Ctrl+K`.
- `Ctrl+\` close the chat's side panes.
- Global, from the desktop app: `Ctrl+Alt+K` text helper, `+L` screen lens, `+D` dictation, `+G` game helper (`Cmd+Alt+G` on Mac), `+Escape` stop computer control.
- Arrows, Home, End move between tabs in any `[role=tablist]` (reversed in Hebrew), and a swipe does the same (`ui/tabKeys.ts`). Keep `role="tablist"` / `role="tab"`.
- Menus: arrows, Home/End, Enter, letters, Escape (`ui/Menu.tsx`). Focus returns after dialogs (`ui/refocus.ts`).
- Controller (`gamepad.ts`) finds elements by `main`, `.composer`, `.box-bar .chip.mic`, `.send.stop`, `.sidebar a[href^='#/']`. Keep these classes.

Also: Hebrew and English, 390 px, and every page still works inside the chat (`docs/rules/web.md`). Guard test: `redesign-guard.test.ts`.

## 1. Task inbox
**Files:** `pages/TaskInboxPage.tsx` (1178 lines: list, `QueuePanel`, `AddTask`, `TaskPage`), `pages/` `Dispatcher`, `ReviewPane`, `StepTiers`, `ResearchTab`, `CodeTab`, `GeminiCodeTab`, `GeminiBatch`, `DesignsTab`, `AgentBoardStrip`, `OneListSync`, `TimeLeftCard`; `AssignPicker`, `AgentLabel`, `CategoryChip`, `SensitivityChip`, `ProviderUsage`, `QuestionBox`, `FailureViews`. CSS: `tinbox-*` in `styles.css`.

**Must survive**
- Top: inbox on, pause / resume, add task, refresh, state chips that link to settings and connections, quota lines and meters, "out of quota" move choices (local, OpenCode, Claude).
- Tabs: tasks, research, deep research, code, Gemini code, designs, providers, with counts and deep links (`?research`, `?deep`, `?code`, `?gcode`, `?design`, `?usage`, `/<id>`).
- Find: search (Enter opens the first, Escape clears), category, status, sensitivity and provider filters.
- Row: open, status pill link, run, queue / unqueue, stop, skip, release, allow / deny, approve, already built, copy for Claude, assign (only this one), pick model and effort (Antigravity, Codex), category, sensitivity, name and note.
- Before a run: run / skip / clear queue / deny; "ask before the next one" per executor; dispatcher bar, "why?", its chat; send a work-list item; add task (code or design fields).
- Task page: steps, approvals, review pane, undo run, reassign, failure reason.

**Order:** (1) row and status stripe (`task-status-tone.ts` already maps state to tone), (2) header as title + one state pill, (3) tabs, (4) folded filters, (5) task page, (6) other tabs.

**Note:** `pages/TaskInboxPage.render.test.ts` only checks that nothing throws, not that an action is still there.

## 2. Chat
**Files:** `pages/Conversation.tsx` (1602 lines) and `conversation.page.css`; home box in `App.tsx`; `ComposerBar`, `SlashMenu`, `AddMenu`, `ChatAttach`, `ChatBar`, `ModelMenu`, `Mic`, `chat/*`.

**Must survive**
- Message box: Enter sends (queues while it answers), Shift+Enter new line, **Alt+Enter steers**; `@` models, agents, members; `/compact /fork /model /new /status /goal /side` (`/btw`); slash list and `@` list keys (arrows, Enter, Tab, Escape); attach, drop files (desktop app), photo, voice, mic, context ring (compact), cache chip, plugin buttons, send / stop (asks what to do with the queue).
- Queue: edit (Enter saves, Escape cancels), send now, remove, Queue / Steer switch. Approval and gate cards (arrow keys reorder).
- Each message: edit and resend, versions, branch here, new chat with the analysis only, another answer, read aloud, sources, try again, investigate, report; run receipt (review, open live, undo); result actions and open in canvas.
- Header and panes: rename (Escape), undo, steps, browser, files, workspace, coach, context, blueprint, model team, persona group, plugin panes (which show: `ChatBar.tsx`), share, side chat, scheduled and background items, pane resize, close all, browser wide.
- States: jump to end, show older, stalled (retry / wait / investigate), resume, unarchive, starter prompts.
- Scrolling: ArrowUp, PageUp, Home, wheel up or a finger pull stop the auto-follow.

**Order:** (1) header and pane buttons, (2) message and its tools, (3) message box, (4) cards (steps, gates, receipts), (5) home box in `App.tsx` with the same box style, (6) side panes. One commit each.

## 3. Models
**Files:** `pages/Models.tsx` (659), `HubBrowser`, `ModelFolders`, `ModelKinds`, `ModelLoadSettings`, `ModelHarness`, `FitPreview`, `MoeTune`, `MoeCatalog`, `ComfySection`, `Estimate`, `TaskPicksCard`, `DebateCard`, `EffortCard`, `GpuCheck`, `settings/VisionModelsSection`.

**Must survive**
- Category tabs with sub-segments (chat, code, image, video, music, speech to text, text to speech, embedding, 3D, vision), tab remembered.
- Setup for me (with a level choice), skip, install / stop / update engine, load / unload, router card, load another beside it.
- Per file: load, benchmark, harness, fit preview, calibrate / stop, load settings, MoE tune line, rating and disk size, vision file download, delete.
- Hub search and download with a plan, extra folders (scan, move), image model use / download.

**Order:** (1) "loaded now" + free-space pill (the phone models board), (2) category bar, (3) file row as a card: one main action, the rest in a "..." `ui/Menu` (nothing removed), (4) start-here and hub cards.

## 4. Settings
**Files:** `pages/Settings.tsx` (170: the map of categories) and each section (`settings/*`, and `*Section.tsx` in `src/`). CSS: `settings-*` in `styles.css`.

**Must survive:** all 19 categories and every section in them (guard test), search over Hebrew and English words, `#/settings/<id>` links, the old `accessibility` link, "show the welcome again", the app-keys note when remote, keyboard rebinding (press keys, Escape cancels, Off, Reset, conflict warning), one section inside the chat panel.

**Order:** (1) category list and search, (2) the shared section card and row (most of the look), (3) sections that do not use them, one category per commit. Do not rewrite section logic.

## Size budgets (`surfaces-budget.test.ts`, never raised)
| Total | Now | Budget |
|---|---|---|
| First paint (KB gzip) | 308.6 | 401 |
| Chat page | 477.8 | 540 |
| Surface registry | 5.5 | 5.6 |

Little or no room (measured / budget, KB): `model` 5.0/5.0, `sound` and `video` 9.1/9.1, the four editors 3.0/3.0, `design-publish` 4.0/4.1, `page` 8.1/8.2, `connector-tools` 5.4/5.5, `lead-status` 1.0/1.1, `research-reader` 10.4/10.5, `step-permissions` 3.9/4.0. The budget file says CI runs on Windows; these numbers are from Linux.

- **Register no new surface**: 0.1 KB of registry room, about one entry.
- A new shared component or CSS file imported by a section that is also a surface (`StepPermissions`, `ConnectorTools`, `OwnNetwork`, `ComputerHelp`, `StuckStopRow`, `SitesRows`, `WatchNotifyTest`...) can be counted in every one of them. Prefer plain classes in `styles.css` (loaded at first paint) and no new JS wrapper.
- Settings search words and the in-chat page map feed `page`: add no words or entries there.
- Task inbox shares code with `provider-usage` (6.7/9.8), `dispatcher` (7.7/10.7), `task-review` (4.0/5.0), `who-waits` (1.5/2): more room, still measure.
- After each screen: `pnpm -s build && pnpm measure:surfaces && pnpm -s typecheck && pnpm -s test`.
