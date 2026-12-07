# Design approvals log

## 2026-12-06 (night): batch approval of design proposals relevant to tonight's work

Approved by the lead under Roee's authorization. Checked from the proposal notes only (renders showed "no-browser" or "waiting", so no pixel check was possible). Every accepted note states Hebrew RTL, 390px and 1280px layouts and the dark style. No note mentioned an orange glow, a covering marker or overflow. All decisions returned 200 and none needed approved:"replace". Verified afterwards with GET: 39 accepted, 67 still new.

### Accepted (39). Id prefix d-20261206-

Copy-many / Gemini batch and designs
- 55e978 GeminiBatchCopy: Copy for Gemini auto-pick and claim/done.
- f8abd5 gemini-batch.css: batch styles.
- f7e79a GeminiBatch: full batch content.
- 3ab176 CopyBatchButton: copy-as-batch button.
- c8ac45 ResearchTab: copy-as-batch inside the research card.
- 13117f GeminiDesigns: gallery of received boards.
- 37244a DesignsTab: batch selection sync.
- be31e2 DesignsTab: Publish to folder bar.
- a7e2fc DesignPublishFolder: Publish to folder tool.

TaskInbox / task list
- 93f0e8 TaskInboxPage: multi-select of design/research/code tasks.
- 9a1ef2 TaskInboxPage: single status badge per task.
- 22fe56 TaskInboxPage: instant search and pinning.
- 266abd TaskInboxPage: inbox with a dedicated tab.
- dfdc20 styles.css: task search tokens.
- fed00e TaskInboxSection: task inbox settings.

Travel
- 3f1fd0 ToursSurface.
- 7155d3 StaysSurface.
- e93185 FlightsSurface.
- 80a8e9 travel-ui: shared travel components.
- b5978a TravelPage.
- a67240 TravelOpenButton.

Research move / agents / reader
- b42621 ResearchAgents: cap of 10 schedules.
- 74c045 GeminiReaderCard.
- f180cb ResearchReaderSurface and styles.css.

Dispatcher, reconnect strip, logs, agent overlay bar
- cadfd1 Dispatcher.
- d6c5c9 App: control recovery under load (server-busy / reconnect).
- ad05fc LogsMergeView: logs page.
- 66a1a2 LogsPage: logs page.
- fdfa63 AgentOverlayBar.
- e35316 agent-overlay.css.
- 19cd82 agent-overlay.css update.
- ff0457 AppearanceSection: agent bar settings.

Notification categories, ModelLoadSettings, design-dups, runs page
- 95fbf4 NotificationsSection.
- 71e9b3 PhoneCategories.
- 7b1329 SettingsPhoneNotifications.
- 326afc ModelLoadSettings.
- 913244 design-dups.css.
- b809d6 RunsPage.
- 88cc62 runs-page.css.

### Skipped (67), left in state new

Reason for all: the screen is not in tonight's relevant list. The two borderline cases are marked below.

- Mixed multi-component boards: 6407d9, c3ffaf.
- Layout and shared components: 857108 container.css, 719fd1 ModuleSurface, 60bdf6 main, b5aedb a11y.css, 0d2d1b main, 022453 TextHelper, 517721 SurfaceContext, 2a2ff8 main, 65d613 MediaSurface, b088e8 ControlSurface, eb6d0e ControlTaskCard.
- Student pack and Study: 5db891, 72d2e0, bff52e.
- Personas, SlashMenu, RichText: 6d8834, 93045c, 3028f9.
- Code editor and next edit: 93ad0a, 064e9d, 2d7f21, 3988e1.
- LAN cluster and Settings: 9d7c3b, fe8d44.
- Models and ModelHarness: c246f3, 0c327e.
- MCP: a17ec1, 98d80e.
- Chat cards and status surfaces: debe8b, 18e7f2, 9ad036, 3d8c5d, fd9305, c7f23d, 7642f0, 87174f.
- Guard, cooldown, computer, pairing: b9f3e0, 13c24a, 2bcec7, 8f11b1.
- Memory and usage: f5af8f AppMemoryCard, c181bd UsageLogView.
- ClaudeImportHooks: 9c24c1.
- Disk and health: 90305e, 67714c, 0f935e, 923811, 014df2, 5325ad, f87b4f, dce72a, 48f2a4.
- Sidebar and sidebar edit: 8a1cf9, 3f5260, b9dbb9.
- Team check per chat (not the Team answer card): 12973f ComposerBar, f36278 Conversation, 633ad1 ModelMenu.
- Companion: fbd72a, c4cf56, 1cef07, d10a80, a85f21.
- dark-mode.css: f90a97.
- Borderline, skipped: 365485 Downloads (load coalescing, not a screen on the list), 0ddce7 LeadLive (morning-round suggestions in the lead chat).

## 2026-12-07 pass (proposals received after 2026-12-06T21:30Z)

### Accepted (0)

### Skipped (10), left in state new
- 080363 ModelLoadSettings: notes do not state Hebrew RTL or 390/1280.
- 7df53e agent-overlay.css: notes state 390/1280 but not Hebrew RTL.
- 859407 ResearchAgents: notes state 390/1280 but not Hebrew RTL.
- 9fa187 multi-screen board (InboxPage, AgentOverlayBar, App, Knowledge, ...): mixed screens, notes lack RTL and 390/1280.
- Not on the list: 5b10d4 ModuleSurface, f57117 StudySection, 6db77f student-pack.css, 4f642f StudentPackCard, 02604d PersonasPage, c7e4b6 HealthPage.
