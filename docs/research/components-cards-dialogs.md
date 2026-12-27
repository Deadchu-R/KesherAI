# Cards, dialogs, switches and selects: the map for moving to the shared pieces (U2)

Every hand-made card, `role="dialog"`, checkbox and `<select>` in `apps/web/src` (tests and `ui/` skipped), found by
parsing the TSX (TypeScript compiler) and reading the CSS. Line numbers are of the commit that added this file.
A class built only from a variable is not seen. Nothing was run in a browser: "same look" is read from the code.

| Kind | Found | Files | To move | Stays |
| --- | --- | --- | --- | --- |
| Cards | 652 | 314 | 643 | 9 list containers |
| Dialogs | 86 | 78 | 57 modal | 29 |
| Checkboxes | 279 | 139 | 226 switches | 53 |
| Selects | 139 | 76 | 138 | 1 |

## Rules for the six agents

Edit only the files of your group (and their tests). Do not edit `ui/` or `styles.css`: what you need is there.
An element that is both a modal dialog and a card (`dialog card`) moves once, as `Dialog bare` (it keeps `card`);
it is counted in both columns. Keep every class, `id`, `data-*`, `aria-*`, `ref` and handler; change the element, not the screen.

- **Card** (`ui/Look`): `<section className="card stack">` becomes `<Card as="section" variant="card" className="stack">`.
  A card with only its own class: `variant="bare"`. Never the default variant for an old card: it writes `hm-card`
  (radius 14*, padding 14px 16px, margin-bottom 12px, flex column, gap 8px), while `.card` has padding 18px, no margin
  and no flex, so the look would change. `tone` and `padded` are styled on `hm-card` only. `ref` passes through.
  `FlightOffers.tsx` has a local `Card`: rename it or import as `UiCard`.
- **Dialog** (`ui/Dialog`): the backdrop `div` and the box become one element:
  `<Dialog open bare as="form" title={name} onClose={onClose} backdropClassName="dialog-backdrop" className="dialog card stack" boxProps={{ onSubmit }}>`.
  Drop the box's `stopPropagation` unless an ancestor of the backdrop listens for clicks. New behaviour, on purpose:
  focus moves in and is trapped, Escape calls `onClose` (and no longer reaches `window` listeners), focus returns.
  A backdrop that did not close on a tap needs `closeOnBackdrop={false}`. On a phone, a sheet whose first control is an
  input and had no `autoFocus` needs `focusBox`, or the keyboard opens. A portal stays around the `Dialog`.
- **Switch** (`ui/Switch`): one labelled setting: `<Switch checked={v} onChange={(on) => ...} label={...} />`.
  **The look changes**: a state word ("on"/"off") beside the label, a 20 px box, a 44 px row, `role="switch"`. Use
  `hint` for the small line under it and `showState={false}` when the label already says the state. Do not pass the old
  `row` / `small` classes; a `label.x` CSS selector does not match the new wrapper `div`, so such a row stays raw.
- **Checkbox in a list** (inside `.map`, choosing items): stays a checkbox. There is no shared checkbox.
- **Select** (`ui/Select`): rename `<select>` to `<Select>`, keep the `<option>` children, and add the class
  `ksel-field` (container CSS that sized the native element now sizes it too). `onChange` gets only
  `{ target: { value } }`. **The look changes**: a pop-up button with its own menu instead of the native control.
- After your group: `pnpm -s typecheck`, the web tests, and a look at 390 and 1280 px in Hebrew and English.

## Shared pieces (already in `ui/`, ready for the six)

| Piece | What was added for this move |
| --- | --- |
| `Card` (`ui/Look.tsx`) | `as`, `variant` ("hm" default, "card", "bare"), `ref` |
| `Dialog` (`ui/Dialog.tsx`) | `bare`, `className`, `backdropClassName`, `as="form"`, `boxProps`, `focusBox`; `title` optional |
| `Switch` = `SwitchRow` (`ui/Rows.tsx`) | `className`, `showState`, `title`, `aria-label` |
| `Select` (`ui/Select.tsx`) | `data-*` attributes |
| CSS | each container rule for a `select` has a twin for `.ksel.ksel-field` (nothing used that class before) |

Also shared: `CardHead`, `StatusRow`, `WarnBox` (`ui/Rows.tsx`), `LinkRow`, `SectionHeading` (`ui/Look.tsx`),
`EmptyState`, `LoadingRows`, `ErrorRetry` (`ui/StateViews.tsx`), `Segmented`, `ChipRow`, `Menu`, `BarPopover`.

## Cards by class

"14*" is `14px * var(--r-scale)`. The base `.card`: `styles.css` gives a 1px border, panel background and padding
18px; a later rule sets the radius to 14*; `.card.has-head` and `.card.approval` adjust it. All keep working,
because `variant="card"` writes the same class. Moving any class to the default `hm` variant instead would change
its look (see Card above).

