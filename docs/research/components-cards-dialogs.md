# Cards, dialogs, checkboxes and selects: where screens draw their own

Read-only survey of `apps/web/src` (test files skipped). No code was changed. Counts come from ripgrep over the folder
at this commit (`310a5835b`). Counts are of lines or class tokens, not of distinct components, so treat them as
sizes, not exact totals.

## Shared pieces that exist today

| Piece | File | What it is |
| --- | --- | --- |
| `Card` (tone prop) | `ui/Look.tsx:16` | Renders a `div` with class `hm-card` plus the tone. It does **not** use `.card`. |
| `SectionHeading` | `ui/Look.tsx:25` | Small heading above a group of cards. |
| `LinkRow` | `ui/Look.tsx:34` | Button row with name and note. |
| `CardHead` | `ui/Rows.tsx:30` | Icon, title and state. Uses classes `card-head`, `card-head-title`, `card-head-icon`, `card-head-state`. |
| `StatusRow` | `ui/Rows.tsx:52` | Status line with icon, value, state word and one action. |
| `SwitchRow` | `ui/Rows.tsx:86` | Labelled on/off row built on a checkbox (`checked`, `onChange`, `hint`). |
| `WarnBox` | `ui/Rows.tsx:107` | Warning or bad-state box. |
| `EmptyState`, `LoadingRows`, `ErrorRetry` | `ui/StateViews.tsx:30, 46, 71` | Empty, loading and error states. |
| `ChipRow`, `Segmented`, `Menu`, `Select` | `ui/ChipRow.tsx:45`, `ui/Segmented.tsx:35`, `ui/Menu.tsx:54`, `ui/Select.tsx:68` | Chip choice, segmented control, menu, and select. |

Not yet in `ui/`: a shared Dialog and a shared Switch (another task is building them). Until they land, the
dialog and switch rows below have no target.

## 1. Cards

### 1a. The base `.card` rule

- `styles.css:125`: `border: 1px solid var(--border)`, `border-radius: var(--radius)`, `background: var(--panel)`,
  `padding: 18px`.
- `styles.css:737`: a second `.card` rule that sets only border colour, background and radius. It does not set
  padding or border width, so the two rules add up.
- `styles.css:5321`: a later rule sets the radius to `calc(14px * var(--r-scale, 1))`. Check its context before
  relying on it.

### 1b. Classes used as cards

Count is class-token occurrences in `class=` strings (`card` on its own is 507).

| Class | Uses (approx.) | Main files | Padding / radius / border vs `.card` | Shared component it becomes |
| --- | --- | --- | --- | --- |
| `card` | 507 | nearly every settings, page and surface file | the base rule | `Card` (see note) |
| `item-card` (+ `-text`, `-open`, `-icon`) | 37 (+32, 29, 25) | `BlueprintPanel.tsx` | not read | `Card` or a list row |
| `cr-card` | 18 | not traced | not read | `Card` |
| `fl-card` | 7 | flight and travel views | not read | `Card` |
| `store-card` (+ `-top`, `-name`) | 4 (+5, 5) | store and plugin pages | not read | `Card` |
| `pu-card` | 4 | `PluginUpdates*` | not read | `Card` |
| `status-card` (+ `-head`, `-title`, `-actions`) | 1 each | status surfaces | not read | `StatusRow` inside `Card` |
| `card-head` (raw) | 2 | not traced | same classes as `CardHead` | `CardHead` |
| `pm-card`, `persona-card`, `storage-card(s)`, `resume-card`, `moodle-card`, `media-card`, `travel-card`, `study-card` | 1–3 each | one file each | not read | `Card` |
| `hcards`, `hm-card` | 2, and the shared one | `Activity.tsx`; `ui/Look.tsx` | `hm-card` is the shared `Card` | `Card` |

Note: the shared `Card` writes `hm-card`, not `card`. Moving a `.card` screen onto `Card` changes the class, so
the look (border, padding, radius) may change too. Before moving, read the `hm-card` rule and compare it with
`styles.css:125`.

## 2. Dialogs (`role="dialog"`)

- About 76 lines contain `role="dialog"` in 70 files. Nine of those lines are CSS selectors in code, not
  elements: `gamepad.ts` (4), `page-hold.ts` (1), `ConsoleMode.tsx` (1), `GameHelper.tsx` (2), `TextHelper.tsx` (1).
  That leaves about 67 real elements.
