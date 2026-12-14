# Audit 0.6.639 (2026-12-14)

Range: 0d57fdda4..HEAD, 155 files changed. Tick each box after checking it by hand.

## 1. Security

- [ ] No secret, key or token in code, logs, tests or comments
- [ ] New or changed routes check auth and input
- [ ] Paths, URLs and shell input are validated

Files to look at (18):
- `.github/workflows/docs.yml`
- `apps/hub/public/js/packages/shared/src/drive-sync.js`
- `apps/hub/public/js/packages/shared/src/hub-connector.js`
- `apps/hub/public/js/packages/shared/src/hub-sync.js`
- `apps/hub/src/hub.ts`
- `apps/hub/src/mcp.ts`
- `apps/hub/src/rate-limit.ts`
- `docs/CLAUDE_CONNECTOR.md`
- `packages/core/src/auth.ts`
- `packages/core/src/hub-client.ts`
- `packages/core/src/hub-connector.ts`
- `packages/core/src/mcp-connector-tools.ts`
- `packages/core/src/routes/library.ts`
- `packages/core/src/routes/mcp-server.ts`
- `packages/core/src/routes/pair.ts`
- `packages/core/src/routes/remote-devices.ts`
- `packages/shared/src/hub-connector.ts`
- `packages/shared/src/hub-sync.ts`

## 2. Sandbox

- [ ] Plugin and MCP servers run with their declared permissions only
- [ ] Hooks and .mcpb packs cannot escape their folder
- [ ] Command runs ask first and stop on abort

Files to look at (12):
- `apps/hub/src/mcp.ts`
- `packages/core/src/godot-tools.ts`
- `packages/core/src/mcp-connector-tools.ts`
- `packages/core/src/mcp-pin.ts`
- `packages/core/src/mcp-transports.ts`
- `packages/core/src/mcp.ts`
- `packages/core/src/plugin-hooks.ts`
- `packages/core/src/routes/mcp-server.ts`
- `packages/core/src/texture-tools.ts`
- `packages/core/src/unreal-level-tools.ts`
- `plugins/video-editor/ui/glgrade.js`
- `tools/design/scenarios/plugin-sandbox.json`

## 3. Quota and limits

- [ ] Provider quotas are counted and shown
- [ ] Retries are bounded; a key is switched only on 401/402/403/429
- [ ] No loop can spend credits unattended

Files to look at (2):
- `apps/hub/src/rate-limit.ts`
- `packages/providers/src/openai-compatible.ts`

## 4. 390 px phone layout

- [ ] Every changed screen fits 390 px with no sideways scroll
- [ ] Touch targets are at least 40 px; keyboard does not hide inputs
- [ ] `pnpm ui:check:all` is clean

Files to look at (10):
- `apps/hub/public/js/packages/shared/src/drive-sync.js`
- `apps/hub/public/js/packages/shared/src/hub-connector.js`
- `apps/hub/public/js/packages/shared/src/hub-sync.js`
- `apps/web/src/AccessLogSection.tsx`
- `apps/web/src/ChatCards.tsx`
- `apps/web/src/ControlApproval.tsx`
- `apps/web/src/PairPrompt.tsx`
- `apps/web/src/control-card.css`
- `apps/web/src/settings/ModelTeamSection.tsx`
- `apps/web/src/styles.css`

## 5. RTL and Hebrew

- [ ] New texts use L(he, en) or i18n.ts, no English-only strings
- [ ] dir and bidi are right for mixed Hebrew/English/numbers/paths
- [ ] Icons and arrows flip where they should

Files to look at (7):
- `apps/web/src/AccessLogSection.tsx`
- `apps/web/src/ChatCards.tsx`
- `apps/web/src/ControlApproval.tsx`
- `apps/web/src/PairPrompt.tsx`
- `apps/web/src/control-card.css`
- `apps/web/src/settings/ModelTeamSection.tsx`
- `apps/web/src/styles.css`

## 6. Performance

- [ ] Core stays light: no heavy import at start (`pnpm scan:core-deps`)
- [ ] New polling has a sensible interval and stops when hidden
- [ ] Event-loop lag and memory stay flat in the `[perf]` log lines

Files to look at (57):
- `docs/research/INDEX.md`
- `packages/agent/package.json`
- `packages/agent/src/acp-server.ts`
- `packages/agent/src/index.ts`
- `packages/agent/src/path-rules.ts`
- `packages/agent/src/prompt.ts`
- `packages/agent/src/session.ts`
- `packages/core/package.json`
- `packages/core/src/auth.ts`
- `packages/core/src/browser-bridge.ts`
- `packages/core/src/config.ts`
- `packages/core/src/control-gate.ts`
- `packages/core/src/control-policy.ts`
- `packages/core/src/conversations.ts`
- `packages/core/src/design-cdp.ts`
- `packages/core/src/design-render.ts`
- `packages/core/src/device-keys.ts`
- `packages/core/src/godot-classdb.ts`
- `packages/core/src/godot-fast.ts`
- `packages/core/src/godot-tools.ts`
- `packages/core/src/hub-client.ts`
- `packages/core/src/hub-connector.ts`
- `packages/core/src/inbox-runner.ts`
- `packages/core/src/install-when-free.ts`
- `packages/core/src/lead-session.ts`
- `packages/core/src/llamacpp.ts`
- `packages/core/src/main-thread-dispatcher.ts`
- `packages/core/src/mcp-connector-tools.ts`
- `packages/core/src/mcp-pin.ts`
- `packages/core/src/mcp-transports.ts`
- `packages/core/src/mcp.ts`
- `packages/core/src/mini-app-store.ts`
- `packages/core/src/model-gone.ts`
- `packages/core/src/plugin-hooks.ts`
- `packages/core/src/quick-ask.ts`
- `packages/core/src/research-deep.ts`
- `packages/core/src/resume-board.ts`
- `packages/core/src/routes/library.ts`
- `packages/core/src/routes/mcp-server.ts`
- `packages/core/src/routes/pair.ts`
- … and 17 more