| Class | Uses | File (first) | padding / radius / border / gap (own rule) | Move as | Look on that move |
| --- | --- | --- | --- | --- | --- |
| `card` | 541 | everywhere | 18px / 14* / 1px border / - | `variant="card"` | same |
| `item-card` | 37 | `BlueprintPanel.tsx` | sp-2 sp-3 / 12px* / 1px solid border-strong / 10px | `variant="bare"`, keep the class | same |
| `cr-card` | 19 | `pages/ChatReportsPage.tsx` | 20px 22px / 24px / 1px solid border / - | `variant="bare"`, keep the class | same |
| `fl-card` | 7 | `FlightsSurface.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `store-card` | 5 | `pages/Community.tsx` | sp-4 / r-3 / 1px solid border / 10px | `variant="bare"`, keep the class | same |
| `pu-card` | 4 | `PluginUpdatesCard.tsx` | sp-3 / 12px* / 1px solid border-strong / sp-2 | `variant="bare"`, keep the class | same |
| `error-card` | 3 | `PageBoundary.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `persona-card` | 3 | `pages/PersonasPage.tsx` | - / - / - / 6px | `variant="card"`, keep the class | same |
| `pm-card` | 3 | `PlaceMap.tsx` | sp-3 / radius-sm / 1px solid border / sp-2 | `variant="bare"`, keep the class | same |
| `dep-card` | 2 | `DepInstallCard.tsx` | 10px sp-3 / r-2 / 1px solid border / 6px | `variant="bare"`, keep the class | same |
| `gdesign-card` | 2 | `pages/DesignsTab.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `guard-cards` | 2 | `GuardSection.tsx` | 0 / - / - / sp-2 | keep (a list of cards, not a card) | - |
| `hcard` | 2 | `Helpers.tsx` | 10px sp-3 / 12px / 1px solid border / 6px | `variant="bare"`, keep the class | same |
| `hcards` | 2 | `Activity.tsx` | - / - / - / sp-2 | keep (a list of cards, not a card) | - |
| `lead-card` | 2 | `pages/LeadLive.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `lead-cards` | 2 | `pages/LeadLive.tsx` | none of its own (parent or descendant rules only) | keep (a list of cards, not a card) | - |
| `mcp-signin-card` | 2 | `chat/McpSignInCard.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `media-card` | 2 | `MediaSurface.tsx` | - / - / - / sp-2 | `variant="bare"`, keep the class | same |
| `moodle-card` | 2 | `MoodleCard.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `plan-card` | 2 | `PlanCard.tsx` | 14px sp-4 / 14px* / 1px solid color-mix(in srgb, accent 45%, tra / 10px | `variant="bare"`, keep the class | same |
| `resume-card` | 2 | `pages/Conversation.tsx` | 10px 14px / - / accent / 10px | `variant="card"`, keep the class | same |
| `status-card` | 2 | `MyScreenSurface.tsx` | - / - / - / 6px | `variant="card"`, keep the class | same |
| `storage-card` | 2 | `StorageSection.tsx` | 10px sp-3 / - / - / sp-1 | `variant="bare"`, keep the class | same |
| `storage-cards` | 2 | `StorageSection.tsx` | - / - / - / sp-2 | keep (a list of cards, not a card) | - |
| `tb-card` | 2 | `TravelBest.tsx` | sp-3 / 12px / 1px solid border / 6px | `variant="bare"`, keep the class | same |
| `tool-card` | 2 | `Activity.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `agent-board-card` | 1 | `pages/AgentBoardStrip.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `audio-card` | 1 | `Activity.tsx` | - / - / - / 10px | `variant="bare"`, keep the class | same |
| `bank-card` | 1 | `pages/BankPage.tsx` | - / 12px / 1px solid border / - | `variant="bare"`, keep the class | same |
| `blueprint-card` | 1 | `BlueprintPanel.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `cc-card` | 1 | `ControlApproval.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `checkpoints-card` | 1 | `CheckpointsSection.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `civitai-card` | 1 | `CivitaiLoras.tsx` | 10px / 12px* / 1px solid border / 10px | `variant="bare"`, keep the class | same |
| `claude-card` | 1 | `ClaudeCodeCard.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `code-card` | 1 | `CodePanel.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `companion-card` | 1 | `pages/CompanionPage.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `compat-card` | 1 | `ConnectorCompat.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `connector-tools-card` | 1 | `ConnectorTools.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `control-card` | 1 | `ControlSurface.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `cooldown-card` | 1 | `CooldownHandoff.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `ct-card` | 1 | `ControlTaskCard.tsx` | 10px sp-3 / 12px / 1px solid border) / sp-2 | `variant="bare"`, keep the class | same |
| `data-drive-card` | 1 | `DataDriveSection.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `dpub-card` | 1 | `pages/DesignPublishFolder.tsx` | - / - / - / - | `variant="bare"`, keep the class | same |
| `ea-card` | 1 | `EngineAgentCard.tsx` | - / - / - / 6px | `variant="bare"`, keep the class | same |
| `file-card` | 1 | `Activity.tsx` | sp-3 14px / - / color-mix(in srgb, accent 40%, border) / sp-3 | `variant="card"`, keep the class | same |
| `fo-card` | 1 | `FlightOffers.tsx` | sp-3 / 14px / 1px solid border / sp-2 | `variant="bare"`, keep the class | same |
| `free-card` | 1 | `settings/FreeCloudSection.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `ft-card` | 1 | `FanoutTrace.tsx` | - / - / - / 6px | `variant="bare"`, keep the class | same |
| `games-card` | 1 | `pages/GamesPage.tsx` | - / - / - / sp-2 | `variant="card"`, keep the class | same |
| `gbatch-card` | 1 | `pages/GeminiBatch.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `gh-card` | 1 | `GitHubCard.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `health-chat-card` | 1 | `HealthChatCard.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `hub-card` | 1 | `ComputerHub.tsx` | - / - / - / sp-1 | `variant="bare"`, keep the class | same |
| `image-card` | 1 | `ImagePanel.tsx` | - / - / - / 6px | `variant="bare"`, keep the class | same |
| `lead-surface-card` | 1 | `pages/LeadSurface.tsx` | - / - / - / sp-2 | `variant="bare"`, keep the class | same |
| `lens-card` | 1 | `pages/LensPage.tsx` | 10px sp-3 / - / - / sp-2 | `variant="card"`, keep the class | same |
| `lib-card` | 1 | `pages/Libraries.tsx` | - / - / - / 6px | `variant="card"`, keep the class | same |
| `md-link-card` | 1 | `RichText.tsx` | 10px sp-3 / 12px* / 1px solid border / 10px | `variant="bare"`, keep the class | same |
| `meeting-card` | 1 | `pages/Day.tsx` | sp-3 14px / 12px* / 1px solid border / 6px | `variant="bare"`, keep the class | same |
| `model-card` | 1 | `ModelPanel.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `page-tab-card` | 1 | `PageTabs.tsx` | 0 / - / - / - | `variant="card"`, keep the class | same |
| `page-tabs-cards` | 1 | `PageTabs.tsx` | - / - / - / 10px | keep (a list of cards, not a card) | - |
| `phone-categories-card` | 1 | `PhoneCategories.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `plugin-item-card` | 1 | `chat/PluginSurface.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `processor-card` | 1 | `ProcessorCard.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `remote-card` | 1 | `RemoteSurface.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `research-agents-card` | 1 | `pages/ResearchAgents.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `router-card` | 1 | `settings/AutoModelSection.tsx` | 10px / r-2 / 1px solid border / sp-1 | `variant="bare"`, keep the class | same |
| `sandbox-card` | 1 | `PluginSandbox.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `scenes-card` | 1 | `ScenesPanel.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `sd-card` | 1 | `SceneDiffCard.tsx` | - / - / - / sp-2 | `variant="bare"`, keep the class | same |
| `source-card` | 1 | `SourcesPanel.tsx` | 7px 9px / 8px / 1px solid border / - | `variant="bare"`, keep the class | same |
| `standin-card` | 1 | `StandInScenes.tsx` | - / - / - / sp-1 | `variant="bare"`, keep the class | same |
| `study-card` | 1 | `pages/StudyPage.tsx` | sp-5 / - / - / sp-4 | `variant="card"`, keep the class | same |
| `surface-open-card` | 1 | `chat/surface-ui.tsx` | - / - / - / 10px | `variant="bare"`, keep the class | same |
| `todo-card` | 1 | `chat/TodoCard.tsx` | 10px 14px / - / - / sp-2 | `variant="card"`, keep the class | same |
| `travel-card` | 1 | `ChatCards.tsx` | - / - / - / 6px | `variant="bare"`, keep the class | same |
| `ts-card` | 1 | `TravelSaved.tsx` | sp-3 / 14px / 1px solid border / 6px | `variant="bare"`, keep the class | same |
| `updates-card` | 1 | `PluginUpdates.tsx` | none of its own (parent or descendant rules only) | `variant="bare"`, keep the class | same |
| `usage-log-card` | 1 | `UsageLogCard.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `watch-notify-test-card` | 1 | `WatchNotifyTest.tsx` | none, `.card` styles it | `variant="card"`, keep the class | same |
| `welcome-card` | 1 | `Welcome.tsx` | - / 22px* / 1px solid border-strong) / - | `variant="bare"`, keep the class | same |
| `word-confirm-card` | 1 | `WordPanel.tsx` | sp-4 / radius / 1px solid border / - | `variant="bare"`, keep the class | same |