- Kinds, from the class names (rough groups, read from the search output; not counted per group):
  - **Dialog** (centred card with `dialog card stack`): about 25, for example `ReportDialog.tsx:43`,
    `FixDialog.tsx:65`, `McpSection.tsx:246`, `ModelPicker.tsx:76`, `ShareDialog.tsx:60`, `StorageSection.tsx:85`.
  - **Sheet** (bottom or side sheet: `hsheet`, `fl-sheet`, `binst-sheet`, `me-sheet`, `games-sheet`): about 17,
    for example `BrowserInstances.tsx:129`, `FlightOffers.tsx:100`, `DrawChange.tsx:133`, `Helpers.tsx:608`.
  - **Popover** (small panel that opens from a button: `*-pop`, `bp-menu`, `ctx-pop`, `kmenu`, `team-pop`,
    `account-pop`): about 12, for example `AccountButton.tsx:91`, `ContextRing.tsx:56`, `ChatHeaderTools.tsx:29`,
    `ui/BarPopover.tsx:51`.
  - **Full screen or overlay** (`media-editor`, `media-full`, `shot-lightbox`, `voice-mode`, `welcome`, `rbrowser`,
    `annot`, `bank-view`): about 12, for example `MediaEditor.tsx:238`, `VoiceMode.tsx:417`, `Welcome.tsx:157`.
  - **Inline panel with the role** (`card` or `plan`, not floating): the rest, for example `HubBrowser.tsx:338`,
    `CodeEnvironment.tsx:155`, `Downloads.tsx:335`.
