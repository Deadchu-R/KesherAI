# Audit 0.6.690 (2026-12-26)

Range: 25b5fa682..HEAD, 1810 files changed. Tick each box after checking it by hand.

How far this was checked is in docs/SECURITY_REVIEW.md, "Scan (2026-12-26)". An unticked box was sampled or not
finished, not failed.

## 1. Security

- [x] No secret, key or token in code, logs, tests or comments
- [ ] New or changed routes check auth and input
- [ ] Paths, URLs and shell input are validated

Files to look at (160):
- `.github/workflows/design.yml`
- `.github/workflows/extension-store.yml`
- `.github/workflows/kesherd.yml`
- `.github/workflows/remote-capture.yml`
- `apps/hub/README.md`
- `apps/hub/page/app.ts`
- `apps/hub/page/device.ts`
- `apps/hub/page/setup-missing.ts`
- `apps/hub/page/time-left.ts`
- `apps/hub/public/app.css`
- `apps/hub/public/js/apps/hub/page/app.js`
- `apps/hub/public/js/apps/hub/page/device.js`
- `apps/hub/public/js/apps/hub/page/setup-missing.js`
- `apps/hub/public/js/apps/hub/page/time-left.js`
- `apps/hub/public/js/packages/shared/src/agent-board.js`
- `apps/hub/public/js/packages/shared/src/autonomous-hours.js`
- `apps/hub/public/js/packages/shared/src/claude-status.js`
- `apps/hub/public/js/packages/shared/src/codex.js`
- `apps/hub/public/js/packages/shared/src/connect-why.js`
- `apps/hub/public/js/packages/shared/src/eta-plan.js`
- `apps/hub/public/js/packages/shared/src/hub-connector.js`
- `apps/hub/public/js/packages/shared/src/hub-crypto.js`
- `apps/hub/public/js/packages/shared/src/hub-protocol.js`
- `apps/hub/public/js/packages/shared/src/hub-setup.js`
- `apps/hub/public/js/packages/shared/src/hub-time.js`
- `apps/hub/public/js/packages/shared/src/needs-you.js`
- `apps/hub/public/js/packages/shared/src/phone-providers.js`
- `apps/hub/public/js/packages/shared/src/quota-cost.js`
- `apps/hub/public/js/packages/shared/src/task-inbox.js`
- `apps/hub/public/js/packages/shared/src/work-estimate.js`
- `apps/hub/src/connector-views.ts`
- `apps/hub/src/hub.ts`
- `apps/hub/src/mcp.ts`
- `apps/hub/src/rate-limit.ts`
- `apps/hub/src/worker.ts`
- `apps/kesherd/crates/kesher-core/src/appauth/app_auth.rs`
- `apps/kesherd/crates/kesher-core/src/appauth/guards.rs`
- `apps/kesherd/crates/kesher-core/src/appauth/mod.rs`
- `apps/kesherd/crates/kesher-core/src/games/unity_hub.rs`
- `apps/kesherd/crates/kesher-core/src/hub.rs`
- … and 120 more

## 2. Sandbox

- [ ] Plugin and MCP servers run with their declared permissions only
- [ ] Hooks and .mcpb packs cannot escape their folder
- [ ] Command runs ask first and stop on abort

