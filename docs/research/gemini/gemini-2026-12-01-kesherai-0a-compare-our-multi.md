# KesherAI 0a: compare our multi-agent…

Source: Gemini research agent's scheduled chat, read by KesherAI on 2026-12-01.

KesherAI#35 KesherAI 0a: compare our multi-agent…

Research topic: KesherAI 0a: compare our multi-agent work split (Claude lead + helper agents, PC agents OpenCode/Gemini-code/local/Antigravity/GhostCLI, research only via scheduled Gemini chats, one task inbox with a quota-aware dispatcher ordered by categories, merge requests with CI, control from the phone) to ex

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

Output rule: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

Gemini said
KesherAI#35 — Multi-Agent Work Split: Claude Lead + Heterogeneous PC Agents + Quota-Aware Inbox + Phone/CI Control
1. Executive Summary

KesherAI's proposed multi-agent work split—a Claude lead agent + helper sub-agents planning and supervising execution across heterogeneous PC workers (OpenCode, Gemini CLI, local models, Antigravity, GhostCLI), isolating research inside scheduled Gemini chats, routing work through one unified task inbox with a quota-aware, category-ordered dispatcher, opening merge requests (MRs/PRs) with CI verification, and steering/approving from the phone—aligns closely with the 2026 shift toward hierarchical, sandboxed, tool-heterogeneous agent orchestration over single-agent loops or unmoderated peer debates.

Comparing this design against leading harnesses and platforms (Claude Code sub-agents & /batch worktrees, OpenCode, Gemini CLI, Google Antigravity, OpenAI Codex CLI, cli-ghost, Kestra, and CodeAgent Mobile) shows where KesherAI's architecture is ahead and where subtle failure modes lurk:

Strong advantages: Keeping a single Task Inbox + Quota-Aware Dispatcher prevents aggressive sub-agents from starving other workflows or burning shared subscription/API quotas mid-task; isolating research in scheduled Gemini chats keeps long-context web/doc synthesis out of interactive coding windows; and requiring MRs/PRs + CI checks before merging gives a clean rollback and verification boundary.

Key pitfalls to engineer around: Multiple agents sharing a single working directory without git worktree isolation overwrite each other's edits; mixing five distinct CLIs/runtimes (Claude Code, OpenCode, Gemini CLI, Antigravity, gcli/GhostCLI) without a normalized task/artifact contract creates inconsistent status reporting and hung prompts; and phone-initiated merges/deploys need strict CI-pass gates and explicit risk tiers.

2. Competitor & Ecosystem Analysis
A. Claude Code Sub-Agents, Agent Teams & /batch Worktrees

Links: code.claude.com/docs/en/sub-agents | replicas.dev/resources/agent-orchestration

What it does: Supports Sub-agents (Markdown-defined roles in .claude/agents/ with isolated context windows, scoped tool lists, optional isolation: worktree, and condensed summary returns), Agent Teams (multiple sessions sharing a task list and peer messages, suggested at 3–5 teammates with non-overlapping files), and /batch (fanning out up to 5–30 worktree sub-agents that each open a pull request).

Constraint: /resume does not restore in-process teammates, and parallel edits in a shared checkout without worktrees cause file collisions.

B. OpenCode (anomalyco/opencode / opencode-ai)

Links: github.com/opencode-ai/opencode | ofox.ai/blog/opencode-vs-codex-cli-terminal-coding-agent-2026/ | reddit.com/r/opencodeCLI/comments/1sjh5fs

What it does: Model-agnostic terminal/desktop/IDE coding agent supporting 75+ providers via models.dev, AGENTS.md project instructions, MCP servers, LSP diagnostics, SQLite session storage, auto-compaction at ~95% context usage, and per-agent permissions & step limits (e.g., a read-only orchestrator delegating edits to specialized sub-agents with capped steps and hidden: true internal helpers).

Constraint: Requires explicit per-agent edit: deny and step caps so sub-agents do not loop or gain unintended bash/edit scope.

C. Gemini CLI & Google Antigravity

Links: geminicli.com/docs/cli/headless/ | geminicli.com/docs/cli/tutorials/automation/ | antigravity.google/product/antigravity-ide/ | aistudio.google.com/docs/antigravity-agent

What they do:

Gemini CLI: Supports non-interactive headless execution (gemini -p / stdin), --output-format json and newline-delimited streaming JSON (init, message, tool_use, tool_result, result), --approval-mode / --yolo, --include-directories, and standard exit codes (0 success, 1 error, 42 input error, 53 turn limit exceeded).

