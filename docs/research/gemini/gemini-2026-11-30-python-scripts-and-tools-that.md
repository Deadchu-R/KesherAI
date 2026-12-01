# Python scripts and tools that save Claude tokens

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said Schedule this task: run it once tonight at 02:15 (Israel time). Title the chat exactly as the next l…

Schedule this task: run it once tonight at 02:15 (Israel time). Title the chat exactly as the next line.

KesherAI research: Python scripts and tools that save Claude tokens

People share "a Python script that saves Claude tokens" (Claude Code / Claude app, Nov 2026). Find which scripts/tools these are (GitHub repos, posts): what each does (prompt compression, context trimming, caching, summarising files, routing to cheaper models, output-style tricks), measured savings, risks (terms of service, quality loss, security of running them), and which ideas a local-first app could use to save tokens for its users and for cloud models.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React) that also talks to cloud models.

Output: 1) a short report with sources (links); 2) "Language and weight"; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

I'll have your KesherAI research: Python scripts and tools that save Claude tokens ready for you by 2:15 AM tonight (Monday, November 30, 2026, Israel time).

I'll send you a notification in the mobile app at your scheduled time. You can view or edit your scheduled actions at any time in the left side navigation bar under "Scheduled".

KesherAI research: Python scripts and tools that save Claude tokens
Completed

You said


Gemini said
KesherAI research: Python scripts and tools that save Claude tokens
ran on 30 November at 1:43
1. Research Report: Claude Token-Saving Scripts & Tools (November 2026)

By late 2026, the viral "Python script that saves Claude tokens" meme on X/Reddit and GitHub has evolved from single-file scripts into Claude Code plugins, local HTTP proxies, and CLI hooks. Because Claude Code re-sends the entire conversation history, system prompt, and MCP tool schemas on every turn, community tooling targets five distinct waste vectors:

Key Tools & Repositories

alexgreensh/token-optimizer (Python Hook Suite & Plugin)

Link: github.com/alexgreensh/token-optimizer

Mechanism: A zero-dependency local Python (measure.py) hook suite and Claude Code plugin. It audits startup bloat (CLAUDE.md, MEMORY.md, unused skills/MCPs), enforces cache-safe compaction checkpoints (saving state before auto-compact and restoring after), compresses multi-surface tool outputs, and recommends task-appropriate model/effort routing.

Measured Savings: Author A/B tests show 11%–15.7% fewer tokens on command- and search-heavy tasks, alongside major startup baseline reductions by pruning dead MCPs/skills.

microsoft/TokenEconomizer (Python Standard-Library Plugin)

Link: github.com/microsoft/TokenEconomizer (Paper: arXiv 2610.22732)