Files to look at (91):
- `apps/android/plugins/tailscale/android/src/main/AndroidManifest.xml`
- `apps/android/plugins/tailscale/android/src/main/java/dev/kesherai/tailscale/TailscalePlugin.java`
- `apps/android/www/phone-shell.css`
- `apps/hub/src/mcp.ts`
- `apps/kesherd/crates/kesher-core/src/agent/command_api.rs`
- `apps/kesherd/crates/kesher-core/src/agent/execute.rs`
- `apps/kesherd/crates/kesher-core/src/agent/shell_host.rs`
- `apps/kesherd/crates/kesher-core/src/port/plugin_storage.rs`
- `apps/kesherd/crates/kesher-core/tests/fixtures/shell.jsonl`
- `apps/kesherd/crates/kesher-core/tests/shell_host.rs`
- `apps/web/src/ConnectorTools.tsx`
- `apps/web/src/McpSection.tsx`
- `apps/web/src/PluginMicBar.tsx`
- `apps/web/src/chat/ChatHeaderTools.tsx`
- `apps/web/src/chat/McpSignInCard.tsx`
- `apps/web/src/chat/PluginSurface.tsx`
- `apps/web/src/chat/mcp-sign-in-card.page.css`
- `apps/web/src/mcp-section.page.css`
- `apps/web/src/panel-shell.css`
- `apps/web/src/plugin-frame.tsx`
- `apps/web/src/plugin-mic.ts`
- `apps/web/src/stale-shell.ts`
- `docs/PLUGINS.md`
- `docs/research/desktop-shell-trial-2412.md`
- `packages/agent/src/command-parse.ts`
- `packages/agent/src/system-tools.ts`
- `packages/agent/src/tools.ts`
- `packages/core/src/claude-exec.ts`
- `packages/core/src/claude-plugin-store.ts`
- `packages/core/src/claude-plugin.ts`
- `packages/core/src/codex-exec.ts`
- `packages/core/src/godot-tools.ts`
- `packages/core/src/image-effect-tools.ts`
- `packages/core/src/image-style-tools.ts`
- `packages/core/src/mcp-connector-tools.ts`
- `packages/core/src/plugin-agent-hook.ts`
- `packages/core/src/plugin-hooks.ts`
- `packages/core/src/routes/connector-tools.ts`
- `packages/core/src/routes/mcp-server.ts`
- `packages/core/src/routes/plugins.ts`
- … and 51 more

## 3. Quota and limits

- [ ] Provider quotas are counted and shown
- [ ] Retries are bounded; a key is switched only on 401/402/403/429
- [x] No loop can spend credits unattended

Files to look at (600):
- `apps/hub/public/js/packages/shared/src/quota-cost.js`
- `apps/hub/src/rate-limit.ts`
- `apps/kesherd/crates/kesher-core/Cargo.toml`
- `apps/kesherd/crates/kesher-core/build.rs`
- `apps/kesherd/crates/kesher-core/src/agent/acp.rs`
- `apps/kesherd/crates/kesher-core/src/agent/api.rs`
- `apps/kesherd/crates/kesher-core/src/agent/approvals.rs`
- `apps/kesherd/crates/kesher-core/src/agent/budget.rs`
- `apps/kesherd/crates/kesher-core/src/agent/code_intel.rs`
- `apps/kesherd/crates/kesher-core/src/agent/command_api.rs`
- `apps/kesherd/crates/kesher-core/src/agent/diff.rs`
- `apps/kesherd/crates/kesher-core/src/agent/documents.rs`
- `apps/kesherd/crates/kesher-core/src/agent/execute.rs`
- `apps/kesherd/crates/kesher-core/src/agent/external.rs`
- `apps/kesherd/crates/kesher-core/src/agent/finish.rs`
- `apps/kesherd/crates/kesher-core/src/agent/fit.rs`
- `apps/kesherd/crates/kesher-core/src/agent/js.rs`
- `apps/kesherd/crates/kesher-core/src/agent/mod.rs`
- `apps/kesherd/crates/kesher-core/src/agent/output_filter.rs`
- `apps/kesherd/crates/kesher-core/src/agent/projection.rs`
- `apps/kesherd/crates/kesher-core/src/agent/prompt.rs`
- `apps/kesherd/crates/kesher-core/src/agent/prompt_text.rs`
- `apps/kesherd/crates/kesher-core/src/agent/routing.rs`
- `apps/kesherd/crates/kesher-core/src/agent/run.rs`
- `apps/kesherd/crates/kesher-core/src/agent/safety.rs`
- `apps/kesherd/crates/kesher-core/src/agent/scan.rs`
- `apps/kesherd/crates/kesher-core/src/agent/shape.rs`
- `apps/kesherd/crates/kesher-core/src/agent/shell_host.rs`
- `apps/kesherd/crates/kesher-core/src/agent/system_tools.rs`
- `apps/kesherd/crates/kesher-core/src/agent/team.rs`
- `apps/kesherd/crates/kesher-core/src/agent/text.rs`
- `apps/kesherd/crates/kesher-core/src/agent/todo.rs`
- `apps/kesherd/crates/kesher-core/src/agent/tools_write.rs`
- `apps/kesherd/crates/kesher-core/src/agent/undo.rs`
- `apps/kesherd/crates/kesher-core/src/agent/unreal_check.rs`
- `apps/kesherd/crates/kesher-core/src/agent/usage.rs`
- `apps/kesherd/crates/kesher-core/src/agent/web_parse.rs`
- `apps/kesherd/crates/kesher-core/src/agent_files.rs`
- `apps/kesherd/crates/kesher-core/src/agent_rules.rs`
- `apps/kesherd/crates/kesher-core/src/api.rs`
- … and 560 more

