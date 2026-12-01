# KesherAI 0a: a separate tiny 'Kesher…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#28 — Kesher Companion: Always-On Background Daemon Wrapping Official Claude Code CLI with Short-Session Handoffs

## 1. Executive Summary
A tiny, always-on **Kesher Companion** daemon on the user's PC—running independently in the system tray / background service even when the main KesherAI desktop app is closed—lets the user chat naturally from their phone or PC while delegating execution to the **official, unmodified Claude Code CLI (`claude -p`)** signed in to the user's own Claude subscription.

Crucially, Anthropic's **Legal and Compliance documentation** (`code.claude.com/docs/en/legal-and-compliance`) explicitly permits wrapping the unmodified official Claude Code binary when the user authenticates directly through Anthropic's own login flow (`claude login`), provided the wrapper **does not modify the binary, extract/intermediate OAuth credentials, or resell access**. Furthermore, running a **fresh short session per request with structured state handoffs** (`claude -p` + `--output-format stream-json` + `--max-turns` + a compact SQLite/Markdown handoff packet) directly solves the two biggest failure modes of persistent headless Claude Code daemons: quadratic context-window bloat against Pro/Max subscription rolling rate limits, and orphaned background MCP/subagent state.

---

## 2. Competitor & Ecosystem Analysis