## Dialogs

| Element | Box classes | Backdrop classes | Do |
| --- | --- | --- | --- |
| `AccountButton.tsx:92` | `account-pop` | - | not modal (popover or panel): keep |
| `Annotator.tsx:196` | `annot` | - | `bare`; no backdrop |
| `AppBar.tsx:187` | `dialog card side-edit-dialog` | `dialog-backdrop side-edit-backdrop` | `Dialog bare` |
| `BlueprintCanvas.tsx:1179` | `bp-menu bp-wire-menu` | - | not modal (popover or panel): keep |
| `BlueprintCanvas.tsx:1313` | `bp-menu` | - | not modal (popover or panel): keep |
| `BrowserInstances.tsx:129` | `binst-sheet` | `binst-backdrop` | `Dialog bare` |
| `BrowserInstances.tsx:210` | `binst-sheet` | `binst-backdrop` | `Dialog bare` |
| `ClaudeExtensions.tsx:309` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `ClaudeExtensions.tsx:358` | `dialog card stack claude-adds` | `dialog-backdrop` | `Dialog bare` |
| `CodeAiBubble.tsx:59` | `ue-bubble code-ai` | - | not modal (popover or panel): keep |
| `CodeEnvironment.tsx:156` | `card stack env-editor` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `CommandPalette.tsx:200` | `palette card` | `palette-back` | `Dialog bare` |
| `ComputerHub.tsx:217` | `hub-pop` | - | not modal (popover or panel): keep |
| `ComputersMenu.tsx:128` | `dialog card stack pcs-dialog` | `dialog-backdrop` | `Dialog bare` |
| `CopySheet.tsx:28` | `dialog card stack` | `dialog-backdrop on-top` | `Dialog bare` |
| `DiskManager.tsx:344` | `health-item warn stack` | - | not modal (popover or panel): keep |
| `DiskWinTools.tsx:74` | `health-item warn stack` | - | not modal (popover or panel): keep |
| `Downloads.tsx:336` | `dl-panel card` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `DrawChange.tsx:110` | `hsheet draw-change` | `hsheet-wrap` | `Dialog bare` |
| `DrawChange.tsx:134` | `hsheet draw-change stack` | `hsheet-wrap` | `Dialog bare` |
| `FixDialog.tsx:66` | `dialog card stack fix-dialog` | `dialog-backdrop on-top` | `Dialog bare` |
| `FlightOffers.tsx:102` | `fl-sheet` | `fl-sheet-bg` | `Dialog bare` |
| `FlightsSurface.tsx:287` | `fl-sheet` | `fl-sheet-bg` | `Dialog bare` |
| `Fullscreen.tsx:41` | `fs-box` | - | keep: it stays mounted with `hidden`; `Dialog` renders nothing when closed |
| `Helpers.tsx:609` | `hsheet` | `hsheet-wrap` | `Dialog bare` |
| `HubBrowser.tsx:339` | `plan card stack` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `McpSection.tsx:247` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `McpSection.tsx:388` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `MediaEditor.tsx:238` | `media-editor` | - | `bare` + `boxProps.onKeyDown`; no backdrop |
| `MediaExport.tsx:117` | `me-sheet me-export-sheet` | - | not modal (popover or panel): keep |
| `MediaView.tsx:95` | `media-full` | `media-view $kind` | `Dialog bare` |
| `MeetingRecorder.tsx:144` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `Mic.tsx:196` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `ModelHarness.tsx:48` | `dialog card stack harness-dialog` | `dialog-backdrop` | `Dialog bare` |
| `ModelLoadSettings.tsx:114` | `dialog card stack load-settings` | `dialog-backdrop` | `Dialog bare` |
| `ModelPicker.tsx:76` | `dialog card` | `dialog-backdrop` | `Dialog bare` |
| `MultiCity.tsx:35` | `fl-sheet` | `fl-sheet-bg` | `Dialog bare` |
| `PadHints.tsx:105` | `console-offer` | - | not modal (popover or panel): keep |
| `PageTabs.tsx:212` | `dialog card page-tabs-grid` | `dialog-backdrop` | `Dialog bare` |
| `PairPrompt.tsx:39` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `PlanCard.tsx:164` | `hsheet` | `hsheet-wrap` | `Dialog bare` |
| `PluginMicBar.tsx:121` | `plugin-mic-bar` | - | not modal (popover or panel): keep |
| `ProjectShare.tsx:76` | `dialog card stack project-share` | `dialog-backdrop` | `Dialog bare` |
| `Reconnect.tsx:81` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `RemoteBrowserView.tsx:258` | `rbrowser` | - | `bare`; Escape must go to the remote page: `preventDefault` in `boxProps.onKeyDown` |
| `ReportDialog.tsx:44` | `dialog card stack report-dialog` | `dialog-backdrop on-top` | `Dialog bare` |
| `RunReceipt.tsx:110` | `dialog card run-review` | `dialog-backdrop` | `Dialog bare` |
| `SaveToCourse.tsx:80` | `dialog card save-course` | `dialog-backdrop` | `Dialog bare` |
| `Sidebar.tsx:69` | `dialog card` | `dialog-backdrop` | `Dialog bare` |
| `SidebarShortcuts.tsx:152` | `dialog card stack shortcut-form` | `dialog-backdrop on-top` | `Dialog bare` |
| `SoundEditor.tsx:168` | `media-editor` | - | `bare` + `boxProps.onKeyDown`; no backdrop |
| `StorageSection.tsx:86` | `dialog card stack storage-dialog` | `dialog-backdrop on-top` | `Dialog bare` |
| `StorageSection.tsx:319` | `dialog card stack storage-dialog` | `dialog-backdrop on-top` | `Dialog bare` |
| `TravelFull.tsx:153` | `fl-sheet` | `fl-sheet-bg` | `Dialog bare` |
| `UpdateWaitList.tsx:145` | `update-wait-choice card stack` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `VoiceMode.tsx:418` | `voice-mode` | - | `bare`; no backdrop |
| `Welcome.tsx:158` | `welcome` | - | `bare`; `onClose` does nothing (Escape must not skip the welcome) |
| `WordPanel.tsx:129` | `word-confirm` | - | `Dialog bare` |
| `chat/Attachments.tsx:58` | `dialog card attach-preview` | `dialog-backdrop` | `Dialog bare` |
| `chat/ChatHeaderTools.tsx:30` | `team-pop` | - | not modal (popover or panel): keep |
| `chat/ChatHeaderTools.tsx:74` | `team-pop` | - | not modal (popover or panel): keep |
| `chat/ContextRing.tsx:57` | `ctx-pop kmenu` | - | not modal (popover or panel): keep |
| `chat/InstallOffer.tsx:121` | `dialog card stack install-dialog` | `dialog-backdrop on-top` | `Dialog bare` |
| `chat/ShareDialog.tsx:61` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `chat/ShotView.tsx:65` | `shot-lightbox` | - | `Dialog bare` |
| `engine/ConvertWithAI.tsx:69` | `convert-ai` | - | not modal (popover or panel): keep |
| `engine/GameCheckpoints.tsx:102` | `hsheet games-sheet` | `hsheet-wrap` | `Dialog bare` |
| `engine/GameSearch.tsx:64` | `hsheet games-sheet games-search` | `hsheet-wrap` | `Dialog bare` |
| `ide/NextEditSheet.tsx:55` | `next-edit-sheet` | - | not modal (popover or panel): keep |
| `pages/AvatarCamera.tsx:108` | `card study-avatar-warn` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `pages/BankPage.tsx:286` | `bank-view` | `bank` | `Dialog bare` |
| `pages/Community.tsx:181` | `dialog card store-confirm` | `dialog-backdrop` | `Dialog bare` |
| `pages/Conversation.tsx:929` | `dialog card stack` | `dialog-backdrop` | `Dialog bare` |
| `pages/DesignPage.tsx:182` | `dialog card design-view` | `dialog-backdrop design-view-backdrop` | `Dialog bare` |
| `pages/DesignsTab.tsx:86` | `fl-sheet dtab-sheet` | `fl-sheet-bg` | `Dialog bare` |
| `pages/Dispatcher.tsx:134` | `card stack tinbox-why` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `pages/Dispatcher.tsx:262` | `card stack tinbox-chat` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `pages/GamesPage.tsx:271` | `hsheet games-sheet` | `hsheet-wrap` | `Dialog bare` |
| `pages/LibraryStore.tsx:140` | `dialog card store-confirm` | `dialog-backdrop` | `Dialog bare` |
| `pages/MiniAppsPage.tsx:119` | `card` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `pages/NodesPage.tsx:269` | `nodes-offer card stack` | - | not modal: keep `role="dialog"`, move the frame to `Card` |
| `pages/PluginStore.tsx:160` | `pl-preview` | - | not modal (popover or panel): keep |
| `pages/Plugins.tsx:132` | `pl-preview` | - | not modal (popover or panel): keep |
| `pages/UnrealPage.tsx:539` | `ue-bubble` | - | not modal (popover or panel): keep |
| `privacy.tsx:122` | `dialog card privacy-hit` | `dialog-backdrop on-top` | `Dialog bare` |
| `settings/ModelJobsSection.tsx:149` | `card stack` | - | not modal: keep `role="dialog"`, move the frame to `Card` |