## 4. 390 px phone layout

- [ ] Every changed screen fits 390 px with no sideways scroll
- [ ] Touch targets are at least 40 px; keyboard does not hide inputs
- [ ] `pnpm ui:check:all` is clean

Files to look at (252):
- `apps/android/www/look.css`
- `apps/android/www/phone-shell.css`
- `apps/android/www/theme.css`
- `apps/hub/page/app.ts`
- `apps/hub/page/device.ts`
- `apps/hub/page/setup-missing.ts`
- `apps/hub/page/time-left.ts`
- `apps/hub/public/app.css`
- `apps/hub/public/js/apps/hub/page/app.js`
- `apps/hub/public/js/apps/hub/page/device.js`
- `apps/hub/public/js/apps/hub/page/setup-missing.js`
- `apps/hub/public/js/apps/hub/page/time-left.js`
- `apps/hub/public/js/packages/shared/src/agent-board.js`
- `apps/hub/public/js/packages/shared/src/autonomous-hours.js`
- `apps/hub/public/js/packages/shared/src/claude-status.js`
- `apps/hub/public/js/packages/shared/src/codex.js`
- `apps/hub/public/js/packages/shared/src/connect-why.js`
- `apps/hub/public/js/packages/shared/src/eta-plan.js`
- `apps/hub/public/js/packages/shared/src/hub-connector.js`
- `apps/hub/public/js/packages/shared/src/hub-crypto.js`
- `apps/hub/public/js/packages/shared/src/hub-protocol.js`
- `apps/hub/public/js/packages/shared/src/hub-setup.js`
- `apps/hub/public/js/packages/shared/src/hub-time.js`
- `apps/hub/public/js/packages/shared/src/needs-you.js`
- `apps/hub/public/js/packages/shared/src/phone-providers.js`
- `apps/hub/public/js/packages/shared/src/quota-cost.js`
- `apps/hub/public/js/packages/shared/src/task-inbox.js`
- `apps/hub/public/js/packages/shared/src/work-estimate.js`
- `apps/web/src/Activity.tsx`
- `apps/web/src/App.tsx`
- `apps/web/src/AppBar.tsx`
- `apps/web/src/AppearanceSection.tsx`
- `apps/web/src/BrowserInstances.tsx`
- `apps/web/src/BrowserPanel.tsx`
- `apps/web/src/CanvasPanel.tsx`
- `apps/web/src/ChatAttach.tsx`
- `apps/web/src/ChatCards.tsx`
- `apps/web/src/ClaudeExtensions.tsx`
- `apps/web/src/CoachPanel.tsx`
- `apps/web/src/CodeAiBubble.tsx`
- … and 212 more

## 5. RTL and Hebrew

- [ ] New texts use L(he, en) or i18n.ts, no English-only strings
- [ ] dir and bidi are right for mixed Hebrew/English/numbers/paths
- [ ] Icons and arrows flip where they should