### A. Anthropic Official Claude Code Remote Control & Channels (Telegram / Discord / iMessage)
* **Links:** [code.claude.com/docs/en/headless](https://code.claude.com/docs/en/headless) | [code.claude.com/docs/en/cli-reference](https://code.claude.com/docs/en/cli-reference) | [claudefa.st/blog/guide/development/claude-code-channels](https://claudefa.st/blog/guide/development/claude-code-channels)
* **What it does:** Anthropic provides two native remote workflows:
  1. **Claude Mobile Remote Control:** Connects the official Claude iOS/Android app (`Code` tab) to an active local Claude Code terminal session via QR pairing (`claude` `/mobile`), streaming attachments (`~/.claude/uploads/`) and steering tasks on the local filesystem.
  2. **Claude Code Channels (Oct 2026):** Official plugins (`telegram@claude-plugins-official`, `discord@claude-plugins-official`, `imessage@claude-plugins-official`) launched via `claude --channels ...` that bridge messaging apps directly into a live interactive Claude Code TUI session with pairing codes and sender allowlists.
* **Limitations for KesherAI:** Requires keeping a terminal window open, keeps one long-lived session accumulating context until compaction/rate limits hit, and locks the mobile UX into Anthropic's app or third-party chat apps instead of KesherAI's unified phone/PC workspace.

### B. `OpenACP` (`@openacp/cli`) — Self-Hosted Multi-Agent Messaging Bridge
* **Link:** [dev.to/tigergethigher/how-to-control-claude-code-from-telegram-discord-or-slack-self-hosted-open-source-1jk8](https://dev.to/tigergethigher/how-to-control-claude-code-from-telegram-discord-or-slack-self-hosted-open-source-1jk8)
* **What it does:** Node.js 20+ background daemon that spawns official local agent CLIs (Claude Code, Codex CLI, Gemini CLI) as **Agent Client Protocol (ACP)** subprocesses and maps each session to a dedicated thread/topic in Telegram, Discord, or Slack with streaming output and zero cloud relay.

### C. `claude-code-telegram` — Remote Telegram & Local Subscription Bridge
* **Link:** [amux.io/guides/claude-code-headless/](https://amux.io/guides/claude-code-headless/)
* **What it does:** Background daemon pattern wrapping the official Claude Code CLI with SQLite per-directory session persistence (`--resume <session_id>`), strict directory sandboxing (`APPROVED_DIRECTORY`), path-traversal/command-injection input guards, token-bucket rate limiting, and cron/webhook triggers.

### D. `amux` — Headless Claude Code Supervisor
* **Link:** [amux.io/guides/claude-code-headless/](https://amux.io/guides/claude-code-headless/)
* **What it does:** Supervises non-interactive `claude -p` processes with wall-clock timeouts (`timeout 30m`), JSON/stream-json parsing (`session_id` extraction), per-task isolation, and drift detection ("Goal keeper") so unattended headless runs do not hang on permission prompts or loop endlessly.

---

## 3. Compliance, CLI Mechanics & Fresh-Session Handoff Architecture

### A. Anthropic Terms of Service & Auth Compliance
Per Anthropic's **Claude Code Legal & Compliance** docs (`code.claude.com/docs/en/legal-and-compliance`) and October 2026 subscription updates:
* **Permitted:** Shipping a companion app that invokes the **official, unmodified `claude` CLI binary** installed on the user's machine, where the user authenticates themselves via `claude login` (Pro/Max subscription or API key).
* **Prohibited:** Modifying the `claude` binary, reading/extracting `~/.claude/` OAuth tokens into custom HTTP requests, or proxying one subscription across multiple users.
* **Practical implication for Kesher Companion:** Never touch `~/.claude/` credential files. Simply spawn the user's installed `claude` executable as a child process; if `claude -p` exits with an auth error, surface a "Run `claude login` in terminal" status badge in the tray UI.

### B. Why "Fresh Short Session Per Request + Handoff" Beats Long-Lived Sessions
1. **Subscription Quota Preservation:** Claude Pro/Max plans enforce rolling 5-hour and weekly usage caps shared with `claude.ai`. A 40-turn `--resume` session re-sends 50K–120K cached/uncached tokens on *every* casual message. Starting each user message as a **fresh short `claude -p` invocation** (`--max-turns 6` for quick chat/actions, expandable up to `15` for multi-file coding) keeps input context under ~3K–6K tokens.
2. **Deterministic Handoff Packet (`handoff.json` / `HANDOFF.md`):** Instead of passing raw multi-turn transcripts via `--resume`, Kesher Companion maintains a compact rolling **Session Handoff State** in SQLite (~400–800 tokens) injected via `--append-system-prompt`:
   * **Rolling Conversation Summary** (last 5 user/assistant turns condensed),
   * **Active Workspace & Modified Files** (current project path, recent git diff summary, open tasks),
   * **Pending Approvals / Background Jobs** (any action awaiting user confirmation).
3. **Clean Process Lifecycle (`--output-format stream-json`):** Using `claude -p "<prompt>" --output-format stream-json --verbose --append-system-prompt "<handoff>"` emits real-time `tool_use`, `tool_result`, and final `result` JSON events over `stdout` so Kesher Companion can stream live progress pills ("Reading `src/router.ts`...", "Running tests...") to the phone/PC chat, enforce a hard wall-clock timeout, and terminate cleanly (`SIGINT` → `SIGTERM`) when done—leaving **zero idle Claude RAM footprint** between messages.

---

## 4. What to Take and What to Leave for KesherAI

### What to Take
* **Official `claude -p` Subprocess Execution (`code.claude.com/docs/en/headless`):** Spawn the unmodified `claude` CLI with `--output-format stream-json` and `--append-system-prompt` (never `--system-prompt`, which strips Claude Code's built-in git/environment context).
* **Fresh Short Session + Compact SQLite Handoff Packet:** Keep each turn stateless at the CLI level by default, injecting a compact rolling summary + workspace state from SQLite, while offering an explicit **"Continue deep coding session (`--resume <id>`)"** toggle only when actively editing a multi-file repo.
* **Defense-in-Depth Directory & Permission Guardrails:** Enforce an explicit `approved_workspaces` allowlist, pass `--allowedTools` scoped to the mode (`Chat/Read-Only` vs. `Workspace Edit`), and require phone/desktop push approval before destructive shell commands outside approved directories.
* **Lightweight Background OS Service + System Tray:** Run as an auto-starting tray/menu-bar daemon (~20–35 MB RSS) reachable from both the local PC quick-chat hotkey and the user's phone over KesherAI's encrypted local-first sync / Tailscale / P2P relay.

### What to Leave
* **Leave out OAuth token scraping or custom Anthropic API wrappers:** Rely 100% on the official `claude` binary's own authentication state to remain strictly compliant with Anthropic's Consumer/Commercial ToS.
* **Leave out `--dangerously-skip-permissions` by default:** Never run unattended phone messages with unrestricted shell execution; use `--allowedTools` whitelists and interactive mobile approval prompts for write/exec operations.
* **Leave out keeping heavy Electron/Chromium windows alive in the background:** Keep Kesher Companion as a tiny native/headless daemon with a minimal tray icon, waking the full KesherAI UI only on demand.

---

## 5. Concrete Plan for KesherAI

1. **Create a Standalone `kesher-companion` Background Daemon & Tray App:**
   Build a lightweight background service (auto-start on login via OS startup/launchd/systemd) with a system tray icon showing `Claude CLI: Connected / Login Required`, active workspace, and a global quick-chat hotkey (`Alt+Space` / `Option+Space`).
2. **Implement the `ClaudeCliRunner` Subprocess Wrapper (`stream-json`):**
   Invoke the user's installed `claude` binary with `-p`, `--output-format stream-json`, `--max-turns`, `--allowedTools`, and `--append-system-prompt`. Parse stdout line-by-line to stream live tool-call status events and final responses to both PC and phone clients, guarded by a configurable execution timeout (default 3 min).
3. **Build the Rolling Handoff Memory Store in SQLite (`HandoffManager`):**
   After each completed `claude -p` run, extract `result`, `session_id`, `total_cost_usd`/`usage`, and modified files, and update a compact `<800-token` rolling handoff state (conversation digest + active project + pending tasks) injected into the next fresh `claude -p` call.
4. **Add Workspace Sandboxing & Two-Tier Permission Modes:**
   Let users configure `Approved Folders` and switch between **Safe Chat Mode** (`Read,Grep,Glob,WebSearch` only) and **Agent Build Mode** (`Edit,Write,Bash` scoped to the active project directory), routing out-of-scope actions to a one-tap Approve/Deny card on the phone or desktop overlay.
5. **Bridge Phone & PC Chat via KesherAI's Encrypted Sync Channel:**
   Expose a local authenticated WebSocket/HTTP IPC endpoint on `127.0.0.1` for the PC quick-chat overlay and connect to KesherAI's mobile app via the existing encrypted peer/relay channel (plus optional Telegram/push webhook notifications when long tasks finish while the main KesherAI desktop app is closed).

---

## 6. Language and Runtime Suitability

| Component | Recommended Language / Runtime | Rationale |
| :--- | :--- | :--- |
| **Background Daemon, Tray Icon & Process Supervisor** | **Rust** (or **Go** / lightweight **Node.js 22+ single binary**) | Rust (`tray-icon` + `tokio` + `rusqlite`) keeps idle background memory under **15–25 MB RSS** when KesherAI's main app is closed, handles child-process `stream-json` pipes cleanly, and compiles to a single tiny binary on Windows, macOS, and Linux. |
| **Quick-Chat Overlay & Mobile Companion UI** | **TypeScript + React / React Native** | Shares existing KesherAI chat bubbles, tool-progress pills, and Approve/Deny action cards across the desktop mini-window and phone app. |
| **Rolling Handoff State & Audit Log** | **SQLite (WAL mode)** | Stores rolling handoff summaries, session IDs for optional `--resume`, approved workspace paths, and full command audit logs locally with zero external dependencies. |

---

## Public Sources Named
1. **Claude Code Docs — Run Claude Code Programmatically (Headless / `-p` / `stream-json` / `--resume`)** — [code.claude.com/docs/en/headless](https://code.claude.com/docs/en/headless)
2. **Claude Code Docs — CLI Reference (`--input-format stream-json`, `--append-system-prompt`, `--allowedTools`)** — [code.claude.com/docs/en/cli-reference](https://code.claude.com/docs/en/cli-reference)
3. **Claude Code Docs — Legal and Compliance (Third-Party Wrappers & Subscription Auth Rules)** — [code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance)
4. **ClaudeFast — Claude Code Channels: Telegram, Discord & iMessage (2026)** — [claudefa.st/blog/guide/development/claude-code-channels](https://claudefa.st/blog/guide/development/claude-code-channels)
5. **`OpenACP` (`@openacp/cli`) — Self-Hosted Multi-Agent Messaging Bridge** — [dev.to/tigergethigher/how-to-control-claude-code-from-telegram-discord-or-slack-self-hosted-open-source-1jk8](https://dev.to/tigergethigher/how-to-control-claude-code-from-telegram-discord-or-slack-self-hosted-open-source-1jk8)
6. **`amux` — Claude Code Headless Mode Self-Hosting & Supervision Guide (2026)** — [amux.io/guides/claude-code-headless/](https://amux.io/guides/claude-code-headless/)
7. **Autonomee — Claude Code Terms of Service Explained (2026)** — [autonomee.ai/blog/claude-code-terms-of-service-explained/](https://autonomee.ai/blog/claude-code-terms-of-service-explained/)

Tasks: [M] Build standalone `kesher-companion` background daemon with system tray status, login-at-startup registration, and Claude CLI auth/version health check; [M] Implement `ClaudeCliRunner` spawning official `claude -p --output-format stream-json` with real-time progress streaming, `--allowedTools` scoping, and hard timeout/kill handling; [M] Build SQLite `HandoffManager` that maintains a <800-token rolling conversation/workspace handoff packet across fresh short `claude -p` sessions plus optional `--resume` deep-session mode; [S] Add approved-directory sandboxing and interactive Approve/Deny permission prompts for write/shell actions; [M] Connect `kesher-companion` to KesherAI's phone app and a lightweight desktop quick-chat overlay when the main KesherAI app is closed.

## Sources

- [Run Claude Code programmatically - Claude Code Docs](https://code.claude.com/docs/en/headless)
- [CLI reference - Claude Code Docs](https://code.claude.com/docs/en/cli-reference)
- [Legal and compliance - Claude Code Docs](https://code.claude.com/docs/en/legal-and-compliance)
- [Claude Code Channels: Telegram, Discord & iMessage - ClaudeFast](https://claudefa.st/blog/guide/development/claude-code-channels)
- [Claude Code Headless Mode Guide - amux](https://amux.io/guides/claude-code-headless/)

## Tasks

- M: Build standalone kesher-companion background daemon with system tray status, login-at-startup registration, and Claude CLI auth/version health check. (done when: kesher-companion starts on OS login, stays under 30 MB RSS when KesherAI is closed, and accurately reports Claude CLI login/version status in the tray menu.)
- M: Implement ClaudeCliRunner spawning official claude -p --output-format stream-json with real-time progress streaming, --allowedTools scoping, and hard timeout/kill handling. (done when: Sending a prompt invokes claude -p --output-format stream-json, streams live tool-call status updates to the client, and terminates cleanly on timeout without orphan processes.)
- M: Build SQLite HandoffManager maintaining a <800-token rolling conversation/workspace handoff packet across fresh short sessions plus optional --resume mode. (done when: Consecutive fresh claude -p requests retain project context and prior turn summary via a <800-token SQLite handoff packet without ballooning input token counts.)
- S: Add approved-directory sandboxing and interactive Approve/Deny permission prompts for write/shell actions. (done when: Write or shell tool requests outside approved directories trigger a mobile/desktop Approve/Deny card before execution.)
- M: Connect kesher-companion to KesherAI's phone app and a lightweight desktop quick-chat overlay when the main KesherAI app is closed. (done when: With the main KesherAI desktop window completely closed, messages sent from the phone app or desktop hotkey execute via kesher-companion and stream responses back.)

## Language and weight

- **Rust (or Go / Node.js 22+ single binary) for Background Daemon & Tray Icon:** Rust (`tray-icon` + `tokio` + `rusqlite`) keeps idle background memory under **15–25 MB RSS** when KesherAI's main app is closed, handles child-process `stream-json` pipes cleanly, and compiles to a single native binary on Windows, macOS, and Linux.
- **TypeScript + React / React Native for Quick-Chat Overlay & Mobile Companion UI:** Shares existing KesherAI chat bubbles, tool-progress pills, and Approve/Deny action cards across the desktop mini-window and phone app.
- **SQLite (WAL mode):** Stores rolling handoff summaries, session IDs for optional `--resume`, approved workspace paths, and command audit logs locally with zero external dependencies.
- **What to measure first:** Cold-start `claude -p` time-to-first-token (TTFT) with a 600-token `--append-system-prompt` handoff packet (target <2.5 s) and idle daemon RAM footprint when KesherAI's main UI is closed (target <30 MB RSS).