## Checkboxes and selects that stay native

- Native checkbox needed (`style`, `hidden`, `ref`, click or default handling): `AppearanceSection.tsx:299`, `AppearanceSection.tsx:314`, `ConnectorTools.tsx:78`, `ConnectorTools.tsx:88`, `StudyPalace.tsx:64`, `settings/StudySection.tsx:67`.
- List rows (inside `.map`): `BlueprintPanel.tsx` 1, `BusinessSection.tsx` 1, `ChatBar.tsx` 2, `ClaudeExtensions.tsx` 2, `DiskManager.tsx` 1, `DiskWinTools.tsx` 1, `Entities.tsx` 1, `FixDialog.tsx` 1, `GpuSection.tsx` 1, `ImportChats.tsx` 2, `McpSection.tsx` 3, `PlacesTab.tsx` 1, `ReportDialog.tsx` 1, `Routines.tsx` 1, `SlashMenu.tsx` 1, `StorageSection.tsx` 2, `StudyExamEve.tsx` 1, `StudyGrades.tsx` 2, `StudyPlans.tsx` 1, `StudyTogether.tsx` 1, `Welcome.tsx` 1, `chat/ChatHeaderTools.tsx` 1, `engine/NightBuilds.tsx` 3, `pages/ClaudeImport.tsx` 2, `pages/Day.tsx` 1, `pages/GeminiBatch.tsx` 1, `pages/Images.tsx` 1, `pages/MemoryPage.tsx` 1, `pages/Models.tsx` 1, `pages/PartsPage.tsx` 1, `pages/PersonasPage.tsx` 1, `pages/PipelinesPage.tsx` 1, `pages/Plugins.tsx` 1, `pages/ResearchTab.tsx` 1, `pages/TaskInboxPage.tsx` 1, `pages/TrainingPage.tsx` 1, `settings/HelpersSection.tsx` 1.
  A list of independent settings drawn with `.map` may move to `Switch`; read it first.