Mechanism: Experience-driven black-box cost control built purely on Python 3.10+ standard library. It uses three mechanisms across sessions: (a) Micro-skills (extracts recurring repo facts/build commands from past JSONL logs so the agent doesn't rediscover them), (b) Tool pruning (automatically drops unused tool definitions from the system prompt via deny-lists), and (c) Failure-loop guard (detects and breaks repetitive error spirals).

Measured Savings: 18.4%–30.9% lower mean cost across five agent–model combinations on SWE-Bench, while improving Pass@1 in 4 out of 5 configurations.

headroomlabs-ai/headroom (Local Compression & Cache Proxy)

Link: github.com/headroomlabs-ai/headroom

Mechanism: Runs as a local proxy between the AI client and the LLM API. Uses content-aware routing: AST-aware compression for code, SmartCrusher structural compaction for JSON, semantic compression (Kompress-v2-base) for prose, Reversible Compression (CCR) (replaces bulky text with pointers the agent can expand if needed), and strips volatile prompt elements to preserve Anthropic KV/prompt cache hits.

Measured Savings: Maintainers claim up to 33% input reduction on synthetic large-output tasks; independent benchmarks (Nov 2026) measured a more modest ~6.7% net token reduction on standard coding tasks.

Alishahryar1/free-claude-code (Python Local Model Router Proxy)

Link: github.com/Alishahryar1/free-claude-code

Mechanism: A local proxy (Python/JS) that intercepts Claude Code API requests and routes them to cheaper or free-tier providers (NVIDIA NIM, OpenRouter, DeepSeek, Gemini) or local inference engines (Ollama, LM Studio, llama.cpp), optionally chaining rtk for output compression.

Measured Savings: Up to 100% of Anthropic API spend (offloading to free tiers/local GPUs), though total token count remains unchanged.

tirth8205/code-review-graph (Python Tree-sitter + SQLite MCP)

Link: github.com/tirth8205/code-review-graph

Mechanism: Parses repositories locally with Tree-sitter into an incremental SQLite dependency graph (functions, callers, tests). Instead of letting Claude grep and read dozens of files, it queries the graph over MCP for the minimal blast-radius slice.

Measured Savings: Benchmarks show 62% fewer tokens (44% lower cost) across multi-repo reviews; one benchmark reduced a 208,821-token corpus query down to ~3,190 tokens.

JuliusBrussee/caveman & DietrichGebert/ponytail (Output-Style & Prompt Compression Plugins)

Links: github.com/JuliusBrussee/caveman | github.com/DietrichGebert/ponytail

Mechanism: caveman injects terse, articles-dropped output constraints ("why use many token when few") and includes /caveman-compress to rewrite CLAUDE.md files into dense shorthand (~33%–46% smaller memory files). ponytail enforces minimal diff implementations and strict test scoping.

Measured Savings: While caveman advertises ~65% output reduction, independent testing (JetBrains/MindStudio, Oct–Nov 2026) measured ~8.5% real-world output savings for caveman and ~10% overall task cost reduction for ponytail.

rtk-ai/rtk (Rust CLI PreToolUse Hook) & leonelRos/Claude-token-tool (Python Audit Script)

Links: github.com/rtk-ai/rtk | github.com/leonelRos/Claude-token-tool

Mechanism: rtk intercepts shell commands (git status, npm test, cargo test) via a PreToolUse hook and strips passing tests/boilerplate before stdout enters the context window (advertises up to 90% shell reduction, though independent tests found negligible or negative savings on small tasks due to hook/retry overhead). Claude-token-tool is a single-file Python standard-library script that parses ~/.claude/projects/*.jsonl to pinpoint expensive prompts and cache misses.

Risks & Trade-offs

Terms of Service (ToS): Anthropic’s Consumer/Commercial ToS restricts automated scraping, account sharing, and masquerading non-Claude models as official Claude clients if bypassing subscription rate-limit mechanisms. Local pre-processors (filtering stdout, compressing CLAUDE.md) and official API routing are safe; routing a consumer Claude Pro/Max OAuth session through third-party proxies (free-claude-code or reverse-engineered session wrappers) risks account suspension.

Quality Loss & Retry Loops: Aggressive output truncation (rtk) or extreme shorthand (caveman ultra mode) can strip vital stack-trace context or cause the model to misunderstand constraints. Independent benchmarks showed that when compression causes even one extra tool-call retry, total session cost exceeds the uncompressed baseline.

Cache Invalidation: Mutating system prompts, dynamic tool lists, or early conversation turns mid-session breaks Anthropic’s prompt cache (which discounts cached reads by ~90%, e.g., $0.30/M vs $3.00/M on Sonnet). Naive compression scripts that rewrite history every turn actually increase bills.

Security & Supply Chain: Many viral "token saver" scripts register global PreToolUse hooks or run local HTTP proxies (127.0.0.1). Malicious or poorly secured forks can exfiltrate .env files, source code, or ~/.claude session tokens, or expose unauthenticated localhost ports to DNS-rebinding attacks.

Ideas for KesherAI (Local-First Electron + Node + React App)

Because KesherAI controls both the local desktop runtime (Node/SQLite/local models) and the cloud API transport layer, it can implement these optimizations natively without brittle CLI hooks:

Local SLM Pre-Filtering & Summarization: Use KesherAI’s local model runtime (or deterministic Node parsers) to summarize bulky file reads, terminal logs, and web scrapes before appending them to the cloud model payload.

Cache-Pinning Payload Architecture: Structure outbound cloud requests in Node so static system instructions, project rules, and active tool schemas sit in an immutable prefix with explicit cache breakpoints, keeping volatile state (timestamps, dynamic UI state) strictly at the tail.

AST / Dependency-Graph Context Slicing: Embed web-tree-sitter in Node/SQLite to build a local symbol graph of user workspaces, sending only relevant function/caller slices rather than full files.

Dynamic Tool & MCP Pruning: Track per-session tool usage in local storage and omit unused tool schemas from cloud payloads (or use deferred tool discovery), reclaiming thousands of baseline tokens per turn.

Hybrid Tiered Routing & Loop Detection: Route routine tasks (commit messages, file search, formatting, summarization) to local models or Haiku-class models, and implement a deterministic Node middleware that halts repetitive tool-failure loops after 2 identical errors.

Reversible Context Compression (CCR): Store full tool outputs in local SQLite/IndexedDB, send a compact summary + ref_id to the cloud model, and expose a lightweight expand_ref(ref_id) tool if the model genuinely needs the raw text.

2. Language and Weight

Language: TypeScript (Node.js main process + React renderer) as the primary implementation language, leveraging web-tree-sitter (WASM) and better-sqlite3 (or existing local storage) with zero Python runtime dependency for end users.

Weight: Medium-Heavy (~1.5–2.5 MB added bundle footprint) — dominated by web-tree-sitter WASM grammars (~1–2 MB); middleware for cache-pinning, tool-output filtering, loop guarding, and telemetry adds negligible overhead (<50 KB) and <5 ms per turn.

3. Concrete Tasks for KesherAI

S — Add Token & Cache Telemetry Ledger — Inspect outbound/inbound cloud API usage headers (input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens) in the Node API client, persist per-session cost estimates, and display a cache-hit ratio badge in the React chat footer. How to check it is done: Run a 5-turn cloud conversation and verify the UI displays accurate token counts, estimated USD cost, and a non-zero cache-hit percentage on turns 2–5.

S — Enforce Prefix Cache-Pinning in Prompt Builder — Refactor the Node prompt assembly pipeline so static system prompts, workspace instructions, and tool definitions are strictly ordered before dynamic session state and carry provider cache-control markers. How to check it is done: Unit-test two consecutive turns with changing timestamps/user messages and assert the serialized prefix hash is byte-for-byte identical and triggers cache_read_input_tokens > 0 on Anthropic API calls.

S — Implement Deterministic Failure-Loop Guard — Add middleware in the Node agent loop that hashes (tool_name, normalized_args, error_signature) and intercepts execution after 2 consecutive identical failures, injecting a concise system hint instead of letting the cloud model retry blindly. How to check it is done: Simulate a tool returning the same error 3 times in a test harness and confirm the 3rd call is blocked locally without making a cloud API request.

M — Build Pre-Payload Tool & Command Output Compressor — Create a Node filter pipeline (smart-trim) that detects output type (test logs, JSON, stack traces, directory listings) and strips passing assertions, duplicate lines, and boilerplate while saving the raw output to local disk/SQLite with a retrievable reference ID. How to check it is done: Feed a 2,000-line npm test failure log and a 500-item JSON array through the pipeline and verify output token count drops by ≥70% while preserving all error lines and full recovery via the reference ID.

M — Add Usage-Based Tool Schema Pruning — Track tool invocation frequency per workspace in local storage and automatically exclude schemas for tools unused across the last 
𝑁
N sessions (with a one-click UI toggle to re-enable). How to check it is done: Start a session in a workspace with 15 configured tools where only 3 are used historically, inspect the outbound API payload, and confirm only the 3 active tool schemas are transmitted.

L — Integrate Local Tree-sitter Workspace Graph & Hybrid Routing — Embed web-tree-sitter + SQLite to index workspace symbols/imports incrementally on file save, expose a query_code_slice context provider, and add a local-first router that delegates summarization/indexing tasks to KesherAI’s local model before escalating complex reasoning to cloud models. How to check it is done: Benchmark a multi-file bug-fix query on a 500+ file repo before and after enabling the graph + local router, confirming ≥40% reduction in cloud input tokens with equivalent patch accuracy.