Google Antigravity: Agent-first IDE, CLI, and managed sandbox/trigger runtime operating across editor, terminal, and browser with automatic context compaction (~135K tokens), streamable HTTP MCP support, and scheduled cron triggers (client.triggers.create) with domain-allowlisted egress credentials.

D. cli-ghost (lukeslp/cli-ghost / gcli) & CodeAgent Mobile / Kestra

Links: github.com/lukeslp/cli-ghost | codeagent-mobile.com | kestra.io/resources/ai/claude-code-agents

What they do:

cli-ghost (gcli): MIT Python CLI managing Ghost CMS sites via JWT Admin API and Content API (posts, pages, tags, members, themes, webhooks, JSON export/import)—useful as a specialized publishing/content worker rather than a general code editor.

CodeAgent Mobile: Lets users supervise coding agents (Claude Code, Codex, Antigravity CLI, Copilot, Cursor) from their phone—reviewing PRs, approving diffs, redirecting tasks, and merging PRs via voice or chat with push notifications.

Kestra: Demonstrates governed agent orchestration with deterministic cron schedules, human-in-the-loop approval gates before merge/deploy, and full audit logging so local/terminal state is not lost when connections drop.

3. What to Take and What to Leave for KesherAI
What to Take

Centralized Task Inbox + Quota-Aware Priority Dispatcher: Reserve quota/concurrency slots before starting multi-step jobs, order execution by category priority (e.g., 1. User-Requested / Blocking CI Fix, 2. Active Feature PRs, 3. Scheduled Gemini Research, 4. Background Maintenance/Cleanup), and apply jittered exponential backoff + cooldowns on 429 rate limits so low-priority background work never starves active coding or phone requests.

Dedicated Worker Specialization + git worktree Isolation: Let Claude (lead + helpers) decompose tasks, review diffs, and coordinate MRs; route multi-provider/model-agnostic edits to OpenCode, Google-native/long-context/CLI tasks to Gemini CLI, sandboxed/browser/IDE/scheduled jobs to Antigravity, local/private/vision/Hebrew inference to KesherAI's local models, and Ghost CMS operations to gcli, each in an isolated git worktree or scoped workspace.

Scheduled Gemini Research Isolation: Keep research runs inside scheduled Gemini chats/triggers writing structured Markdown + sources + tasks into KesherAI's Research Library and Task Inbox rather than polluting active coding sessions.

MR/PR + CI Gate + Phone Approval Loop: Require every code worker to open/update a branch/MR and pass CI checks before KesherAI surfaces a one-tap Merge / Request Changes / Retry CI action on the phone.

What to Leave

Leave out Shared-Checkout Parallel Edits Without Worktrees: Two agents editing the same branch/files simultaneously causes merge clobbering and broken tests.

Leave out Unbounded --yolo / Auto-Merge from the Phone: Never allow autonomous agents to force-push or merge to main without passing CI and explicit human approval.

Leave out Passing Raw Multi-CLI Transcripts Between Agents: Standardize inter-agent handoffs on compact structured JSON packets (task_id, category, worktree_path, mr_url, ci_status, summary, blockers).

4. Concrete Plan for KesherAI

Define a Unified TaskItem & WorkerAdapter Schema in SQLite:
Model every job—whether from desktop chat, phone chat, or a scheduled Gemini research run—as a TaskItem with id, category (urgent_interactive, mr_ci, research, background), priority, quota_bucket (e.g., claude_sub, gemini_api, local_gpu, free_pool), worktree_path, status (queued, running, needs_approval, ci_pending, done, failed), and a compact handoff_packet.

Build the Quota-Aware, Category-Ordered Dispatcher (TaskDispatcher):
Schedule runnable tasks by (category_rank, created_at) subject to per-bucket concurrency caps (e.g., 1 active local GPU job on RTX 3090, bounded parallel cloud/CLI workers) and pre-flight quota checks/cooldowns so 429 or rate-limit events move a task to queued_backoff instead of failing the run.

Implement Native Worker Adapters for Claude Lead + PC Agents + gcli:

Claude Lead + Helpers: Uses Claude Code sub-agents/worktrees for task breakdown, architecture decisions, and MR review.

OpenCode, Gemini CLI & Antigravity Adapters: Spawn headless/CLI runs (gemini -p --output-format stream-json, opencode, Antigravity CLI/triggers) with per-agent step/turn limits, capture exit codes (0, 1, 42, 53) and stream-json events, and bind each coding task to a dedicated git worktree.

Local Model & GhostCLI (gcli) Adapters: Route private/vision/Hebrew/fast inference to KesherAI's local runtime and CMS publishing/content commands to gcli.