- Native select needed: `DrawChange.tsx:147`.

## Local helpers that repeat a shared one

`Card` (`FlightOffers.tsx`) and `Toggle` (`SceneLive.tsx`) map to `Card` and `Switch`; `Sheet` (`FlightOffers.tsx`) to
`Dialog bare`; `Row` in `PhoneCategories.tsx` to `Switch`; `EmptyStart` (`HomeLive.tsx`) and `EmptyCanvas`
(`pages/DesignCanvas.tsx`) may use `EmptyState` for the frame. Other local `Row`/`Field` helpers are not part of U2.

## The six groups

Disjoint by file. `c` cards, `d` dialogs, `s` switches, `sel` selects to move; balanced by these (dialog 4,
switch 2, select 1.5, card 1).

### G1: 41 files: 44 cards, 0 dialogs, 74 switches, 42 selects

`settings/ActiveModels.tsx` 1c, `settings/AutoModelSection.tsx` 2c 1s, `settings/AutonomyBudgetRow.tsx` 1sel, `settings/BlockHighRiskToggle.tsx` 1s, `settings/ClaudeWorkSection.tsx` 1c, `settings/CloudHubSection.tsx` 1c 3s, `settings/CodexCard.tsx` 3s 5sel, `settings/ComputerHelp.tsx` 1c, `settings/ControlSafetySection.tsx` 1c 2s, `settings/DispatcherCard.tsx` 2s 1sel, `settings/FastModelCard.tsx` 1c 3s 2sel, `settings/FreeCloudSection.tsx` 3c 3s 2sel, `settings/GeminiReaderCard.tsx` 2s 1sel, `settings/GhostCliHours.tsx` 1s, `settings/GoogleDriveSection.tsx` 2c 1sel, `settings/HelpersSection.tsx` 3c 2s, `settings/HistoryCacheCard.tsx` 1c, `settings/HttpsCard.tsx` 1c 1s, `settings/HuggingFaceTokenSection.tsx` 2c, `settings/KeyboardSection.tsx` 1c 1s, `settings/LightJobsRow.tsx` 1s 1sel, `settings/ModelJobsSection.tsx` 2c, `settings/ModelTeamSection.tsx` 1c 5s 4sel, `settings/NoctaliaSection.tsx` 1c, `settings/NumberMatchToggle.tsx` 1s, `settings/OneDriveSection.tsx` 2c, `settings/OwnNetwork.tsx` 1c, `settings/PermissionsSection.tsx` 2c 1s, `settings/PhoneSection.tsx` 3c 3s, `settings/PrivacySection.tsx` 1c, `settings/QuickAskCard.tsx` 1c 1s 4sel, `settings/SavedWatches.tsx` 1c, `settings/SharesSection.tsx` 1c, `settings/SitesRows.tsx` 1sel, `settings/StartupToggle.tsx` 1s, `settings/StepPermissionsSurface.tsx` 1c, `settings/StuckStopRow.tsx` 1sel, `settings/StudentPackCard.tsx` 1c, `settings/StudySection.tsx` 3c 8s 1sel, `settings/Sync.tsx` 1c, `settings/TaskInboxSection.tsx` 1c 28s 17sel.

