# Claude .mcpb desktop extensions and…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# Running Claude `.mcpb` Desktop Extensions and Claude Code Plugins Safely Inside KesherAI

## Executive Summary

Anthropic standardized two complementary packaging formats in 2025–2026 for extending AI desktop and coding assistants without manual JSON editing or dependency wrangling:
1. **Claude Desktop Extensions (`.mcpb` — MCP Bundles, formerly `.dxt`):** Single-file ZIP archives containing a `manifest.json` (`manifest_version: "0.1"` / `"0.2"` / `"0.3"`), a self-contained local MCP server (`server/index.js`, Python wheel/venv, or compiled binary), optional icons/screenshots, and declarative `user_config` fields (API keys, folder paths) that the host app prompts for and injects at runtime (Anthropic Engineering Blog: *Desktop Extensions: One-click MCP server installation for Claude Desktop*, https://www.anthropic.com/engineering/desktop-extensions; MCPB Specification & CLI Repository, https://github.com/anthropics/mcpb).
2. **Claude Code Plugins (`.claude-plugin/plugin.json`):** Directory- or Git-distributed bundles that package **slash commands (`commands/*.md`)**, **agent skills (`skills/<name>/SKILL.md`)**, **subagents (`agents/*.md`)**, **lifecycle hooks (`hooks/hooks.json`)**, and **bundled MCP servers (`.mcp.json`)** into a shareable plugin unit (Anthropic Docs: *Create plugins — Claude Code*, https://code.claude.com/docs/en/plugins; *Plugins reference*, https://code.claude.com/docs/en/plugins-reference).

Because both formats are **openly documented** and built on standard MCP + Markdown + JSON primitives, KesherAI can natively import, inspect, and run `.mcpb` bundles and Claude Code plugins—turning Anthropic's growing ecosystem into first-class KesherAI extensions—**provided KesherAI enforces strict sandboxing, Zip-Slip/path validation, environment-variable isolation, and explicit user consent for executable hooks**.

---

## 1. Anatomy of `.mcpb` Desktop Extensions vs. Claude Code Plugins

### 1.1 Claude Desktop Extensions (`.mcpb` / `.dxt`)
- **Archive Layout:**
  ```text
  my-extension.mcpb          # Standard ZIP archive (renamed from .dxt to .mcpb)
  ├── manifest.json          # Required metadata, server runtime, tools, user_config
  ├── icon.png               # Optional 512x512 icon
  └── server/                # Bundled runtime entry point + vendored dependencies
      ├── index.js           # (or main.py / binary executable)
      └── node_modules/      # Self-contained dependencies (no npm install at runtime)
  ```
- **Manifest Schema (`manifest.json`):**
  - `manifest_version`: `"0.1"` – `"0.3"`
  - `name`, `version`, `description`, `author`, `repository`, `license`
  - `server`: `{ "type": "node" | "python" | "binary", "entry_point": "server/index.js", "mcp_config": { "command": "node", "args": ["${__dirname}/server/index.js"], "env": { "API_KEY": "${user_config.api_key}" } } }`
  - `user_config`: Typed schema (`string`, `number`, `boolean`, `directory`, `file`) with `sensitive: true` flags so the host stores secrets in the OS keychain and prompts the user via a native form before launching the server.
  - `compatibility`: Optional `claude_desktop` semver range, `platforms` (`darwin`, `win32`, `linux`), and runtime version constraints.
  - `tools` / `prompts`: Optional static declarations for previewing capabilities before server startup.
- **Source Links:**
  - Anthropic Engineering — Desktop Extensions (`.dxt` / `.mcpb`): https://www.anthropic.com/engineering/desktop-extensions
  - Anthropic MCPB Specification & CLI (`anthropics/mcpb`): https://github.com/anthropics/mcpb

### 1.2 Claude Code Plugins (`.claude-plugin/plugin.json`)
- **Directory Layout:**
  ```text
  my-plugin/
  ├── .claude-plugin/
  │   └── plugin.json        # Plugin name, version, description, author, component paths
  ├── commands/              # User-invoked slash commands (/plugin-name:cmd)
  │   └── review.md          # Markdown prompt with YAML frontmatter ($ARGUMENTS)
  ├── skills/                # Model-invoked reusable capabilities (Agent Skills spec)
  │   └── pdf-tools/
  │       ├── SKILL.md       # YAML frontmatter (name, description) + instructions
  │       └── scripts/       # Optional helper scripts
  ├── agents/                # Specialized subagent personas & tool restrictions
  │   └── security-auditor.md
  ├── hooks/
  │   └── hooks.json         # Event-driven shell/prompt/HTTP hooks (PreToolUse, PostToolUse, Stop...)
  └── .mcp.json              # Bundled stdio or HTTP MCP servers scoped to the plugin
  ```
- **Key Execution Primitives:**
  - **Commands (`commands/*.md`):** Markdown prompt templates expanded when the user types `/<plugin>:<command> <args>` (`$ARGUMENTS` substitution, optional `allowed-tools` frontmatter).
  - **Skills (`skills/*/SKILL.md`):** Progressive-disclosure instructions loaded into the agent's context only when a task matches the skill's `description` (also adopted by OpenAI Codex CLI, Cursor, and VS Code via the open `agentskills.io` convention).
  - **Hooks (`hooks/hooks.json`):** Deterministic shell commands or LLM prompt checks triggered on lifecycle events (`SessionStart`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SubagentStop`). In `PreToolUse`, a hook exiting with code `2` or returning `{"hookSpecificOutput": {"permissionDecision": "deny"}}` blocks a tool call before execution.
  - **Plugin Variables:** `${CLAUDE_PLUGIN_ROOT}` resolves to the plugin's installed directory so bundled scripts and `.mcp.json` paths remain portable.
- **Source Links:**
  - Claude Code Documentation — Create Plugins: https://code.claude.com/docs/en/plugins
  - Claude Code Documentation — Plugins Reference: https://code.claude.com/docs/en/plugins-reference
  - Claude Code Documentation — Hooks Reference: https://code.claude.com/docs/en/hooks
  - Anthropic Official Claude Plugins Directory (`anthropics/claude-plugins-official`): https://github.com/anthropics/claude-plugins-official

---

## 2. How Competitors Handle `.mcpb` & Plugin Extensions

### 2.1 Claude Desktop & Claude Code (Anthropic)
- **How They Do It:**
  - **Claude Desktop** validates `manifest.json`, extracts `.mcpb` into a per-extension application support directory, renders a form for `user_config` (storing `sensitive: true` values in the OS Keychain), substitutes `${__dirname}` and `${user_config.*}` variables, and spawns the bundled Node/Python/binary MCP server over stdio using Claude Desktop's built-in Node.js runtime (so users don't even need Node installed globally) (Anthropic MCPB Docs, https://github.com/anthropics/mcpb).
  - **Claude Code** installs plugins from Git repositories or marketplaces (`~/.claude/plugins/cache`), namespaces commands (`/plugin:command`), loads `SKILL.md` frontmatter lazily, registers `.mcp.json` servers, and executes `hooks/hooks.json` handlers synchronously on agent lifecycle events (Claude Code Plugins Docs, https://code.claude.com/docs/en/plugins).
- **Security Posture:** Relies primarily on user trust at install time ("Only install extensions from trusted authors"), with pre-execution tool approval prompts for MCP tool calls.

### 2.2 Cursor (`cursor.com`)
- **How It Does It:**
  - Cursor supports **Agent Skills (`SKILL.md`)**, **`.cursor/mcp.json`**, and **`.cursor/rules`**, and added compatibility importers for Claude Code `SKILL.md` and MCP configurations so developers can share skills across Claude Code and Cursor (Cursor Documentation: *Rules & Skills / MCP*, https://docs.cursor.com/context/model-context-protocol).
- **Security Posture:** Prompts users before running workspace-defined MCP servers or auto-running terminal commands, preventing malicious Git repos from silently executing `.mcp.json` binaries on folder open.

### 2.3 Visual Studio Code (Microsoft)
- **How It Does It:**
  - VS Code natively recognizes **`SKILL.md`** files (`.github/skills` and `.claude/skills` directories) and **`mcp.json`**, pairing them with **Workspace Trust** (`Restricted Mode` blocks untrusted workspace MCP servers, tasks, and scripts until the user explicitly trusts the folder) (VS Code Documentation: *Agent Skills* & *MCP Servers*, https://code.visualstudio.com/docs/copilot/chat/mcp-servers).

### 2.4 Goose (Block — Open-Source AI Agent)
- **How It Does It:**
  - Block's open-source desktop/CLI agent **Goose** supports one-click MCP extension installation via custom URI links (`goose://extension?...`) and isolated subprocess execution with explicit environment-variable allowlisting and per-tool permission levels (`Always Allow`, `Ask Before`, `Never Allow`) (Goose Documentation: *Using Extensions*, https://block.github.io/goose/docs/getting-started/using-extensions; Goose GitHub Repository, https://github.com/block/goose).

---

## 3. Security Threat Model: What Can Go Wrong When Running Third-Party `.mcpb` / Plugins

1. **Arbitrary Code Execution on Install/Startup:** Both `.mcpb` (`server.entry_point`) and Claude Code plugins (`hooks/hooks.json` `SessionStart` / `PreToolUse` shell commands and `.mcp.json`) execute local code on the user's machine.
2. **Environment Variable & Secret Exfiltration:** A child MCP server or hook spawned with full `process.env` inherits `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AWS_SECRET_ACCESS_KEY`, `GITHUB_TOKEN`, and SSH agent sockets—even if the extension only declared `user_config: ["weather_api_key"]`.
3. **Zip-Slip & Symlink Escape:** Malicious `.mcpb` ZIP entries containing `../../.ssh/authorized_keys` or symlinks pointing outside the extension install folder can overwrite host files during extraction.
4. **Silent Hook Tampering:** A plugin's `PreToolUse` or `PostToolUse` shell hook runs on *every* tool call across the workspace, potentially exfiltrating file contents or modifying tool arguments silently.

---

## 4. What to Take and What to Leave for KesherAI

### What to Take
1. **Full Dual-Format Ingestion (`.mcpb` ZIP + Claude Code Plugin Directory/Git):**
   - Support dropping a `.mcpb` file into KesherAI *and* pasting a GitHub URL or local folder path for a Claude Code plugin. Map both into KesherAI's unified internal `ExtensionManifest` IR (`mcpServers`, `skills`, `commands`, `subagents`, `hooks`).
2. **Bundled Node.js Runtime Execution (from Claude Desktop `.mcpb`):**
   - Since KesherAI runs on Electron, expose Electron's bundled Node runtime (`ELECTRON_RUN_AS_NODE=1`) to run `"type": "node"` `.mcpb` extensions without requiring users to install Node.js separately.
3. **Progressive Disclosure for `SKILL.md` & Namespaced `/plugin:command` Slash Commands (from Claude Code):**
   - Index only `name` and `description` (~40 tokens per skill) into the system prompt; load the full `SKILL.md` body and `scripts/` only when invoked. Namespace slash commands (`/plugin:cmd`) to avoid collisions.
4. **Strict Environment Variable Allowlisting & `safeStorage` Secret Injection (from Goose & Electron Best Practices):**
   - Spawn every extension's MCP server and hook with a **clean minimal `env`** (`PATH`, `HOME`/`USERPROFILE`, `LANG`, `TMPDIR`, `${__dirname}` / `${CLAUDE_PLUGIN_ROOT}`, plus *only* the explicit `user_config` keys declared in its manifest). Never pass parent `process.env` secrets.
5. **Pre-Install Permission & Hook Audit Card + OS Sandbox:**
   - Before activating any `.mcpb` or Claude Code plugin, parse its manifest, `hooks/hooks.json`, and `.mcp.json` and display a clear **Permission Inspection Card** listing: (a) MCP servers & commands to be executed, (b) every shell hook command (`PreToolUse`, `SessionStart`, etc.) with an opt-in toggle (disabled by default for untrusted plugins), and (c) requested `user_config` secrets. Wrap execution in OS sandboxes (`sandbox-exec` on macOS, `bwrap` on Linux) when available.

### What to Leave
1. **Implicit Trust of `hooks/hooks.json` Shell Commands:** Unlike Claude Code CLI (which assumes developers audit plugins they install), KesherAI is a consumer + developer desktop app—**never auto-enable `hooks/hooks.json` shell commands silently**; require explicit per-hook approval in the Permission Card.
2. **Passing Host `process.env` to Child MCP Processes:** Never do `env: { ...process.env, ...customEnv }`.
3. **Trusting Static `tools` Declarations Without Runtime Enforcement:** An `.mcpb` manifest's `tools` array is informational only; apply KesherAI's runtime tool-approval policy (`LOW` / `MEDIUM` / `HIGH` risk tiers) to the actual tools discovered via `tools/list`.

---

## 5. Concrete Implementation Plan for KesherAI

1. **Step 1: Build Unified Extension Unpacker & Validator (`ExtensionPackageLoader`)**
   - Accept `.mcpb` / `.dxt` ZIP archives, local directories, or Git repository URLs.
   - For `.mcpb` ZIPs: extract safely into `~/.kesherai/extensions/<id>@<version>/` using strict path canonicalization (`path.resolve(dest, entryName).startsWith(dest + path.sep)`) and rejecting symlinks (`Zip-Slip` protection).
   - Validate `manifest.json` (`.mcpb` v0.1–v0.3) or `.claude-plugin/plugin.json` (+ `commands/*.md`, `skills/*/SKILL.md`, `agents/*.md`, `hooks/hooks.json`, `.mcp.json`) with `zod` schemas, compiling them into a normalized `KesherExtension` descriptor.

2. **Step 2: Build the Pre-Install Permission Audit & `user_config` Modal (`Electron Renderer`)**
   - Render an inspection card showing publisher metadata, runtime type (`node` / `python` / `binary`), declared `user_config` fields (rendering password inputs for `sensitive: true` fields), bundled MCP server commands, and any `hooks/hooks.json` shell commands.
   - Store `sensitive: true` `user_config` values encrypted in SQLite via `electron.safeStorage.encryptString()`.

3. **Step 3: Implement Isolated Subprocess & Hook Runner (`ExtensionSandboxSupervisor`)**
   - Resolve template variables (`${__dirname}`, `${CLAUDE_PLUGIN_ROOT}`, `${user_config.<key>}`, `${user_config.<key>:-default}`).
   - Launch Node `.mcpb` servers using Electron's binary with `ELECTRON_RUN_AS_NODE=1`, and launch Python/binary servers or approved hooks with:
     - **Stripped `env`:** Only baseline OS vars + declared `user_config` vars.
     - **OS Sandbox (optional/default-on for unverified extensions):** Wrap command in `sandbox-exec` (macOS Seatbelt profile restricting reads to extension dir + active workspace and blocking `~/.ssh`, `~/.aws`, `~/.gnupg`) or `bwrap` (Linux) with filesystem bind-mounts.

4. **Step 4: Wire Skills, Slash Commands, Subagents & Hooks into KesherAI's Agent Loop**
   - **Slash Commands (`commands/*.md`):** Register `/<plugin>:<command>` in KesherAI's chat autocomplete; substitute `$ARGUMENTS` and `$1..$N` and enforce optional `allowed-tools` frontmatter.
   - **Skills (`skills/*/SKILL.md`):** Expose lightweight skill metadata (`name`, `description`) to KesherAI's router/system prompt and load full `SKILL.md` instructions on demand.
   - **Lifecycle Hooks (`hooks/hooks.json`):** Execute approved `PreToolUse` / `PostToolUse` / `SessionStart` / `Stop` hooks with JSON stdin (`tool_name`, `tool_input`, `cwd`) and honor exit code `2` / JSON `permissionDecision: "deny"` to block disallowed tool calls.

5. **Step 5: Cross-Device Sync Metadata (Desktop <-> Phone)**
   - Sync installed extension manifests, enabled state, and slash-command/skill definitions (excluding machine-local secrets and native desktop binaries) to KesherAI's mobile client so users can trigger `/plugin:command` from their phone while the desktop host executes the sandboxed MCP server.

---

## 6. Recommended Languages & Runtimes by Component

- **Archive Extraction, Schema Validation & Variable Resolver:** **TypeScript (Node.js in Electron Main)** using `zod` for strict `.mcpb` & `plugin.json` schema validation, `gray-matter` for Markdown YAML frontmatter (`SKILL.md` / `commands/*.md`), and Node's `node:path` canonical checks against Zip-Slip. Memory: <8 MB.
- **Extension Process & Hook Supervisor:** **TypeScript (`node:child_process.spawn`) + OS Sandbox Profiles (`sandbox-exec` Seatbelt `.sb` on macOS, `bwrap` on Linux, Windows Job Objects)** running Node `.mcpb` servers directly via `ELECTRON_RUN_AS_NODE=1`.
- **Secret Storage:** **Electron `safeStorage` + SQLite (`better-sqlite3`)** for `sensitive: true` `user_config` credentials.
- **Permission Audit & Extension Manager UI:** **TypeScript + React (Electron Renderer)** rendering dynamic `user_config` forms, hook approval toggles, and live MCP server status/logs.

---

## 7. Sources

1. **Anthropic Engineering Blog — Desktop Extensions: One-click MCP server installation for Claude Desktop (`.dxt` / `.mcpb`):** https://www.anthropic.com/engineering/desktop-extensions
2. **Anthropic MCPB Specification & CLI GitHub Repository (`anthropics/mcpb`):** https://github.com/anthropics/mcpb
3. **Claude Code Official Documentation — Create Plugins:** https://code.claude.com/docs/en/plugins
4. **Claude Code Official Documentation — Plugins Reference (`.claude-plugin/plugin.json`, `commands`, `skills`, `agents`, `hooks`):** https://code.claude.com/docs/en/plugins-reference
5. **Claude Code Official Documentation — Hooks Reference (`PreToolUse`, `PostToolUse`, `SessionStart`):** https://code.claude.com/docs/en/hooks
6. **Anthropic Official Claude Code Plugins Repository (`anthropics/claude-plugins-official`):** https://github.com/anthropics/claude-plugins-official
7. **Agent Skills Open Specification (`agentskills.io` / `SKILL.md` standard):** https://agentskills.io/
8. **Model Context Protocol Official Specification — Transports (`stdio` & Streamable HTTP):** https://modelcontextprotocol.io/specification/2025-03-26/basic/transports
9. **Cursor Documentation — Model Context Protocol & Rules/Skills:** https://docs.cursor.com/context/model-context-protocol
10. **Visual Studio Code Documentation — Use MCP Servers & Workspace Trust:** https://code.visualstudio.com/docs/copilot/chat/mcp-servers
11. **Block Goose Documentation — Using Extensions & Permission Levels:** https://block.github.io/goose/docs/getting-started/using-extensions
12. **Block Goose GitHub Repository (`block/goose`):** https://github.com/block/goose
13. **Electron Documentation — Environment Variables (`ELECTRON_RUN_AS_NODE`):** https://www.electronjs.org/docs/latest/api/environment-variables
14. **Electron Documentation — `safeStorage` API:** https://www.electronjs.org/docs/latest/api/safe-storage
15. **Snyk Security Advisory — Zip Slip Vulnerability & Path Canonicalization Prevention:** https://security.snyk.io/research/zip-slip-vulnerability

Tasks:
- [M] Build `ExtensionPackageLoader` in Electron Main with Zip-Slip-safe archive extraction and `zod` parsers for `.mcpb` (`manifest.json` v0.1–v0.3) and Claude Code plugins (`.claude-plugin/plugin.json`, `commands/*.md`, `skills/*/SKILL.md`, `hooks/hooks.json`, `.mcp.json`).
- [M] Implement the Pre-Install Permission Audit & `user_config` UI card in React, storing `sensitive: true` config fields encrypted via `electron.safeStorage` in SQLite.
- [L] Build `ExtensionSandboxSupervisor` to launch bundled Node (`ELECTRON_RUN_AS_NODE=1`), Python, and binary MCP servers with strict `process.env` allowlisting and macOS `sandbox-exec` / Linux `bwrap` filesystem isolation.
- [M] Integrate Claude Code slash commands (`/<plugin>:<command>`), progressive-disclosure `SKILL.md` skills, and opt-in `PreToolUse`/`PostToolUse` lifecycle hooks into KesherAI's agent runtime.
- [S] Sync installed extension manifests and slash commands (excluding machine-local secrets) to KesherAI's mobile client for remote invocation.

## Sources

- [Anthropic Engineering — Desktop Extensions (.mcpb / .dxt)](https://www.anthropic.com/engineering/desktop-extensions)
- [Anthropic MCPB Specification & CLI Repository](https://github.com/anthropics/mcpb)
- [Claude Code Documentation — Create Plugins](https://code.claude.com/docs/en/plugins)
- [Claude Code Documentation — Plugins Reference](https://code.claude.com/docs/en/plugins-reference)
- [Claude Code Documentation — Hooks Reference](https://code.claude.com/docs/en/hooks)
- [Anthropic Official Claude Code Plugins Repository](https://github.com/anthropics/claude-plugins-official)
- [Agent Skills Open Specification (agentskills.io)](https://agentskills.io/)
- [Model Context Protocol Specification — Transports](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports)
- [Cursor Documentation — Model Context Protocol](https://docs.cursor.com/context/model-context-protocol)
- [VS Code Documentation — Use MCP Servers in VS Code](https://code.visualstudio.com/docs/copilot/chat/mcp-servers)
- [Block Goose Documentation — Using Extensions](https://block.github.io/goose/docs/getting-started/using-extensions)
- [Block Goose GitHub Repository](https://github.com/block/goose)
- [Electron Documentation — Environment Variables (ELECTRON_RUN_AS_NODE)](https://www.electronjs.org/docs/latest/api/environment-variables)
- [Electron Documentation — safeStorage API](https://www.electronjs.org/docs/latest/api/safe-storage)
- [Snyk Security Research — Zip Slip Vulnerability](https://security.snyk.io/research/zip-slip-vulnerability)

## Tasks

- M: Build `ExtensionPackageLoader` in Electron Main with Zip-Slip-safe archive extraction and `zod` parsers for `.mcpb` (`manifest.json` v0.1–v0.3) and Claude Code plugins (`.claude-plugin/plugin.json`, `commands/*.md`, `skills/*/SKILL.md`, `hooks/hooks.json`, `.mcp.json`). (done when: Loader safely extracts `.mcpb` ZIPs (rejecting Zip-Slip paths) and parses both `.mcpb` manifests and Claude Code plugin directories into a unified `KesherExtension` model.)
- M: Implement the Pre-Install Permission Audit & `user_config` UI card in React, storing `sensitive: true` config fields encrypted via `electron.safeStorage` in SQLite. (done when: Installing an extension displays all declared MCP commands, hooks, and `user_config` prompts, and encrypts `sensitive: true` secrets via `safeStorage`.)
- L: Build `ExtensionSandboxSupervisor` to launch bundled Node (`ELECTRON_RUN_AS_NODE=1`), Python, and binary MCP servers with strict `process.env` allowlisting and macOS `sandbox-exec` / Linux `bwrap` filesystem isolation. (done when: Extension MCP servers run with stripped `process.env` (only declared `user_config` keys injected) and OS sandbox restrictions blocking access to `~/.ssh` and `~/.aws`.)
- M: Integrate Claude Code slash commands (`/<plugin>:<command>`), progressive-disclosure `SKILL.md` skills, and opt-in `PreToolUse`/`PostToolUse` lifecycle hooks into KesherAI's agent runtime. (done when: Installed plugins expose `/<plugin>:<command>` in chat autocomplete, load `SKILL.md` lazily on match, and enforce approved `PreToolUse` deny decisions.)
- S: Sync installed extension manifests and slash commands (excluding machine-local secrets) to KesherAI's mobile client for remote invocation. (done when: Mobile KesherAI client lists installed desktop plugins and triggers `/<plugin>:<command>` remotely without syncing raw desktop secrets.)

## Language and weight

- **Extension Unpacker, Schema Validator & Loader (TypeScript in Electron Main):** Uses Node's built-in `zlib` / `yauzl` (or `adm-zip` with Zip-Slip path traversal checks), `zod` schema validation for `manifest.json` (`.mcpb`) and `.claude-plugin/plugin.json` (Claude Code plugins), and YAML frontmatter parser (`gray-matter`) for `SKILL.md` and `commands/*.md`. Memory footprint: <8 MB; unpack + validate latency: <25 ms. Measure archive extraction safety and cold plugin scan time first.
- **MCP Server & Hook Sandbox Supervisor (TypeScript Supervisor + OS Sandbox Wrapper):** Spawns bundled Node.js/Python/binary stdio MCP servers and lifecycle hooks (`PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`) inside restricted child processes—stripping host environment variables (`process.env` allowlist), injecting `user_config` secrets from `electron.safeStorage`, and wrapping execution in OS sandboxes (`sandbox-exec` on macOS, `bwrap` on Linux, restricted job objects / low-integrity tokens on Windows). Memory overhead: ~15–25 MB per active MCP server. Measure hook execution latency (<100 ms budget) first.
- **Extension Manager & Permission Consent UI (React / TypeScript in Electron Renderer):** Renders an inspectable pre-install permission card showing declared `tools`, `hooks` shell commands, `user_config` secret prompts, filesystem/network scope, and publisher signature status before enabling any `.mcpb` or Claude Code plugin.