Ingest Scheduled Gemini Research into the Inbox & Research Library:
Parse outputs from scheduled Gemini research runs into stored reports plus normalized TaskItem entries tagged category="research", keeping heavy web/doc gathering separate from interactive coding contexts.

Wire the MR + CI Pipeline & Phone Control Console:
Have coding agents push branches and open/update MRs/PRs, poll CI check status, and push actionable cards (Approve & Merge, Send Follow-up Instruction, Pause/Cancel, Switch Worker) to KesherAI's phone UI over the encrypted sync bridge.

5. Language and Runtime Suitability
Component	Recommended Language / Runtime	Rationale
Task Inbox, Quota-Aware Dispatcher, Git Worktree Manager & CI/MR Poller	TypeScript (Node.js 22+) (or Rust for daemon/process supervisor)	Clean async scheduling, child_process / stream-json parsing across Claude Code, Gemini CLI, OpenCode, Antigravity, and gcli, and shared types with KesherAI's desktop/mobile UI.
Inbox Queue, Quota Ledger, Research Index & Audit Log	SQLite (WAL mode)	Local-first, atomic transactions for task state transitions, quota reservation/cooldown tracking, and full action history with zero external database overhead.
Phone Control UI & Live Approval/MR Cards	TypeScript + React / React Native	Shares task status badges, stream-json progress pills, diff/CI summaries, and approval buttons across phone and desktop.
Local Inference & CMS CLI Execution	C++ / CUDA (llama.cpp) & Python (cli-ghost / gcli)	Matches each underlying engine's native runtime (llama.cpp for local GPU/RAM models; Python 3.9+ for gcli).
Public Sources Named

Claude Code Docs — Create Custom Subagents — code.claude.com/docs/en/sub-agents

Replicas — Agent Orchestration: Setup, Swarms & 9 Platforms (Oct 2026) — replicas.dev/resources/agent-orchestration

OpenCode GitHub Repository (opencode-ai/opencode) — github.com/opencode-ai/opencode

Ofox — OpenCode vs Codex CLI: Terminal AI Coding Agent Compared (July 2026) — ofox.ai/blog/opencode-vs-codex-cli-terminal-coding-agent-2026/

Reddit r/opencodeCLI — Multi-Agent Orchestration & Permission/Step Limits — reddit.com/r/opencodeCLI/comments/1sjh5fs/a_multiagent_config_for_opencode_that_runs_on/

Gemini CLI Docs — Headless Mode & Automation Tutorial (March 2026) — geminicli.com/docs/cli/headless/ & geminicli.com/docs/cli/tutorials/automation/

Google Antigravity IDE & Gemini API Antigravity Agent Docs — antigravity.google/product/antigravity-ide/ & aistudio.google.com/docs/antigravity-agent

lukeslp/cli-ghost (gcli) GitHub Repository — github.com/lukeslp/cli-ghost

CodeAgent Mobile — Supervise AI Coding Agents From Anywhere — codeagent-mobile.com

Kestra — Claude Code Agents: Multi-Agent Orchestration Guide (Aug 2026) — kestra.io/resources/ai/claude-code-agents

Fast.io — AI Agent Rate Limiting Strategies & Best Practices (Feb 2026) — fast.io/resources/ai-agent-rate-limiting/

Tasks:
M — Design and migrate the unified SQLite TaskItem schema, category priority rules, and quota/cooldown ledger — How to check it is done: Tasks from chat, phone, and scheduled Gemini research persist in SQLite with category ranks, quota bucket reservations, and 429 cooldown timers.
M — Implement the quota-aware, category-ordered TaskDispatcher with isolated git worktree provisioning — How to check it is done: Higher-priority categories preempt queued background tasks, local GPU slots stay serialized, and concurrent coding tasks run in separate git worktrees without file conflicts.
L — Build worker adapters for Claude lead/helpers, OpenCode, Gemini CLI, Antigravity, local models, and gcli with normalized stream-json status and handoff packets — How to check it is done: Each adapter executes tasks with step/turn caps, parses streaming/exit status (including Gemini exit codes), and writes a structured handoff packet on completion.
M — Connect scheduled Gemini research outputs into the Research Library and Task Inbox without polluting active coding sessions — How to check it is done: Scheduled Gemini research runs archive reports in the Research Library and enqueue follow-up tasks in the inbox while leaving active coding session contexts untouched.
M — Build the MR/CI status tracker and phone control approval UI (Approve & Merge, Follow-up, Cancel) — How to check it is done: Phone UI displays live task progress, MR branch/CI pass/fail badges, and executes user approval or follow-up instructions against the PC dispatcher.