### G2: 52 files: 154 cards, 7 dialogs, 21 switches, 19 selects

`settings/TasksSyncSection.tsx` 1c 2s, `settings/TextActionsSection.tsx` 1c, `settings/TravelSection.tsx` 2c 1sel, `settings/VideoEncoderSection.tsx` 1c 1sel, `settings/VisionModelsSection.tsx` 1c, `settings/WearInstallSection.tsx` 3c, `settings/WebFilterSection.tsx` 1c 1s, `pages/AgentBoardStrip.tsx` 1c, `pages/ArchivedPage.tsx` 1c, `pages/AutonomySurface.tsx` 1s, `pages/AvatarCamera.tsx` 9c 1s 1sel, `pages/BankPage.tsx` 3c 1d 1s 4sel, `pages/BatchImages.tsx` 1c, `pages/CanvasPage.tsx` 1c, `pages/ChatReportsPage.tsx` 23c, `pages/ClaudeImport.tsx` 2c, `pages/CodeTab.tsx` 3c 2s, `pages/Community.tsx` 2c 1d 1s, `pages/CompanionChat.tsx` 2c, `pages/CompanionConnection.tsx` 1c, `pages/CompanionPage.tsx` 3c 1s, `pages/CompanionPhoneLink.tsx` 1c, `pages/ComparePage.tsx` 1c, `pages/Connections.tsx` 2c, `pages/ConsoleMode.tsx` 1c, `pages/Conversation.tsx` 6c 1d, `pages/Day.tsx` 3c 3s, `pages/DesignCanvas.tsx` 2c 1sel, `pages/DesignPage.tsx` 5c 1d, `pages/DesignPublishFolder.tsx` 2c 1s, `pages/DesignsTab.tsx` 3c 1d 1sel, `pages/Dispatcher.tsx` 2c 1s, `pages/DocsPage.tsx` 1c 1sel, `pages/DownloadsPage.tsx` 7c 2s, `pages/GamesPage.tsx` 1c 1d, `pages/GeminiBatch.tsx` 2c 1s 1sel, `pages/GeminiCodeTab.tsx` 5c 1sel, `pages/GeminiDesigns.tsx` 2c 1s, `pages/GodotPage.tsx` 3c, `pages/HealthPage.tsx` 13c, `pages/IdeasPage.tsx` 2c 1s 1sel, `pages/Images.tsx` 1c, `pages/InboxPage.tsx` 1c, `pages/Knowledge.tsx` 4c, `pages/LeadLive.tsx` 7c, `pages/LeadSurface.tsx` 1c, `pages/LensPage.tsx` 1c, `pages/Libraries.tsx` 2c, `pages/LibraryStore.tsx` 6c 1d, `pages/LogAlertToggle.tsx` 1s, `pages/LogsPage.tsx` 5c 5sel, `pages/LogsSurface.tsx` 1sel.

### G3: 42 files: 151 cards, 2 dialogs, 31 switches, 23 selects

`pages/MemoryPage.tsx` 6c 4s 3sel, `pages/MiniAppsPage.tsx` 2c, `pages/Models.tsx` 8c 6s, `pages/ModelSuggestions.tsx` 1c, `pages/NodesPage.tsx` 1c, `pages/OneListSync.tsx` 1c, `pages/PartsPage.tsx` 2c 1s, `pages/PersonasPage.tsx` 6c 2s, `pages/PhoneUpdates.tsx` 1c, `pages/PipelinesPage.tsx` 5c, `pages/Plugins.tsx` 4c, `pages/PluginStore.tsx` 1c, `pages/PromptsPage.tsx` 3c, `pages/PrRow.tsx` 1c, `pages/RemotePage.tsx` 4c 1s, `pages/ResearchAgents.tsx` 3c 2s, `pages/ResearchLibraryPage.tsx` 6c, `pages/ResearchMove.tsx` 1c, `pages/ResearchTab.tsx` 5c 2s, `pages/RunsPage.tsx` 3c, `pages/Settings.tsx` 3c, `pages/SheetsPage.tsx` 1c 1sel, `pages/SlidesPage.tsx` 1c 4sel, `pages/StepTiers.tsx` 1c, `pages/StremioPage.tsx` 2c 1sel, `pages/study/StudyClinical.tsx` 2c, `pages/study/StudyHomeCards.tsx` 10c 1s 2sel, `pages/study/StudyLectureView.tsx` 2c, `pages/StudyPage.tsx` 19c 2s 4sel, `pages/TaskInboxPage.tsx` 16c 1s 3sel, `pages/TimeLeftCard.tsx` 1c 1s, `pages/TrainingPage.tsx` 6c 1s, `pages/TranslatePage.tsx` 1c 1sel, `pages/TravelPage.tsx` 5s 2sel, `pages/UnityCliPanel.tsx` 1c 1s, `pages/UnrealPage.tsx` 4c, `pages/UpdatesPage.tsx` 5c, `pages/Usage.tsx` 7c 1s, `pages/UsageLogView.tsx` 1c 2sel, `chat/Attachments.tsx` 1c 1d, `chat/GateCards.tsx` 2c, `chat/InstallOffer.tsx` 1c 1d.

### G4: 83 files: 98 cards, 16 dialogs, 24 switches, 30 selects