Files to look at (231):
- `apps/hub/page/app.ts`
- `apps/hub/page/device.ts`
- `apps/hub/page/setup-missing.ts`
- `apps/hub/page/time-left.ts`
- `apps/hub/public/js/apps/hub/page/app.js`
- `apps/hub/public/js/apps/hub/page/device.js`
- `apps/hub/public/js/apps/hub/page/setup-missing.js`
- `apps/hub/public/js/apps/hub/page/time-left.js`
- `apps/web/src/Activity.tsx`
- `apps/web/src/App.tsx`
- `apps/web/src/AppBar.tsx`
- `apps/web/src/AppearanceSection.tsx`
- `apps/web/src/BrowserInstances.tsx`
- `apps/web/src/BrowserPanel.tsx`
- `apps/web/src/CanvasPanel.tsx`
- `apps/web/src/ChatAttach.tsx`
- `apps/web/src/ChatCards.tsx`
- `apps/web/src/ClaudeExtensions.tsx`
- `apps/web/src/CoachPanel.tsx`
- `apps/web/src/CodeAiBubble.tsx`
- `apps/web/src/ComposerBar.tsx`
- `apps/web/src/ComputerHub.tsx`
- `apps/web/src/ComputerProblems.tsx`
- `apps/web/src/ComputerSection.tsx`
- `apps/web/src/ConnectorTools.tsx`
- `apps/web/src/ControlApproval.tsx`
- `apps/web/src/ControlLive.tsx`
- `apps/web/src/DepInstallCard.tsx`
- `apps/web/src/DepMissingHost.tsx`
- `apps/web/src/DesignBoard.tsx`
- `apps/web/src/DiskManager.tsx`
- `apps/web/src/DocPanel.tsx`
- `apps/web/src/Downloads.tsx`
- `apps/web/src/DrawChange.tsx`
- `apps/web/src/FailureViews.tsx`
- `apps/web/src/FigmaComments.tsx`
- `apps/web/src/FigmaCommentsSurface.tsx`
- `apps/web/src/FlightsSurface.tsx`
- `apps/web/src/Fullscreen.tsx`
- `apps/web/src/GpuSection.tsx`
- … and 191 more

## 6. Performance

- [x] Core stays light: no heavy import at start (`pnpm scan:core-deps`)
- [x] New polling has a sensible interval and stops when hidden
- [ ] Event-loop lag and memory stay flat in the `[perf]` log lines

Files to look at (329):
- `apps/android/www/index.html`
- `apps/desktop/src/tray-poll.ts`
- `apps/kesherd/crates/kesher-core/src/agent/scan.rs`
- `apps/kesherd/crates/kesher-core/src/disk_index.rs`
- `apps/kesherd/crates/kesher-core/src/games/index.rs`
- `apps/kesherd/crates/kesher-core/src/model_scan.rs`
- `apps/kesherd/crates/kesher-core/src/port/pc_watch.rs`
- `apps/kesherd/crates/kesher-core/src/providers/cache.rs`
- `apps/kesherd/crates/kesher-core/src/unity/golden/Library/PackageCache/com.a.ui/Label.cs`
- `apps/kesherd/crates/kesher-core/src/unity/golden/Library/PackageCache/com.a.ui/Label.cs.meta`
- `apps/kesherd/crates/kesher-core/tests/fixtures/game-index.jsonl`
- `apps/kesherd/crates/kesher-core/tests/fixtures/provider-cache.jsonl`
- `apps/kesherd/crates/kesher-core/tests/games_index.rs`
- `apps/kesherd/crates/kesher-core/tests/provider_cache.rs`
- `apps/web/index.html`
- `apps/web/src/settings/HistoryCacheCard.tsx`
- `packages/agent/package.json`
- `packages/agent/src/call-ids.ts`
- `packages/agent/src/code-intel.ts`
- `packages/agent/src/command-parse.ts`
- `packages/agent/src/delegated-turn.ts`
- `packages/agent/src/index.ts`
- `packages/agent/src/line-patch.ts`
- `packages/agent/src/permissions.ts`
- `packages/agent/src/search-memo.ts`
- `packages/agent/src/session.ts`
- `packages/agent/src/system-tools.ts`
- `packages/agent/src/taint.ts`
- `packages/agent/src/tools.ts`
- `packages/agent/src/workspace.ts`
- `packages/core/package.json`
- `packages/core/src/approval-broker.ts`
- `packages/core/src/asset-bank.ts`
- `packages/core/src/auto-model.ts`
- `packages/core/src/autonomy.ts`
- `packages/core/src/batch-runner.ts`
- `packages/core/src/canvas.ts`
- `packages/core/src/chat-export.ts`
- `packages/core/src/chat-report.ts`
- `packages/core/src/chat-timers.ts`
- … and 289 more
