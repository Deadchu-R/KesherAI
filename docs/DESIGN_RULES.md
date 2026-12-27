# Design rules (follow these when you build or change a screen)

Short, testable rules for the look of KesherAI. They sit on top of [DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md)
(behaviour, touch, accessibility) and are written down from the design boards Roee approved (9.12: "Gemini's boards are
far better than the earlier ones").

**Where these come from, honestly.** The boards Gemini returned are saved as HTML on Roee's PC
(`tools/design/incoming/`, not committed), so this file was derived from what is in the repo: the briefs Gemini drew them
from (`docs/design-prompts/01..21`, `tools/design/gemini-design-prompt.md`), the board scenarios they became
(`tools/design/scenarios/*.json`, the board ids below) and the tokens the app already has (`apps/web/src/styles.css`
`:root`). Git cannot tell the authors apart (every scenario commit is by the pipeline), so a board is "Gemini's" when a
brief names its id. Re-check the numbers against the live design site when the incoming HTML is reachable; where a board
differs from a number here, the board wins and this file is fixed.

Board pointers use the board id (find it with `grep -l '"id": "<id>"' tools/design/scenarios/*.json`).

## 1. Tokens (never hard-code a colour, size or radius that a token covers)
- Colours: `--bg` < `--panel` < `--panel-2` < `--raised` (layers get lighter as they rise; no pure black or white);
  text `--text`, `--text-2`, `--muted` (still 4.5:1); lines `--border`, `--border-strong`; one accent `--accent` with
  `--accent-soft` for a selected or active fill; status `--good`, `--warn`, `--bad`. Boards: ProcessorModelsInMemory,
  GamePausesLocal, UpdateInParts.
- Spacing scale (px): 4, 8, 12, 16, 24, 32 (`--sp-1`..`--sp-6`). Gaps inside a row 8; between rows of a list 8; inside a card
  12 to 16; between cards 12 (phone) and 16 (computer); page padding 14 (phone) and 24 to 34 (computer). The density
  switch (compact / roomy) only scales card and page padding. Boards: AppMemoryOpen, UpdateInParts, DownloadsRunning.
- Type scale (px): 11 (meta, chips), 12.5 (secondary lines), 14 (body in cards and lists), 15 (page body), 18 (card
  or section title), 22 (page title). Two weights only: 400 and 600. Numbers that change are `tabular-nums`. Boards:
  ProcessorModelsInMemory, TasksResearchTab, UpdateInParts. Tokens `--fs-1`..`--fs-6`.
- Radii: 6 (chips inside a row, inputs), 10 (`--radius-sm`: buttons, rows), 16 (`--radius`: cards, sheets),
  999 (pills and status chips). No other values for new work. Boards: GeminiBatchClaimChips, DownloadsStateFilter,
  ProcessorModelsInMemory. Tokens `--r-1`..`--r-pill`.
- Shadow only on things that float (menus, sheets, the agent bar): `--shadow-1` for menus, `--shadow-2` for dialogs.
  Cards are flat: a 1 px `--border`, no shadow, no glow. Boards: AgentOverlayMinimize, ComputersMenu.

## 2. Density and layout
- One idea per card, a title line (icon + 18 px title + one-line state on the end), a muted one-line explanation, the
  content, then actions at the end of the card. Boards: TaskInboxGeminiBatch, ProcessorModelsInMemory, SettingsGameDetection.
- Medium density: rows 44 px high on a phone, 36 px on a computer; at most 5 chips on a row before the rest folds into a
  "+N" chip that opens in place. Boards: DownloadsStateFilter, GeminiBatchClaimChips.
- Mobile 390 px: one column; a row stacks (name and value on top, detail below, its button on its own 44 px row);
  sheets rise from the bottom; page padding 14 px. Computer 1280 px: content column up to 960 px, lists may go
  two-column from 900 px; side panels 380 to 440 px. Show both sizes on every board, and the in-chat card or panel too.
  Boards: ProcessorModelsInMemory, UpdateInParts, ChatPageCardSettings.

## 3. Card and list patterns
- Setting card: title, one-line state, a switch with its text state ("off (default)" / "on"), explanation under it,
  the open fields (never collapsed), a hint line. Boards: SettingsGameDetection, SettingsLightProfile, WeekSchedSettings.
- Status row: icon + name, value on the end, a word for the state next to its colour, small muted detail line,
  action on the end (44 px). Boards: ProcessorModelsInMemory, CompanionStatus, AppMemoryOpen.
- List with filter: a chip row (counts in the chips, selected = `--accent-soft` + ring + check), a search box first when
  the list can pass 8 rows, a coloured stripe on the row's start edge that is also named in words. Boards:
  DownloadsStateFilter, TasksResearchTab, InboxStatusList.
- Chat card: same pattern as the page, shorter: title, state, the two or three facts, one primary action and
  "Open" for the page. The page and the card are one component (`mode`). Boards: ChatPageCardSettings, ChatPageCardLists,
  ChatHealthCard.
- Warning box: icon + sentence saying what, to what and what can be done, a danger button with its own aria label.
  Boards: ProcessorModelsInMemory (not owned), ServerLinkConfirm.
- Old and new: a redesign keeps the old board beside the new one (`"replaces"` in the scenario).

## 4. Empty, loading, busy, error, done (all drawn, each visible on the canvas)
- Empty: an icon, one calm sentence saying why it is empty and what to do, one button or 2 to 4 example chips. Never a
  blank card. Boards: AppMemoryClosed, TasksCodeEmpty, ChatAppUpdatesCardEmpty.
- Loading: a skeleton of the real rows (not a spinner alone) and a word saying what loads; after 10 s a number.
  Boards: AppMemoryLoading, ChatAppUpdatesCardLoading.
- Busy: the control shows "Stopping..." / "Installing..." in words, is disabled but keeps its size, a progress bar only
  when there is a real number. Boards: AppMemoryOpen, InboxTaskProgress.
- Error: what failed, why in one line, one button that fixes it (Retry). Boards: ChatAppUpdatesCardError, UpdateInstallFailed.
- Done: a quiet check and a word; it fades back to the normal row, no toast for what the user can see.

## 5. Icons and motion
- Line icons only (one stroke width, 1.5), 16 px in rows and chips, 20 px in titles, `currentColor`; no emoji in
  titles, labels or buttons. An icon never carries meaning alone: a word or aria-label goes with it.
- Motion: 120 to 200 ms ease-out for hover, press, open and close; nothing loops except a busy indicator; no parallax,
  no bounce, no glow. `prefers-reduced-motion` and the motion setting turn all of it off. Boards: AgentOverlayMinimize,
  ComputersMenu.

## 6. Hebrew and RTL
- Hebrew first, `dir="rtl"` at the root, English as the LTR twin of the same board at both sizes; logical properties only
  (`margin-inline-*`, `inset-inline-*`, `text-align: start`). Icons that point (arrows, back) mirror; icons that do not
  (check, play, clock) stay.
- Paths, versions, IDs, PIDs, sizes, times and model names are isolated LTR (`<bdi dir="ltr">`, mono for IDs).
- Short Hebrew labels beat translations of English ones; plural and gender forms are written out ("1 תהליכי..." is a bug).
  Boards: ProcessorModelsInMemory, DownloadsRunning, WeekSchedSettings (Hebrew and English side by side).

## 7. Avoid
- Orange or any glow behind the newest board; auto-zoom; a marker on top of a design; "tap to open" frames; hover-only
  states (draw hover and focus as small frames).
- Text leaving its box at 390 or 1280 px (long names wrap or truncate with the full text reachable);
  colour as the only status; emoji in titles; pure black or white; hard-coded hex values and one-off radii or sizes;
  shadows on flat cards; collapsed sections that hide the main fields; a chat message for what a button can do.

## 8. Learn from Apple, Claude and Antigravity (owner, 27.12; applies to R1-R4 and every later screen)
Where a design board differs, the board still wins.
- Symmetry: equal start and end padding in a card; equal heights in a row of buttons or cards.
- No text ever leaves its container: check 390 and 1280, he/en, with long names; side-by-side items stack and rows grow.
- One shared component per pattern, never a hand-made copy.
- Buttons: same action in the same place on every page; at most two prominent ones per view, the preferred differs by
  style not size; a destructive action is never primary; a slow one shows progress inside; on a computer no critical
  control only at the bottom edge of the window.
- Categories: most important at the top and leading side; group with space or a container; less at first, the rest opens
  in place; same order on phone and computer; finished work leaves the active list.
- Keep quota and usage, and agent output, visible: nothing buried in submenus or appearing only sometimes.