`chat/McpSignInCard.tsx` 2c 1s, `chat/PluginSurface.tsx` 1c, `chat/ScheduleConfirmCard.tsx` 1c 1s, `chat/ScheduledList.tsx` 2c 3sel, `chat/SentFileCard.tsx` 1c, `chat/ShareDialog.tsx` 1c 1d 1sel, `chat/ShareReplies.tsx` 2s 2sel, `chat/ShotView.tsx` 1d, `chat/surface-ui.tsx` 2c, `chat/TodoCard.tsx` 1c, `engine/ConnectSteps.tsx` 1c, `engine/EngineAgentsSetting.tsx` 1c 1s 1sel, `engine/EngineWorkspace.tsx` 1c, `engine/EngineWorkspaceCard.tsx` 1c, `engine/GameCheckpoints.tsx` 1d, `engine/GameSearch.tsx` 1d, `engine/GameSource.tsx` 3c, `engine/NightBuilds.tsx` 1c, `engine/PlayTests.tsx` 1c, `engine/PluginUpdate.tsx` 1c, `engine/ProjectSaves.tsx` 1c, `engine/UnityCompileFailed.tsx` 1c, `ide/CodeEditor.tsx` 1sel, `ide/GitPanel.tsx` 4c, `ide/PrSection.tsx` 2s, `FlightOffers.tsx` 1c 1d 2sel, `FlightsSurface.tsx` 3c 1d 1s, `MediaEditor.tsx` 1d, `MediaSpeed.tsx` 1sel, `MediaSurface.tsx` 2c, `MediaView.tsx` 1d, `ModelFolders.tsx` 1c, `ModelHarness.tsx` 1c 1d, `ModelKinds.tsx` 2c, `ModelLoadSettings.tsx` 1c 1d, `ModelPanel.tsx` 1c 1sel, `ModelPicker.tsx` 1c 1d, `ModelSuggest.tsx` 1c, `ModelViewer.tsx` 1s, `MultiCity.tsx` 1d, `SoundEditor.tsx` 1d, `StaysSurface.tsx` 1c, `StudyEnglish.tsx` 1c 1sel, `StudyExamEve.tsx` 1c, `StudyGrades.tsx` 1c 3sel, `StudyLeeches.tsx` 1c, `StudyLetter.tsx` 1c, `StudyLive.tsx` 2c 2sel, `StudyMatch.tsx` 1c, `StudyMistakes.tsx` 3c, `StudyMock.tsx` 3c 1s, `StudyPalace.tsx` 4c, `StudyPapers.tsx` 2c 1sel, `StudyPlans.tsx` 1c, `StudyRecorder.tsx` 3c 3s 1sel, `StudyRehearse.tsx` 1c 1sel, `StudyTeachBack.tsx` 1sel, `StudyTimeNotes.tsx` 1c, `StudyTimetable.tsx` 3c 2s 4sel, `StudyTogether.tsx` 4c 2sel, `StudyVideoLecture.tsx` 1c, `StudyWeb.tsx` 1c, `StudyWelcome.tsx` 2c, `StudyWriting.tsx` 2c, `ToursSurface.tsx` 1c, `TravelBest.tsx` 3c, `TravelCompare.tsx` 1c, `TravelFull.tsx` 1d, `TravelSaved.tsx` 1c 1s, `AboutYou.tsx` 1c, `AccessLogSection.tsx` 2c 1s, `AccountButton.tsx` 1s, `Activity.tsx` 3c, `AgentOverlayBar.tsx` 1s 1sel, `Annotator.tsx` 1d, `AnywhereMode.tsx` 1s, `ApiKeysSection.tsx` 1c 1s, `AppBar.tsx` 1c 1d, `AppearanceSection.tsx` 1c 2s, `AppMemoryCard.tsx` 1c, `AppUpdatesSurface.tsx` 1c, `ArtifactPanel.tsx` 1sel, `AssignPicker.tsx` 1s.

### G5: 77 files: 96 cards, 14 dialogs, 38 switches, 18 selects