- Escape handling (checked on the element's own `onKeyDown` line only; a window-level handler may exist too):
  `CopySheet.tsx:27`, `FixDialog.tsx:65`, `ReportDialog.tsx:43`, `SidebarShortcuts.tsx:151`,
  `StorageSection.tsx:85, 318`, `chat/InstallOffer.tsx:120`, `pages/Dispatcher.tsx:133`. Others have none on the
  element; `gamepad.ts:338` handles Escape globally and skips when a `[role="dialog"]` is open.
- Focus: not checked per dialog. `aria-modal="true"` is set on most, but that does not trap focus. Only
  `Annotator`, `MediaEditor`, `SoundEditor` and `Dispatcher` set `tabIndex={-1}` or move focus in their code.
  A shared Dialog must do focus-in, focus-trap and restore, and Escape.

## 3. Raw checkboxes and raw selects

Counts are lines with the literal text `type="checkbox"` (299 lines in 144 files) and `<select` (144 lines in
78 files). Classification is from file names and the surrounding class, not from reading each one. Confirm each
file when its item is built.

### 3a. Checkboxes

- **Likely `SwitchRow`** (one labelled on/off setting): the `settings/` files, for example `NumberMatchToggle.tsx`,
  `StartupToggle.tsx`, `BlockHighRiskToggle.tsx`, `KeyboardSection.tsx`, `PermissionsSection.tsx`,
  `WebFilterSection.tsx`, `ControlSafetySection.tsx`, `PhoneSection.tsx` (3), `NotificationsSection.tsx` (9),
  `StudySection.tsx` (9).
- **Real check lists (stay as checkboxes)**: multi-select of items. For example `pages/Models.tsx` (7),
  `pages/MemoryPage.tsx` (5), `settings/ModelTeamSection.tsx` (5), `Mic.tsx` (2), and the day picker in
  `WeeklyScheduleEditor.tsx`. Check whether a `SwitchRow` with a list fits before keeping them.
- **Largest single file**: `settings/TaskInboxSection.tsx` (28 checkbox lines and 17 select lines). Read it when
  its item is built; it may be a list plus a few switches.

### 3b. Selects

- **Should become `Select`** (one value from a short list, in a settings row or toolbar): `settings/CodexCard.tsx`
  (5), `settings/QuickAskCard.tsx` (4), `settings/ModelTeamSection.tsx` (4), `settings/FastModelCard.tsx` (2),
  `settings/FreeCloudSection.tsx` (2), `settings/TravelSection.tsx`, `settings/VideoEncoderSection.tsx`,
  `DataDriveSection.tsx`, `CivitaiLoras.tsx`, `GpuSection.tsx`, `DiskManager.tsx` (2).
- **Stay raw or check first** (a long list, or a `<select>` that wraps a native behaviour): `ui/Select.tsx` itself
  (4, the shared one), `chat/ScheduledList.tsx` (3), `pages/SlidesPage.tsx` (4), `pages/StudyPage.tsx` (4).

## 4. Local helpers that repeat a shared one

| Local name | Where | Repeats | Note |
| --- | --- | --- | --- |
| `Card` | `FlightOffers.tsx:49` | `ui/Look.tsx` `Card` | Only local `Card`. Check that its look is the same before swapping. |
| `Sheet` | `FlightOffers.tsx:79` | dialog sheet (section 2) | Not a `Dialog`; a shared Dialog will replace it. |
| `EmptyStart` | `HomeLive.tsx:124` | `EmptyState` | Has its own layout choice; probably keep the content, use `EmptyState` for the frame. |
| `EmptyCanvas` | `pages/DesignCanvas.tsx:150` | `EmptyState` | Same. |
| `Toggle` | `SceneLive.tsx:113` | `SwitchRow` | Label and note map to `SwitchRow` `label` and `hint`. |
| `Row` | `HomeToday.tsx:73` | `Row` shapes (`StatusRow` or `LinkRow`) | Check the markup. |
| `Row` | `MoeCatalog.tsx:49` | `StatusRow` | Check the markup. |
| `Row` | `PhoneCategories.tsx:51` | `SwitchRow` (takes `onChange(on)`) | Likely a direct swap. |
| `Row` | `pages/LeadLive.tsx:14` | `LinkRow` or `StatusRow` | Check the markup. |
| `Row` | `ScenesPanel.tsx:66` | tree row, not shared | Keep. |
| `Row` | `pages/LogsSurface.tsx:73` | `StatusRow` | Check the markup. |
| `Row` | `SidebarEdit.tsx:68` | sortable row, not shared | Keep. |
| `Row` | `pages/TimeLeftCard.tsx:41` | `StatusRow` | Has a `pick` switch; check it. |
| `Row` | `WeeklyScheduleEditor.tsx:59` | editor row, not shared | Keep. |
| `Field` | `ScriptNodes.tsx:798` | form field (no shared `Field`) | Candidate for a shared field later. |
| `Field` | `pages/TravelPage.tsx:101` | form field (no shared `Field`) | Same. |

`EmptyState` is the shared name; no local `Empty...` repeats it except the two above.

## 5. Ten files where moving to shared pieces removes the most repeated code

Ranked by the count of card class, checkbox, select and dialog lines in the file (a size proxy, not a line count).
Read each file when its item is built.

| # | File | Card lines | Checkbox | Select | Why |
| --- | --- | --- | --- | --- | --- |
| 1 | `settings/TaskInboxSection.tsx` | 1 | 28 | 17 | Most checkbox and select lines in the app. |
| 2 | `pages/StudyPage.tsx` | 23 | 2 | 4 | Many card blocks. |
| 3 | `pages/ChatReportsPage.tsx` | 22 | — | — | Card blocks; check for `Card` and `StatusRow`. |
| 4 | `pages/TaskInboxPage.tsx` | 16 | 2 | 3 | Cards plus checkbox and select. |
| 5 | `pages/Models.tsx` | 8 | 7 | — | Cards and checkboxes. |
| 6 | `settings/NotificationsSection.tsx` | 6 | 9 | — | Switches for `SwitchRow`. |
| 7 | `pages/MemoryPage.tsx` | 6 | 5 | 3 | Cards plus checkbox and select. |
| 8 | `FlightsSurface.tsx` | 12 | 1 | 1 | Card blocks and a sheet. |
| 9 | `settings/StudySection.tsx` | 3 | 9 | 1 | Switches for `SwitchRow`. |
| 10 | `pages/HealthPage.tsx` | 13 | — | — | Card blocks. |

## How the counts were made

- Cards: `rg -o 'class(Name)?=…'` over `apps/web/src`, then tokens containing `card`, counted with `sort | uniq -c`.
- Dialogs: `rg 'role="dialog"'`, then the selector lines in `gamepad.ts`, `page-hold.ts`, `ConsoleMode.tsx`,
  `GameHelper.tsx` and `TextHelper.tsx` were taken out.
- Checkboxes: `rg -c 'type="checkbox"'`. Selects: `rg -c '<select[ >]'`.
- Local helpers: `rg '(function|const) (Row|Card|Field|Toggle|Sheet|Empty…)\b'`.

## Open

- Padding, radius and border of `item-card`, `hm-card` and the other card classes were not read; only `.card` was.
- Focus behaviour of each dialog was not run in a browser.
- Checkbox and select classifications in section 3 come from file names and classes, not from reading each file.
