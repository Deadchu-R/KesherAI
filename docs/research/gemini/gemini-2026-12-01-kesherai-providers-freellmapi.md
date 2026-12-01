# KesherAI providers: FreeLLMAPI (github…

Source: Gemini research agent's scheduled chat, read by KesherAI on 2026-12-01.

KesherAI#26 KesherAI providers: FreeLLMAPI (github…

Research topic: KesherAI providers: FreeLLMAPI (github tashfeenahmed/freellmapi) as an extra free provider for non-private tasks — which free tiers it pools, their real limits and data/training terms, failover quality, security of its install and signed catalog, vs LiteLLM/OpenRouter free models, and how KesherAI's

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

Output rule: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

Gemini said
FreeLLMAPI (tashfeenahmed/freellmapi) as an Extra Free Provider for KesherAI
Executive Summary

FreeLLMAPI ([github.com/tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi)) is an MIT-licensed, single-user, local-first Node.js/TypeScript proxy that aggregates user-supplied free-tier API keys across up to 87–102 providers and 1,300–1,638 model endpoints behind a unified OpenAI/Anthropic-compatible /v1 endpoint ([http://127.0.0.1:3001/v1](http://127.0.0.1:3001/v1)). It does not mint free inference credits; instead, it wraps the user's own free-tier provider accounts with local AES-256-GCM key storage, an in-memory + SQLite RPM/RPD/TPM/TPD ledger, a Thompson-sampling contextual bandit router, and a signed model catalog feed.

For KesherAI—an open-source, local-first desktop/mobile AI app with chat, media generation, coding agents, and an approving Chrome side-panel bridge ([github.com/Deadchu-R/KesherAI](https://github.com/Deadchu-R/KesherAI))—FreeLLMAPI is valuable strictly as an opt-in, explicitly labeled "Non-Private / Experimental Free Pool" provider for background research, public web summarization, and non-sensitive coding tasks. It is unsuitable for private local files, proprietary codebases, or guaranteed-SLA workflows because most upstream free tiers retain prompts for model training, enforce tight token-per-minute (TPM) ceilings that throttle multi-turn coding agents, and suffer predictable late-day intelligence degradation as frontier free quotas exhaust before UTC midnight.

1. Competitor & Ecosystem Analysis
A. FreeLLMAPI ([github.com/tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi))

Repository & Catalog: github.com/tashfeenahmed/freellmapi | freellmapi.co/models | Architecture Docs (docs/en/architecture/00-high-level-index.md)

What it does: Runs locally (Node 20+ Express server, ~40 MB RSS at idle, Docker container, or Electron tray app) and exposes /v1/chat/completions, /v1/responses, /v1/messages (Anthropic wire format), /v1/embeddings, and /mcp (Streamable HTTP). Users paste their own free-tier API keys into a local SQLite database (better-sqlite3, AES-256-GCM encrypted) and receive a single local bearer token (freellmapi-...).

Catalog Monetization: The router code is 100% MIT-licensed and free forever. Twice daily, it pulls a signed model catalog from freellmapi.co verified against a pinned Ed25519 public key embedded in the binary/source. Free users receive a monthly snapshot (~30 days behind, trailing by ~300–323 models); an optional Premium feed ($19/yr or $49 lifetime via Stripe) delivers same-day quota adjustments, wire-format fixes, and newly launched free models.

B. OpenRouter Free Models & :free Router

Links: openrouter.ai/docs/faq | openrouter.ai/docs/guides/privacy/provider-logging

What it does: Hosted cloud aggregator offering ~12–20 :free model variants plus an automatic openrouter/free router behind one cloud API key.

Key differences vs. FreeLLMAPI:

Zero key management vs. BYOK: OpenRouter requires zero upstream provider signups, whereas FreeLLMAPI requires creating accounts and pasting keys for each upstream provider (except anonymous commons like AI Horde or OVH AI Endpoints).

Hard account-wide daily cap: OpenRouter restricts free models to 20 RPM and 50 RPD total on unpaid accounts (raised to 1,000 RPD after purchasing at least $10 in credits). FreeLLMAPI stacks separate quotas across every provider account you connect (e.g., 1,000 RPD on Groq + 1,500 RPD on Google AI Studio + 1M tokens/day on Cerebras).

Privacy controls: OpenRouter performs zero prompt logging by default (unless opted in for a 1% discount) and supports account-level Zero Data Retention (ZDR) and "no training" routing filters—though enabling strict ZDR disqualifies most :free endpoints. FreeLLMAPI sends traffic directly from the user's machine to upstream APIs without a middleman cloud proxy, but lacks per-request ZDR policy filtering.

C. LiteLLM Proxy & Router

Links: docs.litellm.ai/docs/proxy/reliability | docs.litellm.ai/docs/routing

What it does: Python-based enterprise/developer AI gateway and SDK supporting 100+ providers with declarative YAML routing, cooldowns (allowed_fails, cooldown_time), budgets, and multi-tenant virtual keys.

Key differences vs. FreeLLMAPI:

Static config vs. self-updating free catalog: LiteLLM requires manual YAML configuration of model_list, rpm, and fallbacks—it does not track daily rotating free-tier quirks, wire-format breakages, or free token budgets.

Heavier footprint: Python runtime + Postgres/Redis for full gateway features vs. FreeLLMAPI's ~40 MB Node.js + SQLite single-user footprint.

Supply-chain caution: Both ecosystems require pinning versions—note high-profile PyPI supply-chain compromises in LiteLLM's history (e.g., compromised 1.107.0 / 1.82.x releases documented in 2026 security audits), making local process isolation essential.

2. Pooled Free Tiers: Real Limits, Data/Training Terms & ToS Risks

FreeLLMAPI's headline "10.1 billion tokens/month across 87–102 providers" assumes configuring dozens of accounts—many of which are regional (e.g., Aliyun CN bindings), short-lived trial credits, or relay endpoints. In practice, ~10–14 core providers supply the bulk of usable free capacity. Based on November 2026 provider documentation and FreeLLMAPI's own Terms of Service audit (docs/en/architecture/00-high-level-index.md):

Provider	Real Free Limits (Late 2026)	Data & Training Policy	Proxy / ToS Status
Google AI Studio (Gemini)	5–15 RPM, 20–1,500 RPD (per project, resets midnight PT). Gemini 3.8 Flash / 3.5 Flash-Lite free; Gemini 4 Carbon & 3.1 Pro paid-only. Search grounding & Batch paid-only.	Trains on free-tier prompts/outputs outside EU/UK/EEA to improve Google products.	Caution: March 2026 ToS narrows free tier to "professional or business purposes, not for consumer use."
Groq	30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD (org-wide) on GPT-OSS 120B/20B & Qwen3.8 27B; Whisper Large v3 at 7.2K audio sec/hr.	Does not train on API data by default.	Likely OK: GroqCloud agreement permits application integration.
Cerebras	$5 trial credit (30-day expiry) after card verification; Pay-as-you-go removes daily caps (Qwen 3.8 27B up to 150K uncached TPM). No permanent auto-renewing free tier.	Does not train on API data.	Likely OK: Explicitly forbids selling/transferring keys.
Mistral (Free Mode)	Unpublished dynamic caps on RPS, TPM, and monthly tokens (the old "1B tokens/mo Experiment" & "$10/mo credit" lines were removed Oct 7, 2026).	Trains on Free Mode data unless opted out / upgraded to paid tier.	Likely OK: Permitted for personal/internal business use.
Cloudflare Workers AI	10,000 Neurons/day (resets 00:00 UTC); up to 300 RPM text generation; open-weight text, Whisper, and FLUX.2 image models.	Does not train on inference payloads.	Ambiguous: Governed by general Self-Serve Subscription Agreement; no anti-proxy clause.
NVIDIA NIM	40 RPM recurring free prototyping rate limit (credit system discontinued); no forum/free-tier RPM increases.	May retain/use free developer evaluation data per NVIDIA Developer terms.	Caution: Trial ToS §1.2/§1.4 restricts hosted NIM to "evaluation only, not production."
OpenRouter (:free)	20 RPM, 50 RPD account-wide (1,000 RPD with 
≥$10 lifetime credit purchase).	OpenRouter logs zero prompts by default, but upstream :free hosts frequently retain/train unless ZDR is enforced.	Likely OK: April 2026 ToS bars reselling/competing gateways; single-user local proxy is fine.
Ollama Cloud / OVH / AI Horde	Ollama Cloud: 1 concurrent, 5-hr session cap. OVH AI Endpoints: 2 RPM/model anonymous. AI Horde: community queue (key 0000000000).	Community/public nodes (AI Horde) offer zero privacy; prompts visible to volunteer workers.	Likely OK: Explicitly supports anonymous/commons usage.
Cohere / Z.ai / GitHub Models	GitHub Models retired July 30, 2026. Cohere Trial: ~100 RPD. Z.ai: model-dependent.	Cohere non-commercial trial logs data; Z.ai retains prompts.	Avoid / Caution: Cohere §14 forbids personal/household use; Z.ai §III.3(l) has an anti-traffic-redirect clause.

Key Privacy Finding: Independent 2026 audits (e.g., APIVALE) confirm that over 85% of aggregated free-tier endpoints retain or train on prompt data. While FreeLLMAPI itself never sees prompts on a remote server, forwarding user files or private chats through it exposes that content to upstream training pipelines.

3. Failover Quality & Multi-Turn Agent Behavior

FreeLLMAPI's routing engine (server/src/services/router.ts & lib/fallback-loop.ts) is substantially more sophisticated than naive round-robin proxies:

Thompson-Sampling Contextual Bandit: Scores every (platform, model, key) tuple across five normalized axes—reliability (
Beta
(
𝛼
,
𝛽
)
Beta(α,β) posterior sampling), observed latency (projected every 10 minutes onto a 1–10 speed rank), catalog intelligence score, and remaining quota headroom—with presets (balanced, smartest, fastest, reliable, priority).

Bounded Fallback Loop & Hedging: Retries up to 20 attempts within a 45-second wall-clock budget (fallback_time_budget_ms), aborting stalled first-byte streams (abortInFlight()), benching failing models for 10 minutes after 3 retryable errors in 15 minutes, and escalating 429/5xx key cooldowns (2 min → 10 min → 1 h → 24 h).

Tool-Call Rescue (tool-call-rescue.ts): Restricts tool-enabled requests to tool-capable catalog entries and parses plain-text JSON tool emissions back into valid OpenAI tool_calls structures.

Observability Headers: Returns X-Routed-Via, X-Fallback-Attempts, X-Fallback-Trail, and X-FreeLLM-Routing-Strategy on responses so callers know which model actually answered.

Where Failover Breaks in Practice:

Severe TPM Bottleneck on Coding Agents: Multi-turn coding agents (Claude Code, Cline, KesherAI coding workflows) send 8,000–25,000 tokens per turn. Groq's 8,000 TPM free cap rejects single large prompts immediately with HTTP 429 before inference even starts.

Diurnal Intelligence Degradation: High-intelligence free models (Gemini 3.8 Flash, DeepSeek V4, Kimi K3) carry the smallest daily quotas. They exhaust early in the day, silently downgrading the endpoint to smaller 8B–27B models until UTC midnight—breaking complex multi-file AST edits or structured JSON schemas mid-session.

Cross-Model Context Drift: Switching models mid-conversation (FREELMAPI_CONTEXT_HANDOFF=on_model_switch is off by default) causes reasoning-token and system-prompt inconsistencies across providers.

4. Security Analysis: Installation & Signed Catalog
Installation & Binary Signing

Windows Smart App Control / Antivirus Flags: The GitHub Releases .exe installer is unsigned, triggering Windows Smart App Control blocks and heuristic antivirus false positives (documented in Issues #1864, #1933, #2179) because it bundles a local HTTP proxy server. Installing via the Microsoft Store (9PBN6G8K2B7F) provides a Microsoft-signed package that passes Smart App Control and auto-updates.

macOS & Linux: macOS .dmg/.zip builds (from v0.9.0+) are Apple-signed and notarized. Linux/server deployments can run via Docker (ghcr.io/tashfeenahmed/freellmapi) or bare Node 20+, though users should inspect freellmapi.co/install.sh before piping to bash.

Local Credential Storage: Provider keys are encrypted at rest in SQLite using AES-256-GCM envelope encryption keyed by ENCRYPTION_KEY in .env, decrypted only in memory per request. The HTTP server binds to 127.0.0.1:3001 (or 31415 on desktop) by default, and /mcp can be disabled (403). However, the desktop app uses an auto-signed-in local account on localhost—meaning any local process or malicious browser script able to reach 127.0.0.1 without auth checks can consume quota unless protected by the unified bearer token.

Signed Model Catalog Supply-Chain Security

Cryptographic Verification: Catalog updates fetched from freellmapi.co are verified against a pinned Ed25519 public key compiled into the codebase; tampered or MITM'd payloads are rejected.

Residual Risk: Because the catalog defines upstream base URLs, wire adapters, and model routing metadata—and updates silently up to twice daily without user review—a compromise of the maintainer's Ed25519 signing key or freellmapi.co build pipeline could redirect traffic (and decrypted Authorization headers) to a rogue endpoint. Pinning or allowlisting upstream domains mitigates this completely.

5. What to Take and What to Leave for KesherAI
What to Take

Out-of-the-box OpenAI-Compatible Sidecar Integration: Treat FreeLLMAPI as an optional external/managed local provider (http://127.0.0.1:3001/v1) rather than re-implementing 87 provider adapters and daily catalog scraping inside KesherAI.

Bandit + Cooldown Ledger Patterns: Borrow FreeLLMAPI's design for KesherAI's own native multi-provider router—specifically tracking RPM/RPD/TPM/TPD ledgers locally, exponential cooldowns (2m → 10m → 1h → 24h), first-byte stall cancellation (abortInFlight), and X-Routed-Via response provenance badges in the chat UI.

Tool-Call Rescue Middleware: Adopt lightweight plain-text-to-tool_calls JSON extraction for open-weight models that fail native function-calling schemas.

What to Leave

Never route private or local-context tasks through FreeLLMAPI by default: Do not allow KesherAI's "Ask about this page" browser extension, local file RAG, or personal chats to auto-failover onto FreeLLMAPI's free pool, as upstream free tiers log/train on payloads.

Do not bundle unsigned .exe binaries inside KesherAI's installer: Bundling an unsigned third-party Electron/Node binary would trigger Windows Defender/Smart App Control warnings against KesherAI itself. Instead, detect an already-running FreeLLMAPI instance on 127.0.0.1:3001 / 31415 or launch it via official Docker / Microsoft Store / npx.

Do not rely on FreeLLMAPI for heavy multi-turn coding agents or media generation: Keep coding agents on dedicated high-TPM paid/local models (Ollama/LM Studio/paid APIs), and keep image/video/audio generation on dedicated providers (most free chat endpoints lack reliable media generation).

6. Concrete Implementation Plan for KesherAI

Define a Privacy Tier Tag (privacy_class) on Every KesherAI Provider:
Add local_private (Ollama, LM Studio, llama.cpp), paid_zdr (paid APIs with no training), and public_free_pool (FreeLLMAPI, OpenRouter :free) metadata to KesherAI's provider registry. Block public_free_pool providers whenever a chat or agent session attaches local files, browser page context (Alt+K), or has "Private Mode" enabled.

Add a Native FreeLLMAPI Provider Preset & Local Discovery:
In KesherAI's Settings → Providers screen, add a one-click FreeLLMAPI (Local Free Pool) preset defaulting to http://127.0.0.1:3001/v1 (with fallback probe on 127.0.0.1:31415/v1 for the desktop tray app) and a single input field for the freellmapi-... unified bearer token.

Surface Routing Provenance & Degraded-Mode Warnings in the UI:
Parse X-Routed-Via, X-Fallback-Attempts, and X-FreeLLM-Routing-Strategy headers from FreeLLMAPI responses and display a compact pill on each assistant message (e.g., via groq / qwen3.8-27b · 1 fallback) plus a subtle banner when the pool degrades to smaller fallback models.

Enforce Domain Allowlisting & Prompt-Size Guardrails on the Free Pool:
Before dispatching a request to FreeLLMAPI, check estimated input tokens; if context exceeds 6,000 tokens, warn or reroute to a high-context local/paid model so multi-turn agent loops do not hit Groq/NVIDIA 429 walls. Provide a setup guide recommending privacy-safer free keys first (Groq, Cloudflare Workers AI, OpenRouter with training disabled) and warning against Cohere/Z.ai ToS pitfalls.

Port Lightweight Cooldown Ledger & Tool-Call Rescue into KesherAI's Core Router:
Implement a shared SQLite/in-memory RPM/TPM/RPD tracker with exponential cooldowns and plain-text tool-call JSON rescue in KesherAI's native provider layer so users get resilient failover even without installing FreeLLMAPI.

7. Language & Runtime Suitability by Component
Component	Recommended Language / Runtime	Rationale
FreeLLMAPI Sidecar Runtime	Node.js 20+ (TypeScript / Express) or Docker	Native upstream runtime (~40 MB RSS); runs identically on Windows, macOS, Linux, and Android Termux without Python dependency bloat.
KesherAI Core Router, Cooldown Ledger & Tool-Call Rescue	Rust (if Tauri core) or TypeScript (if Electron/Node core)	Zero-overhead HTTP header inspection (X-Routed-Via), fast regex/JSON tool-call rescue parsing, and thread-safe SQLite/in-memory token bucket counters shared across desktop and mobile.
Desktop & Mobile Provider Settings / Provenance UI	TypeScript + React / React Native	Shares provider preset schemas, privacy-tier badges, and model-routing pills across KesherAI's desktop app, mobile app, and Chrome side-panel extension.
Local Port Discovery & Health Probe	Native OS HTTP client (Rust reqwest / JS fetch with 300ms timeout)	Non-blocking localhost ping (127.0.0.1:3001/api/ping and :31415/api/ping) at startup without spawning subprocesses or triggering OS firewall prompts.
Public Sources Named

FreeLLMAPI GitHub Repository & README (tashfeenahmed/freellmapi) — github.com/tashfeenahmed/freellmapi

FreeLLMAPI Architecture, Limitations & ToS Review — github.com/tashfeenahmed/freellmapi/blob/main/docs/en/architecture/00-high-level-index.md

FreeLLMAPI Routing & Bandit Scoring Internals — github.com/tashfeenahmed/freellmapi/blob/main/docs/en/architecture/01-routing-and-bandit-scoring.md

FreeLLMAPI Glossary & Security Policy — github.com/tashfeenahmed/freellmapi/blob/main/GLOSSARY.md & github.com/tashfeenahmed/freellmapi/security

FreeLLMAPI Official Catalog & Pricing — freellmapi.co & freellmapi.co/models

FreeLLMAPI Microsoft Store Listing & GitHub Issues (#1864, #1933) — apps.microsoft.com/detail/9pbn6g8k2b7f & github.com/tashfeenahmed/freellmapi/issues/1933

KesherAI Chrome Web Store & Public Repo Reference — chromewebstore.google.com/detail/kesherai/djdmllneijonhigocfinkkipmmocbljp (github.com/Deadchu-R/KesherAI)

OpenRouter FAQ, Rate Limits & Provider Logging Docs — openrouter.ai/docs/faq & openrouter.ai/docs/guides/privacy/provider-logging

LiteLLM Reliability & Routing Documentation — docs.litellm.ai/docs/proxy/reliability & docs.litellm.ai/docs/routing

Google AI Studio Rate Limits & 2026 Tier Breakdown — aistudio.google.com/docs/rate-limits & techpilot.ai/google-ai-studio-free-tier-limits-2026/

Groq Console Rate Limits & 2026 Token Cap Analysis — console.groq.com/docs/rate-limits & plugsky.com/articles/free-groq-api-limits

Cerebras Inference Rate Limits — inference-docs.cerebras.ai/support/rate-limits

Mistral Free Mode 2026 Limits & Policy Audit — aifreeapi.com/en/posts/mistral-api-free-tier & activepieces.com/blog/mistral-api-free-tier-limits-models-credits-2026

Cloudflare Workers AI Pricing & Limits — developers.cloudflare.com/workers-ai/platform/pricing/ & developers.cloudflare.com/workers-ai/platform/limits/

NVIDIA NIM 2026 Free Tier & Developer Forum — activepieces.com/blog/nvidia-nim-pricing-in-2026-free-tier-and-license-cost & forums.developer.nvidia.com/t/api-rate-limit-increase-for-nvidia-nim/383197

GitHub Models Retirement Notice — docs.github.com/en/github-models

APIVALE & Developers Digest 2026 Independent Audits of FreeLLMAPI — apivale.com/blog/is-freellmapi-safe-claude-code-limits/ & developersdigest.tech/blog/freellmapi-free-llm-api-claude-code-what-it-is-2026

Tasks: [S] Add privacy_class (local_private, paid_zdr, public_free_pool) metadata to KesherAI's provider schema and block public_free_pool when local files or browser page context are attached; [S] Add FreeLLMAPI local preset (127.0.0.1:3001/v1 and :31415/v1 auto-probe + unified bearer key field) in Provider Settings; [M] Parse X-Routed-Via and X-Fallback-Attempts response headers to render upstream provider/model provenance badges and degraded-mode banners in chat; [M] Implement 6K-token context pre-flight guardrails and recommended free-provider onboarding docs (highlighting Groq/Cloudflare privacy vs. Gemini/Mistral training terms); [L] Port local RPM/TPM/RPD cooldown ledger and plain-text-to-tool_calls rescue middleware into KesherAI's native multi-provider router.

You said
You said KesherAI research: batch KesherAI#25 KesherAI#24 KesherAI#23 Context: KesherAI is an open-source, l…

KesherAI research: batch KesherAI#25 KesherAI#24 KesherAI#23

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

This is a batch of 3 separate researches. Answer EACH one, in this order, each under its own heading line written exactly as given (the whole line, starting with "## KesherAI research:"):

## KesherAI research: KesherAI#25 KesherAI engines: Unreal Engine 4.27…

Research topic: KesherAI engines: Unreal Engine 4.27 editor automation for an AI agent — Python/remote control API differences vs UE5, plugin approach, what works on 4.27

2. ## KesherAI research: KesherAI#24 KesherAI engines: automating Unity VFX…

Research topic: KesherAI engines: automating Unity VFX Graph and ProBuilder from an AI agent — editor APIs, scripting, what Unity MCP/AI tools do, safe undo

3. ## KesherAI research: KesherAI#23 KesherAI agents: models talking to each…

Research topic: KesherAI agents: models talking to each other (multi-agent debate, planner/worker, critic) — how AutoGen, CrewAI, LangGraph, OpenAI Swarm, Claude sub-agents do it; what actually improves results; cost limits

Each section is a complete report on its own and ends with its "Language and weight" part and its task list, one task per line: "S — task — How to check it is done: …" (S, M or L).

Output rule for every section: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

If the output rule asks you to call kesher_submit_research, make one call per section (with that section's title), not one for the whole batch.

End the whole answer with this line alone: KesherAI batch end

Gemini said
KesherAI Research Inbox

Let Gemini use kesher submit research?

Choose to let Gemini take action on this app without asking again. Review permissions

Don't allow
Allow once
Always allow
Election info changes quickly. Verify responses with official sources.

You said


Gemini said


You said


Gemini said


You said


Gemini said


You said


Gemini said


You said


Gemini said


You said
You said KesherAI research: batch KesherAI#28 KesherAI#22 KesherAI#21 KesherAI#20 KesherAI#26 Context: Keshe…

KesherAI research: batch KesherAI#28 KesherAI#22 KesherAI#21 KesherAI#20 KesherAI#26

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

This is a batch of 5 separate researches. Answer EACH one, in this order, each under its own heading line written exactly as given (the whole line, starting with "## KesherAI research:"):

## KesherAI research: KesherAI#28 KesherAI 0a: a separate tiny 'Kesher…

Research topic: KesherAI 0a: a separate tiny 'Kesher Companion' app on the PC that keeps running when KesherAI is closed — a chat where the user talks naturally (like to Claude) from phone or PC; it runs the official Claude Code CLI signed in to the user's own subscription (fresh short session per request with hand

2. ## KesherAI research: KesherAI#22 KesherAI models: testing DeepSeek…

Research topic: KesherAI models: testing DeepSeek V4-Flash and Qwen 3.6-27B locally — sizes, quants that fit 24GB VRAM + offload, real tokens/sec, Hebrew quality, how to benchmark fairly

3. ## KesherAI research: KesherAI#21 KesherAI models: picking the ideal…

Research topic: KesherAI models: picking the ideal local model per task on an RTX 3090 (24GB) + 94GB RAM PC — current best chat/code/vision/Hebrew models, quantization, speed, how LM Studio/Ollama recommend

4. ## KesherAI research: KesherAI#20 KesherAI models: smart split of one AI…

Research topic: KesherAI models: smart split of one AI job across several home PCs (local network) — how Exo, Petals, llama.cpp RPC, distributed-llama do it, latency/bandwidth limits, what fits a 2-PC home

5. ## KesherAI research: KesherAI#26 KesherAI providers: FreeLLMAPI (github…

Research topic: KesherAI providers: FreeLLMAPI (github tashfeenahmed/freellmapi) as an extra free provider for non-private tasks — which free tiers it pools, their real limits and data/training terms, failover quality, security of its install and signed catalog, vs LiteLLM/OpenRouter free models, and how KesherAI's

Each section is a complete report on its own and ends with its "Language and weight" part and its task list, one task per line: "S — task — How to check it is done: …" (S, M or L).

Output rule for every section: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

If the output rule asks you to call kesher_submit_research, make one call per section (with that section's title), not one for the whole batch.

End the whole answer with this line alone: KesherAI batch end

Gemini said
KesherAI research: KesherAI#28 KesherAI 0a: a separate tiny 'Kesher…
1. Executive Summary

A tiny, always-on Kesher Companion daemon on the user's PC—running independently in the system tray / background service even when the main KesherAI desktop app is closed—lets the user chat naturally from their phone or PC while delegating execution to the official, unmodified Claude Code CLI (claude -p) signed in to the user's own Claude subscription.

Crucially, Anthropic's Legal and Compliance documentation ([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance)) explicitly permits wrapping the unmodified official Claude Code binary when the user authenticates directly through Anthropic's own login flow (claude login), provided the wrapper does not modify the binary, extract/intermediate OAuth credentials, or resell access. Furthermore, running a fresh short session per request with structured state handoffs (claude -p + --output-format stream-json + --max-turns + a compact SQLite/Markdown handoff packet) directly solves the two biggest failure modes of persistent headless Claude Code daemons: quadratic context-window bloat against Pro/Max subscription rolling rate limits, and orphaned background MCP/subagent state.

2. Competitor & Ecosystem Analysis

Anthropic Official Claude Code Remote Control & Channels (Telegram / Discord / iMessage):

Links: code.claude.com/docs/en/headless | code.claude.com/docs/en/cli-reference | claudefa.st/blog/guide/development/claude-code-channels

What it does: Provides Claude Mobile Remote Control (connecting the official Claude mobile app to a running terminal session) and Claude Code Channels (official plugins launched via claude --channels bridging Telegram/Discord/iMessage into a live interactive TUI session). Requires keeping a terminal open and accumulates long-session context until compaction/rate limits hit.

OpenACP (@openacp/cli):

Link: dev.to/tigergethigher/how-to-control-claude-code-from-telegram-discord-or-slack-self-hosted-open-source-1jk8

What it does: Node.js 20+ background daemon spawning official local agent CLIs (Claude Code, Codex CLI, Gemini CLI) as Agent Client Protocol (ACP) subprocesses mapped to chat threads with streaming output.

claude-code-telegram (RichardAtCT/claude-code-telegram):

Links: github.com/overwirehq/claude-code-telegram | github.com/Angusstone7/claude-code-telegram

What it does: Background daemon wrapping the official Claude Code CLI signed in to the user's Claude account with SQLite per-directory session tracking, strict directory sandboxing (APPROVED_DIRECTORY), command/path-traversal guards, and rate limiting.

amux — Headless Claude Code Supervisor:

Link: amux.io/guides/claude-code-headless/

What it does: Supervises non-interactive claude -p processes with wall-clock timeouts, stream-json parsing, per-task isolation, and drift detection so unattended headless runs never hang on permission prompts.

3. Compliance, CLI Mechanics & Fresh-Session Handoff Architecture

Anthropic Terms of Service Compliance (code.claude.com/docs/en/legal-and-compliance): Permitted when invoking the official, unmodified claude CLI binary installed on the user's PC where the user runs claude login directly. Never read or extract ~/.claude/ OAuth tokens.

Why "Fresh Short Session Per Request + Handoff" Wins:

Subscription Quota Preservation: A 40-turn --resume session re-sends 50K–120K tokens on every casual message against Pro/Max rolling 5-hour/weekly caps. Running a fresh short claude -p call per request (--max-turns 6 for chat, up to 15 for coding) keeps input context under ~3K–6K tokens.

Deterministic Handoff Packet: Store a rolling <800-token handoff state in SQLite (last 5 turns condensed + active workspace path + recent modified files + pending approvals) and inject it via --append-system-prompt (preserving Claude Code's built-in git/environment context).

Clean Process Lifecycle (--output-format stream-json --verbose): Streams live tool_use / tool_result progress events over stdout to phone/PC clients, enforces a hard wall-clock timeout (SIGINT → SIGTERM), and leaves zero idle Claude RAM footprint between messages.

4. What to Take and What to Leave for KesherAI

Take:

Official claude -p --output-format stream-json Subprocess Execution with --append-system-prompt.

Fresh Short Session + Compact SQLite Handoff Packet by default, plus an optional "Continue deep coding session (--resume <id>)" toggle for multi-file refactors.

Approved-Workspace Sandboxing & --allowedTools Scoping (Safe Chat read-only vs. Workspace Edit with phone/desktop Approve/Deny cards).

Minimal OS Tray/Service Daemon (~15–25 MB RSS) reachable from a PC quick-chat hotkey and KesherAI's mobile app over encrypted local-first sync / Tailscale / P2P relay.

Leave:

Leave out OAuth credential scraping or custom Anthropic HTTP wrappers (violates Anthropic ToS).

Leave out --dangerously-skip-permissions by default on unattended mobile prompts.

Leave out keeping heavy Electron/Chromium windows open in the background when KesherAI is closed.

5. Concrete Plan for KesherAI

Create a Standalone kesher-companion Background Daemon & Tray App: Auto-start on login (Windows Startup / macOS launchd / Linux systemd), display Claude CLI: Connected / Login Required in the tray, and register a global quick-chat hotkey (Alt+Space).

Implement ClaudeCliRunner (stream-json): Spawn the user's installed claude binary with -p, --output-format stream-json, --max-turns, --allowedTools, and --append-system-prompt, streaming real-time tool-use status events and enforcing a 3-minute hard timeout.

Build the Rolling Handoff Store (HandoffManager in SQLite): Update a <800-token rolling conversation + workspace diff summary after every claude -p run to inject into the next fresh call, while storing session_id for optional --resume.

Add Workspace Sandboxing & Two-Tier Permission Gates: Enforce approved_workspaces and route out-of-scope write/shell actions to a one-tap Approve/Deny card on phone or desktop.

Bridge Phone & PC Chat via KesherAI's Encrypted Sync Channel: Expose a local authenticated WebSocket on 127.0.0.1 for the PC quick-chat overlay and connect to KesherAI's mobile app over the existing encrypted peer/relay channel.

6. Language and weight

Rust (tray-icon + tokio + rusqlite): Best for the background daemon and tray app—keeps idle memory under 15–25 MB RSS when KesherAI is closed, manages stream-json child-process pipes cleanly, and ships as a single native binary.

TypeScript + React / React Native: Best for the desktop quick-chat overlay and mobile companion UI, reusing KesherAI's chat bubbles, tool-progress pills, and Approve/Deny cards.

SQLite (WAL mode): Stores rolling handoff packets, session IDs, approved folders, and audit logs locally with zero external dependencies.

What to measure first: Cold-start claude -p time-to-first-token (TTFT) with a 600-token --append-system-prompt handoff packet (target <2.5 s) and idle daemon RAM footprint when KesherAI's main UI is closed (target <30 MB RSS).

Public Sources Named

Claude Code Docs — Run Claude Code Programmatically (code.claude.com/docs/en/headless)

Claude Code Docs — CLI Reference (code.claude.com/docs/en/cli-reference)

Claude Code Docs — Legal and Compliance (code.claude.com/docs/en/legal-and-compliance)

ClaudeFast — Claude Code Channels: Telegram, Discord & iMessage (claudefa.st/blog/guide/development/claude-code-channels)

overwirehq/claude-code-telegram (github.com/overwirehq/claude-code-telegram)

Angusstone7/claude-code-telegram (github.com/Angusstone7/claude-code-telegram)

OpenACP (@openacp/cli) (dev.to/tigergethigher/how-to-control-claude-code-from-telegram-discord-or-slack-self-hosted-open-source-1jk8)

amux — Claude Code Headless Mode Guide (amux.io/guides/claude-code-headless/)

Autonomee — Claude Code Terms of Service Explained (autonomee.ai/blog/claude-code-terms-of-service-explained/)

Tasks:
M — Build standalone kesher-companion background daemon with system tray status, login-at-startup registration, and Claude CLI auth/version health check — How to check it is done: kesher-companion starts on OS login, stays under 30 MB RSS when KesherAI is closed, and accurately reports Claude CLI login/version status in the tray menu.
M — Implement ClaudeCliRunner spawning official claude -p --output-format stream-json with real-time progress streaming, --allowedTools scoping, and hard timeout/kill handling — How to check it is done: Sending a prompt invokes claude -p --output-format stream-json, streams live tool-call status updates to the client, and terminates cleanly on timeout without orphan processes.
M — Build SQLite HandoffManager maintaining a <800-token rolling conversation/workspace handoff packet across fresh short sessions plus optional --resume mode — How to check it is done: Consecutive fresh claude -p requests retain project context and prior turn summary via a <800-token SQLite handoff packet without ballooning input token counts.
S — Add approved-directory sandboxing and interactive Approve/Deny permission prompts for write/shell actions — How to check it is done: Write or shell tool requests outside approved directories trigger a mobile/desktop Approve/Deny card before execution.
M — Connect kesher-companion to KesherAI's phone app and a lightweight desktop quick-chat overlay when the main KesherAI app is closed — How to check it is done: With the main KesherAI desktop window completely closed, messages sent from the phone app or desktop hotkey execute via kesher-companion and stream responses back.

KesherAI research: KesherAI#22 KesherAI models: testing DeepSeek…
1. Executive Summary

Testing DeepSeek V4-Flash (DeepSeek-V4-Flash-0731, plus its September 2026 successor DeepSeek-V4.1-Flash) alongside Qwen 3.6-27B (Qwen/Qwen3.6-27B) on a 24 GB VRAM workstation (e.g., RTX 3090 / 4090) with 64–128 GB system RAM highlights the fundamental trade-off between giant sparse Mixture-of-Experts (MoE) models and frontier-grade dense models:

DeepSeek V4-Flash (284B total / ~13B active parameters, 166.9 GB native FP4+FP8 weights, 1M context) cannot fit inside 24 GB VRAM. Even at aggressive 2-bit/3-bit GGUF quants (~85–105 GB), it requires heavy CPU/RAM MoE expert offloading (-ot ".ffn_.*_exps.=CPU"), delivering ~6–12 tokens/sec decode on fast DDR5 systems—viable for asynchronous background agent jobs, but sluggish for interactive chat and impossible on 32 GB RAM machines.

Qwen 3.6-27B (27.8B dense hybrid Gated DeltaNet + Gated Attention, native multimodal vision/video, 262K context) fits 100% inside 24 GB VRAM at UD-Q4_K_XL (~16.8 GB) or IQ4_XS (~15.2 GB) with room for 32K–98K KV cache (q8_0 KV), delivering ~42–58 tokens/sec single-stream decode while beating much larger models on coding (77.2 SWE-bench Verified, 83.9 LiveCodeBench v6) and multimodal reasoning.

2. Model & Ecosystem Analysis

DeepSeek V4-Flash (DeepSeek-V4-Flash-0731 & V4.1-Flash):

Links: yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026 | geodd.io/blog/deepseek-v4-flash-size | lindy.ai/blog/deepseek-v4-flash | github.com/ggml-org/llama.cpp/issues/22319

Specs & VRAM/RAM Offload: 284B total params (304B with DSpark draft module), ~13B active/token, 166.9 GB native FP4+FP8 checkpoint, 1M context. (Replaced on DeepSeek's API on Sept 10, 2026 by V4.1-Flash—552B MoE + 196B Engram, native vision—while V4-Flash weights stay MIT-licensed on Hugging Face.) Q4_K_M (~160 GB) and Q3_K_XL (~125 GB) exceed 94–128 GB system RAM + 24 GB VRAM; only IQ2_XXS / Q2_K / IQ3_XXS (~86–105 GB) fit via CPU MoE expert offloading, yielding ~5–8 tok/s on DDR4 and ~10–14 tok/s on fast DDR5 + 24 GB VRAM (~5–7 tok/s past 128K context).

Qwen 3.6-27B (Qwen/Qwen3.6-27B & unsloth/Qwen3.6-27B-GGUF):

Links: huggingface.co/Qwen/Qwen3.6-27B | qwen.ai/blog?id=qwen3.6-27b | kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization

Specs & Quants on 24 GB VRAM: 27.8B dense parameters (3:1 hybrid Gated DeltaNet + Gated Attention), 262K native context, unified Vision-Language encoder (mmproj ~1.1 GB), preserve_thinking support. BF16 (~55.6 GB) and Q8_0 (~29.5 GB) spill to CPU and drop to ~10–14 tok/s, whereas UD-Q4_K_XL (~16.8 GB) / Q4_K_M (~16.5 GB) fit 100% in 24 GB VRAM alongside mmproj and 32K–65K q8_0 KV cache at ~42–58 tok/s decode (~1,500–2,500 tok/s prompt processing). IQ3_M (~13.2 GB) unlocks 128K+ context in 24 GB VRAM.

Hebrew Quality & Sovereign Baseline (Dicta-LM 3.0 24B):

Links: dicta.org.il/dicta-lm-3 | iiai.co.il/articles/hebrew-ai-models-2026

Findings: Qwen 3.6-27B handles Hebrew code-switching, technical English-Hebrew RAG, and RTL code comments reliably at Q4_K_M+, though morphology-heavy Hebrew (Nikud, literary register) still trails Dicta-LM 3.0 24B (Q4_K_M ~14.5 GB, Apache 2.0). DeepSeek V4-Flash at Q2_K suffers noticeable non-English morphological degradation and occasional English/Chinese token leakage.

3. How to Benchmark Locally & Fairly

Prevent Silent Windows WDDM PCIe Spillover: Lock --n-gpu-layers so VRAM Used <= 22.8 GB on a 24 GB card (nvidia-smi check), preventing silent shared-system-memory throttling.

Separate Prompt Processing (PP) from Token Generation (TG) Across Context Tiers: Measure cold-cache (--cache-reuse 0) PP and TG at 512, 8,192, and 32,768 input tokens with fixed seed (seed=42, temp=0.2).

Track Time-to-First-Visible-Token (TTFVT) & Total Wall Time: Account for hidden <think> reasoning tokens before visible output begins.

Run a 20-Task Tool-Calling & JSON Fidelity Gate: Verify structured tool-calling under every candidate quant (Q4_K_M vs. IQ3_M vs. Q2_K), as router weights and JSON schemas degrade first.

Run a Dedicated 4-Axis Hebrew Suite: Test pure Hebrew instruction following, English-Hebrew technical RAG, RTL code comments/UI strings, and Hebrew summarization/Nikud.

4. What to Take and What to Leave for KesherAI

Take:

Make Qwen 3.6-27B (UD-Q4_K_XL / Q4_K_M) the Default 24 GB Flagship for unified chat, coding, and vision/screen understanding.

Ship an Automatic GGUF Fit + Context Calculator (weights + mmproj + kv_cache(q8_0) + 1.5 GB headroom <= free_vram).

Include a Built-In 60-Second Fair Benchmark & Hebrew Quality Check in KesherAI's Model Hub.

Leave:

Leave out DeepSeek V4-Flash on <96 GB RAM / single-GPU machines (restrict to 
≥
96
–
128
 GB
≥96–128 GB RAM workstations for async background tasks).

Leave out partial CPU offloading on dense 27B+ models (step down quant Q8_0 → Q4_K_M → IQ3_M instead of spilling dense layers to RAM).

5. Concrete Plan for KesherAI

Implement ModelFitCalculator.ts (GGUF Header Parser): Compute exact VRAM/RAM footprints across Q4_K_M, UD-Q4_K_XL, IQ3_M, and Q2_K at 8K / 32K / 128K context with q8_0 KV cache.

Add Pre-Tuned llama.cpp Launch Profiles: Apply -ngl 99 -fa on -ctk q8_0 -ctv q8_0 -c 32768 for 24 GB VRAM dense models and -cmoe / -ot ".ffn_.*_exps.=CPU" for large MoE models on 
≥
96
 GB
≥96 GB RAM systems.

Build LocalBenchmarkRunner.ts: Automate PP (512 / 8K / 32K), TG, TTFVT, JSON tool-calling, and Hebrew bilingual probes with nvidia-smi spillover checks.

Add Thinking / Non-Thinking Mode & Token Cap Controls in KesherAI's chat header for Qwen 3.6-27B.

6. Language and weight

C++ / CUDA (llama.cpp llama-server / llama-benchy): Fastest runtime for hybrid GPU+CPU MoE offloading (-cmoe, FlashAttention, q8_0 KV cache) with ~200 MB overhead.

Python (lm-evaluation-harness + evaluation runner): Runs automated LiveCodeBench, JSON tool-call, and Hebrew benchmark suites against /v1.

TypeScript (KesherAI Hardware Profiler & Auto-Tuner): Reads nvidia-smi and GGUF metadata to configure optimal launch flags automatically.

What to measure first: llama-benchy pp512 / pp16384 and tg128 at 0K, 32K, and 128K context alongside peak nvidia-smi VRAM usage to confirm zero PCIe spillover.

Public Sources Named

Yotta Labs — DeepSeek V4 Flash Hardware Requirements (2026) (yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026)

Geodd — DeepSeek V4 Flash Size: RAM, Quantization, Hardware (2026) (geodd.io/blog/deepseek-v4-flash-size)

Lindy — DeepSeek V4 Flash: Specs, Pricing, and What V4.1 Changed (2026) (lindy.ai/blog/deepseek-v4-flash)

Hugging Face — Qwen/Qwen3.6-27B Model Card & Benchmarks (huggingface.co/Qwen/Qwen3.6-27B)

Qwen Official Blog — Qwen3.6-27B: Flagship-Level Coding in a 27B Dense Model (qwen.ai/blog?id=qwen3.6-27b)

Hugging Face — unsloth/Qwen3.6-27B-GGUF Performance Reports (huggingface.co/unsloth/Qwen3.6-27B-GGUF/discussions/7)

Kie.ai — Qwen 3.6 27B Benchmark Deep Dive: The Measured Numbers (kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization)

Dicta — Dicta-LM 3.0: Advancing The Frontier of Hebrew Sovereign LLMs (dicta.org.il/dicta-lm-3)

Israeli Institute for AI (IIAI) — Hebrew AI Models & Evaluation in 2026 (iiai.co.il/articles/hebrew-ai-models-2026)

GitHub ggml-org/llama.cpp — DeepSeek V4 Series Offloading (#22319) (github.com/ggml-org/llama.cpp/issues/22319)

Tasks:
S — Implement GGUF header parser and VRAM/RAM fit calculator accounting for dense vs. MoE expert offload, mmproj, and q8_0 KV cache — How to check it is done: ModelFitCalculator accurately computes VRAM, RAM, and KV-cache usage from GGUF metadata and flags any configuration that exceeds 95% of physical VRAM.
M — Add llama.cpp launch profiles with automatic FlashAttention/KV quantization for 24 GB dense models and CPU expert offloading for large MoEs — How to check it is done: Launching Qwen 3.6-27B on 24 GB VRAM keeps all layers in GPU memory with FlashAttention and q8_0 KV cache, while large MoE models auto-apply CPU expert offloading.
M — Build reproducible 4-stage local benchmark runner measuring PP, TG, TTFVT, JSON tool-calling, and Hebrew quality with nvidia-smi spill detection — How to check it is done: Running the benchmark harness produces a JSON/UI report with PP/TG tok/s at 512/8K/32K, TTFVT, tool-call pass rate, Hebrew score, and peak VRAM.
S — Add Thinking vs. Non-Thinking mode toggle and thinking-token cap in KesherAI's model settings UI — How to check it is done: Toggling Fast vs. Deep Thinking on Qwen 3.6-27B applies the model chat template flags and enforces max thinking tokens cleanly.

KesherAI research: KesherAI#21 KesherAI models: picking the ideal…
1. Executive Summary

An RTX 3090 (24 GB GDDR6X, 936 GB/s bandwidth, Ampere SM86) paired with 94 GB of system RAM is an ideal local workstation configuration in 2026 when KesherAI routes tasks around two physical boundaries:

The 24 GB VRAM Interactive Speed Boundary: Models 100% resident in the RTX 3090's 24 GB VRAM decode at 40–130+ tokens/sec. Spilling even a few dense layers into system RAM over PCIe drops throughput by 3×–5×.

The 94 GB RAM Warm-Cache & MoE Superpower: Having 94 GB RAM allows the OS page cache to hold 3–4 downloaded 15–18 GB GGUF models warm in RAM simultaneously for <1.5-second hot-swapping, and enables running 70B–120B sparse MoE models (gpt-oss-120b, Qwen3.5-122B-A10B) via llama.cpp CPU+GPU expert offloading (-cmoe) at 14–22 tok/s for heavy offline research.

Ampere (SM86) Quantization Rule: Because the RTX 3090 lacks native FP8/NVFP4 Tensor Cores, 4-bit GGUF (UD-Q4_K_XL / Q4_K_M / IQ4_XS) or EXL2 (4.25–4.65 bpw) with FlashAttention + q8_0 KV cache outperforms FP8 emulation on SM86.

2. How LM Studio & Ollama Recommend Models vs. Reality

LM Studio (lms CLI & Desktop GUI):

Links: contabo.com/blog/ollama-vs-lm-studio-which-local-llm-runtime-should-you-use-2026/ | local-llm.net/compare/inference-engines-2026/

How it works: Inspects GPU VRAM (24 GB) and RAM (94 GB) in its Hugging Face browser, labeling GGUFs as "Full GPU Offload Possible" when weights + default_ctx < 0.9 * VRAM, and exposes explicit GPU-layers, FlashAttention, KV-cache quant (Q8_0), and idle TTL unload controls. However, its default 4K–8K context assumption underestimates VRAM needs for 32K–64K coding agents.

Ollama (OLLAMA_FLASH_ATTENTION, OLLAMA_KV_CACHE_TYPE):

Links: contabo.com/blog/ollama-vs-lm-studio-which-local-llm-runtime-should-you-use-2026/ | orcarouter.ai/he/blog/best-local-llm-for-coding

How it works: Uses a dynamic memory estimator to split layers across VRAM and RAM automatically (OLLAMA_KEEP_ALIVE = 5 min), but silently spills oversized dense models across PCIe without warning the user of the 4× slowdown.

ExLlamaV2 & llama.cpp (llama-server):

Link: local-llm.net/compare/inference-engines-2026/

How they fit: ExLlamaV2 (EXL2) delivers the highest raw single-GPU decode speed on RTX 3090, while llama.cpp (llama-server with --models-max and -cmoe) wins for unified multimodal (mmproj) models and hybrid VRAM + 94 GB RAM MoE offloading.

3. Ideal Local Model Matrix per Task (RTX 3090 24 GB + 94 GB RAM)
KesherAI Task	Ideal Model (Late 2026)	Recommended Quant & Size	Fit & KV Cache on 24 GB VRAM	Real Speed (RTX 3090)	Why It Wins
Daily Chat & Browser Copilot	Qwen3.6-35B-A3B (MoE, 3B active) or Qwen3.6-27B	UD-Q4_K_XL (~19.5 GB for 35B-A3B; ~16.8 GB for 27B)	100% VRAM + 32K–64K q8_0 KV	~95–130 tok/s (35B-A3B) / ~45–55 tok/s (27B)	35B-A3B gives near-instant (<0.3s TTFT) replies; 27B provides deeper reasoning.
Agentic Coding & Multi-File Edits	Qwen3.6-27B (dense) or Qwen3-Coder-30B-A3B-Instruct	UD-Q4_K_XL (~16.8 GB) or IQ4_XS (~15.2 GB)	100% VRAM + 65K–98K q8_0 KV	~42–52 tok/s (27B) / ~90+ tok/s (30B-A3B)	Qwen3.6-27B hits 77.2 SWE-bench Verified & 83.9 LiveCodeBench v6; IQ4_XS maximizes repo context.
Vision, Screenshots & Document OCR	Qwen3.6-27B (Unified VLM + mmproj)	UD-Q4_K_XL (~16.8 GB) + mmproj-F16 (~1.1 GB)	100% VRAM (~21.5 GB total w/ 32K KV)	~40–50 tok/s	Single unified checkpoint eliminates VLM swaps; scores 89.4 OCRBench & 97.0 VLMsAreBlind.
Native Hebrew Fluency & Nikud	Dicta-LM 3.0 24B (Apache 2.0)	Q4_K_M (~14.5 GB) or Q5_K_M (~17.2 GB)	100% VRAM + 32K q8_0 KV	~50–60 tok/s	#1 open model on the Open Hebrew LLM Leaderboard up to 70B; zero English token leakage.
Heavy Offline Reasoning (Using 94 GB RAM)	gpt-oss-120b (MoE) or Qwen3.5-122B-A10B	Q4_K_M / IQ4_XS (~62–68 GB total)	~20 GB shared/attention in VRAM + ~46 GB experts in 94 GB RAM	~14–22 tok/s	Taps the 94 GB RAM pool via -cmoe while firing only 5B–10B active params per token.
Fast Sub-Agents & JSON Guardrails	Qwen3.5-9B / Qwen3-8B	Q8_0 (~8.5 GB) or Q4_K_M (~5.2 GB)	Co-resident or instant swap (<0.4 s)	~120–160 tok/s	Ideal for parallel read-only workers, title generation, and structured extraction.
4. What to Take and What to Leave for KesherAI

Take:

Task-Aware Automatic Model Routing (TaskModelRouter): Route Hebrew-heavy prompts, image attachments, coding agents, and offline deep research to specialized 24 GB VRAM profiles, relying on the 94 GB OS file cache for ~1-second warm swaps.

Hard 22.5 GB VRAM Ceiling on 24 GB Cards + mandatory FlashAttention and q8_0 KV cache.

Leave:

Leave out 70B dense models (Llama-3.3-70B Q4 ~42 GB) for interactive chat (streams 42 GB across RAM every token at ~2–4 tok/s; use 120B MoE models instead).

Leave out FP8/NVFP4 quants on RTX 3090 (Ampere SM86 lacks native FP8 Tensor Cores).

5. Concrete Plan for KesherAI

Build HardwareProfile.ts: Detect GPU architecture (SM86), VRAM (24 GB), and total RAM (94 GB), enforcing a 22.5 GB dense VRAM ceiling.

Ship a One-Click "24 GB + High-RAM" Starter Bundle in the Model Hub: Pre-package Qwen3.6-27B (UD-Q4_K_XL + mmproj), Qwen3.6-35B-A3B (IQ4_XS), Dicta-LM 3.0 24B (Q4_K_M), and optional gpt-oss-120b (Q4_K_M with -cmoe).

Configure llama-server Router Mode (--models-max 1 without --mlock): Keep 1 active model at full 24 GB VRAM speed while letting the 94 GB OS page cache retain unloaded GGUFs in RAM for <1.5 s warm switching.

Add Automatic Task-to-Model Dispatch Rules: Route >50% Hebrew Unicode prompts to Dicta-LM 3.0 24B, image turns to Qwen3.6-27B + mmproj, coding sessions to Qwen3.6-27B (65K context), and explicit "Deep Offline" tasks to the RAM-offloaded MoE slot.

6. Language and weight

C++ / CUDA (llama.cpp llama-server): Fastest inference runtime on RTX 3090 (Ampere SM86) with FlashAttention, q8_0 KV quantization, warm page-cache swapping, and -cmoe RAM expert offloading.

TypeScript (KesherAI Hardware Profiler & Task Router): Detects nvidia-smi + OS RAM and routes each chat/agent/vision/Hebrew turn to its optimal model profile.

What to measure first: Warm model-swap latency from the 94 GB OS page cache (target <1.5 s) and single-stream tok/s + VRAM usage across all 5 task profiles.

Public Sources Named

Contabo — Ollama vs LM Studio: Which Local LLM Runtime Should You Use in 2026? (contabo.com/blog/ollama-vs-lm-studio-which-local-llm-runtime-should-you-use-2026/)

Local-LLM.net — Local LLM Inference Engines Compared: The Definitive 2026 Guide (local-llm.net/compare/inference-engines-2026/)

OrcaRouter — Best Local LLM for Coding 2026 by VRAM (orcarouter.ai/he/blog/best-local-llm-for-coding)

Hugging Face — Qwen/Qwen3.6-27B Model Card & Benchmarks (huggingface.co/Qwen/Qwen3.6-27B)

Kie.ai — Qwen 3.6 27B Benchmark Deep Dive & 35B-A3B Comparison (kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization)

OpenRouter — Qwen3.6 27B vs Qwen3.6 35B A3B Comparison (openrouter.ai/compare/qwen/qwen3.6-27b/qwen/qwen3.6-35b-a3b)

Dicta — Dicta-LM 3.0: Advancing The Frontier of Hebrew Sovereign LLMs (dicta.org.il/dicta-lm-3)

Israeli Institute for AI (IIAI) — Hebrew AI Models in 2026 (iiai.co.il/articles/hebrew-ai-models-2026)

Tasks:
S — Implement GPU/RAM hardware profiler detecting SM86/24 GB VRAM + 94 GB RAM tiers and enforcing a 22.5 GB VRAM ceiling — How to check it is done: HardwareProfile accurately detects RTX 3090 (24 GB VRAM) and 94 GB RAM and caps dense GPU layers below 22.5 GB VRAM.
M — Add task-based auto-routing (chat, code, vision, hebrew, deep_offline) with Unicode Hebrew detection and multimodal attachment triggers — How to check it is done: Hebrew prompts, image attachments, coding sessions, and deep offline jobs automatically dispatch to their mapped local model profiles.
S — Configure llama-server router profiles with FlashAttention, q8_0 KV cache, and warm OS-cache model swapping — How to check it is done: Switching between Qwen 3.6-27B and Dicta-LM 3.0 completes in under 2 seconds when cached in system RAM with q8_0 KV enabled.
S — Create one-click 24 GB + High-RAM model preset bundle in KesherAI's Model Hub — How to check it is done: Users on 24 GB VRAM PCs see a curated 1-click starter bundle in the Model Hub with exact VRAM/RAM fit badges.

KesherAI research: KesherAI#20 KesherAI models: smart split of one AI…
1. Executive Summary

Splitting one AI inference job across several home PCs on a local network is fundamentally bandwidth- and latency-bound, not compute-bound. In autoregressive LLM decoding, every generated token requires synchronizing activations across every split boundary in sequence (layer_1..N on PC A → network hop → layer_N+1..M on PC B):

Wi-Fi (50–300 Mbps, 5–25 ms jitter) collapses throughput by 5×–10× (often <1–2 tok/s).

1 GbE Ethernet (~940 Mbps, ~0.3–0.8 ms RTT) is viable only for pipeline layer-splitting of models too large for a single PC's memory (e.g., splitting a 70B–120B model across two 24 GB VRAM PCs at ~6–12 tok/s), whereas 10 GbE or Thunderbolt 4/5 RDMA (40–80 Gbps) is required for low-latency tensor parallelism.

The Critical 2-PC Home Insight: If a model already fits on PC #1 (e.g., Qwen 3.6-27B on an RTX 3090), splitting it across 2 home PCs makes it slower, not faster. A 2-PC home setup gets dramatically higher real-world throughput by routing whole tasks/sub-agents to separate PCs in parallel (e.g., PC #1 runs the main coding/chat model while PC #2 runs vision, TTS/Whisper audio, embeddings, or background research workers) and reserving layer-split distributed inference (llama.cpp RPC) strictly for oversized 70B–120B+ models that exceed PC #1's memory.

2. Competitor & Ecosystem Analysis

Exo (exo-explore/exo):

Links: sharedllm.org/blog/sharedllm-vs-petals-vs-exo.html | medium.com/@abhinav.dobhal/mesh-llm-pools-ordinary-machines-into-one-openai-compatible-api-cea8713e0e5d

How it works: Peer-to-peer Python mesh with automatic LAN discovery (UDP/mDNS) and dynamic memory-weighted partitioning. Optimized primarily for Apple Silicon (MLX + Thunderbolt 5 RDMA) where it supports both pipeline and tensor parallelism; supports heterogeneous Linux/Windows nodes via tinygrad/torch, though cross-OS CUDA/Windows stability trails llama.cpp.

llama.cpp RPC Backend (rpc-server + llama-server):

Links: sharedllm.org/blog/llama-cpp-rpc-distributed-inference.html | fungies.io/multi-node-local-llm-inference-guide-2026/

How it works: Built natively into ggml/llama.cpp (-DGGML_RPC=ON). Worker PCs run lightweight rpc-server -H 0.0.0.0 -p 50052 daemons exposing their CUDA/Vulkan/Metal/CPU memory pools; the primary PC runs llama-server --rpc host1:50052,host2:50052 --tensor-split ..., partitioning model layers across nodes over raw TCP sockets. Supports every GGUF quantization and architecture in llama.cpp, requires exact binary version parity across nodes, and has zero built-in authentication (must be bound to LAN/Tailscale/SSH tunnel).

distributed-llama (b4rtaz/distributed-llama):

Links: github.com/b4rtaz/distributed-llama | github.com/b4rtaz/distributed-llama/releases

How it works: MIT-licensed C++ tensor-parallel inference engine (dllama root + dllama worker + dllama-api) optimized for x86_64 AVX2 and ARM CPUs (and experimental Vulkan). Uses tensor parallelism across Ethernet, which requires strictly 
2
𝑛
2
n
 nodes (1, 2, 4, 8...), supports only specific quant formats (Q40 weights with Q80 sync buffers), and demands low-latency wired Ethernet because tensor slices synchronize multiple times per transformer layer.

Petals (bigscience-workshop/petals):

Links: explainx.ai/blog/petals-distributed-llm-inference-revisited-july-2026 | sharedllm.org/blog/sharedllm-vs-petals-vs-exo.html

How it works: Python/PyTorch BitTorrent-style swarm (hivemind DHT) splitting transformer blocks across internet/LAN peers (~2–6 tok/s for 70B). Largely in maintenance mode in 2026 and unsuited for modern GGUF/MoE models compared to llama.cpp RPC.

3. Latency, Bandwidth Limits & What Fits a 2-PC Home
Interconnect	Real Bandwidth / RTT	Pipeline Split (llama.cpp RPC)	Tensor Split (distributed-llama / Exo)	Verdict for 2-PC Home
Wi-Fi 6 / 6E	100–400 Mbps, 5–25 ms	1–3 tok/s (stalls on jitter)	<1 tok/s (unusable)	Do not split a single model over Wi-Fi; use whole-task routing only.
1 GbE Wired Ethernet	~940 Mbps (~115 MB/s), <0.8 ms	6–14 tok/s on 70B–120B (1 hop/token)	2–4 tok/s (2× layer syncs/token)	Best realistic 2-PC split mode via llama.cpp RPC when pooling two GPUs' VRAM.
2.5 GbE / 10 GbE / Thunderbolt	2.5–40 Gbps, <0.3 ms	12–25+ tok/s	15–35+ tok/s	Handles both pipeline and tensor parallelism smoothly.

What Fits a 2-PC Home Best (Hybrid Dual-Mode Strategy):

Mode A — Whole-Job LAN Routing (Default for Models Fitting 1 PC): PC #1 (e.g., RTX 3090 24 GB) serves primary chat/coding (Qwen 3.6-27B), while PC #2 (e.g., secondary desktop/laptop with 8–16 GB VRAM or Apple Silicon) runs background sub-agents, Whisper/TTS audio, ComfyUI image generation, or embeddings—achieving 2× aggregate throughput with zero network latency penalty.

Mode B — llama.cpp RPC Layer Split (Automatic Only When model_vram > primary_pc_vram): When the user selects an oversized model (e.g., Llama-3.3-70B Q4 ~42 GB or Qwen3.5-122B across two 24 GB GPUs = 48 GB pooled VRAM), KesherAI launches rpc-server on PC #2 over an encrypted tunnel and splits layers proportionally via --rpc.

4. What to Take and What to Leave for KesherAI

Take:

llama.cpp RPC Backend (rpc-server + --rpc): Reuse KesherAI's existing llama.cpp runtime—supporting every GGUF model and mixed CUDA/Metal/Vulkan/CPU hardware without a separate Python/PyTorch stack.

Automatic LAN Discovery + Link-Speed Preflight (mDNS + iperf-style 50 MB probe): Measure real RTT and throughput between PC #1 and PC #2 before allowing layer-split mode, blocking layer splits over high-jitter Wi-Fi with a clear explanation.

Dual-Mode Scheduler (Whole-Task Pool vs. Layer-Split Pool): Default to whole-task load balancing when a model fits one node, and escalate to llama.cpp RPC only when combined VRAM is needed to fit a large model.

Leave:

Leave out Petals / public P2P internet swarms (high latency, security/privacy exposure, outdated model support).

Leave out unauthenticated 0.0.0.0:50052 RPC exposur