`AutoSetupCard.tsx` 1c 3s, `BigFoldersCard.tsx` 1c, `BlueprintCanvas.tsx` 3s, `BlueprintChatPanel.tsx` 1c, `BlueprintPanel.tsx` 1c 2sel, `BrowserDebug.tsx` 1s, `BrowserInstances.tsx` 2d 1s 1sel, `BrowserSection.tsx` 2c 1s, `BusinessSection.tsx` 2c 2s, `CanvasPanel.tsx` 1sel, `CategoryChip.tsx` 1sel, `ChatBar.tsx` 1c, `ChatCards.tsx` 8c 1s, `ChatChecksSection.tsx` 1c 1sel, `ChatsAtOnce.tsx` 1c, `CheckpointsSection.tsx` 1c, `CivitaiLoras.tsx` 2c 1s 1sel, `ClaudeCodeCard.tsx` 1c, `ClaudeExtensions.tsx` 3c 2d 1s, `ClusterStatusCard.tsx` 1c, `CodeEnvironment.tsx` 1c 1sel, `CodePanel.tsx` 1c 1s, `ComfySection.tsx` 1c 1s, `CommandPalette.tsx` 1c 1d, `ComputerHub.tsx` 1c, `ComputerSection.tsx` 1c, `ComputersMenu.tsx` 1c 1d, `ComputersSection.tsx` 1c, `ConnectorCompat.tsx` 1c, `ConnectorTools.tsx` 2c, `ControlApproval.tsx` 1c, `ControlLive.tsx` 1s, `ControlSurface.tsx` 2c, `ControlTaskCard.tsx` 1c, `CooldownHandoff.tsx` 1c 1s, `CopySheet.tsx` 1c 1d, `CpuModelsCard.tsx` 1c 2s, `DataDriveSection.tsx` 1c 1sel, `DebateCard.tsx` 1c 1s, `DepInstallCard.tsx` 2c, `DevicesSection.tsx` 1c 2s, `DiskManager.tsx` 1c 1s 2sel, `DocPanel.tsx` 1c 1sel, `Downloads.tsx` 1c 2s, `DrawChange.tsx` 2d, `EffortCard.tsx` 1c 1s, `EngineAgentCard.tsx` 1c, `EngineDiagnosticsCard.tsx` 1c, `Entities.tsx` 1s, `FailureViews.tsx` 1c, `FanoutTrace.tsx` 1c, `FigmaComments.tsx` 3c, `FilesPanel.tsx` 1c, `FindingGateCard.tsx` 1c, `FitPreview.tsx` 1s, `FixDialog.tsx` 1c 1d, `FoundUnityProjects.tsx` 1c, `GameDevTeam.tsx` 1c 2sel, `GitHubCard.tsx` 1c, `GpuSection.tsx` 2c 1sel, `GuardSection.tsx` 1c 3s, `GuestApp.tsx` 4c, `HealthChatCard.tsx` 1c, `HealthGlance.tsx` 1c, `HeavyFolderSection.tsx` 1c, `Helpers.tsx` 1c 1d, `HomeNotice.tsx` 2c, `HubBrowser.tsx` 3c, `ImagePanel.tsx` 1c 1s, `ImportChats.tsx` 1c, `ImportPeopleChats.tsx` 1c, `LightProfileSection.tsx` 1c 2sel, `LocalEngineCard.tsx` 1c, `McpSection.tsx` 4c 2d 1s, `McpServerSection.tsx` 2c 2s, `MeetingRecorder.tsx` 1c 1d 2s 1sel, `MentionFollow.tsx` 1c.

### G6: 72 files: 100 cards, 18 dialogs, 38 switches, 6 selects

`Mic.tsx` 2c 1d, `MoeCatalog.tsx` 2c, `MoeTune.tsx` 1s, `MoodleCard.tsx` 2c 1sel, `MyScreenSurface.tsx` 1c, `NativeCaptureSection.tsx` 1c, `NotificationsSection.tsx` 6c 9s, `PageBoundary.tsx` 2c, `PagePanel.tsx` 2c, `PageTabs.tsx` 3c 1d, `PairPrompt.tsx` 1c 1d, `PartsUpdateBox.tsx` 1c, `PhoneAppNotifications.tsx` 3c 2s, `PhoneCategories.tsx` 1c 1s, `PhoneLogsSection.tsx` 1c, `PhoneSettingsPanel.tsx` 1s, `PhoneTargetsSection.tsx` 1c 1s, `PlaceMap.tsx` 3c, `PlanCard.tsx` 1c 1d, `PluginMicBar.tsx` 1sel, `PluginSandbox.tsx` 1c 2s, `PluginUpdates.tsx` 1c 1s 1sel, `PluginUpdatesCard.tsx` 4c, `privacy.tsx` 1c 1d, `ProcessorCard.tsx` 1c 1sel, `ProjectFacts.tsx` 1c, `ProjectShare.tsx` 2c 1d 1s, `ProviderUsage.tsx` 2c, `QuestionBox.tsx` 1c, `Reconnect.tsx` 1c 1d, `RemoteBrowserView.tsx` 1d, `RemoteSurface.tsx` 1c, `ReportDialog.tsx` 1c 1d, `ResearchReaderSurface.tsx` 1c, `ResetSection.tsx` 1c 1s, `ResumeCard.tsx` 1c, `RichText.tsx` 1c, `Routines.tsx` 1c 6s, `RunReceipt.tsx` 2c 1d, `SaveToCourse.tsx` 1c 1d, `SceneDiffCard.tsx` 1c, `SceneLive.tsx` 1s, `ScenesPanel.tsx` 1c, `ScriptNodes.tsx` 4c 1s, `SelfWorkPanel.tsx` 1c, `ServerBusy.tsx` 1c, `Sidebar.tsx` 1c 1d, `SidebarShortcuts.tsx` 1c 1d, `SlashMenu.tsx` 1c 1sel, `SourcesPanel.tsx` 1c, `Speak.tsx` 1c 1s, `SpeechSection.tsx` 1c, `StandInScenes.tsx` 3c, `StatusSurfaceShell.tsx` 1c, `StepsPanel.tsx` 1c, `StorageSection.tsx` 5c 2d, `StremioHistory.tsx` 5c, `TaskPicksCard.tsx` 1c, `TelegramSection.tsx` 1c 3s, `UpdateWaitList.tsx` 1c, `UsageLogCard.tsx` 1c, `VariablesPanel.tsx` 3s, `VoiceCloneSection.tsx` 1c 1s 1sel, `VoiceMode.tsx` 1d, `WatchNotifyTest.tsx` 1c, `WatchPairingSection.tsx` 1c, `WebPrefsChip.tsx` 1s, `WeeklyScheduleEditor.tsx` 1s, `Welcome.tsx` 1c 1d, `WelcomeConsent.tsx` 1c, `WhoWaits.tsx` 2c, `WordPanel.tsx` 2c 1d.

10 files with nothing to move (only items that stay): `CodeAiBubble.tsx`, `DiskWinTools.tsx`, `Fullscreen.tsx`, `MediaExport.tsx`, `PadHints.tsx`, `PlacesTab.tsx`, `chat/ChatHeaderTools.tsx`, `chat/ContextRing.tsx`, `engine/ConvertWithAI.tsx`, `ide/NextEditSheet.tsx`.
