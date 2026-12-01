# how competitors orchestrate models — small router vs one big model How do current…

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said KesherAI research: how competitors orchestrate models — small router vs one big model How do current…

KesherAI research: how competitors orchestrate models — small router vs one big model

How do current AI apps and agents (Claude Code, Cursor, GitHub Copilot agent, Windsurf, Cline/Roo Code, OpenCode, Aider, Continue, LM Studio, Ollama-based agents, Open WebUI, LobeHub, Jan, ChatGPT desktop, Gemini apps, Apple Intelligence, Microsoft Copilot+ PCs) decide which model does what?

1) Architectures in use: one big model that does everything; a small fast model that routes/classifies and calls tools or bigger models (router / "gate"); planner + executor; a cheap model for summaries, titles, commit messages, autocomplete and edit-apply ("fast apply"); speculative decoding / draft models; cascades that escalate on low confidence. Which products use which, with evidence (docs, blog posts, open-source code, talks).

2) Small models that call tools: which small models (1–8B, Dec 2026: Qwen, Gemma, Phi, Llama, Mistral, SmolLM, function-calling fine-tunes) are reliable at tool calling and routing; benchmarks (BFCL, tau-bench, etc.); latency on CPU vs GPU; how products keep them reliable (constrained JSON/grammars, few tools per call, tool retrieval, short prompts).

3) Optimisation tricks: prompt/prefix caching and keeping a stable prefix, KV-cache reuse across turns, tool-list trimming or retrieval, context compaction, parallel tool calls, streaming the first sentence early, running the small model on CPU while the big one stays on GPU, model hot-swap and VRAM budgeting, quantisation choices per role.

4) Measured results: latency, cost, and quality numbers for router vs single-model setups where available.

5) What KesherAI should adopt: KesherAI already has a small CPU "gate" model (Qwen3.5-2B on a Ryzen 9 9950X3D) that answers quick things, plans multi-model jobs and loads models, and a big local model on an RTX 3090 24 GB (Qwen3.8-27B via llama.cpp), plus cloud providers. Recommend the best split of roles, when to escalate, how to measure it, and what to change first.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone app connected to the PC). PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; local models via llama.cpp.

Output: 1) a short report with sources (links); 2) "Language and weight": for each part, the language/runtime that runs fastest and lightest, and what to measure first; 3) concrete tasks, each "S/M/L — task — how to check it is done".

When done, call the KesherAI connector tool kesher_submit_research with the title, the report, the sources and the tasks.

Gemini said
Model Orchestration Report: Small Router vs. Monolithic Model
1. Architectures in Use Across AI Apps & Agents

Modern AI applications have largely abandoned single-model monoliths in favor of role-specialized pipelines that balance latency, cost, and reasoning depth:

Task Classifier / Router ("Gate") + Frontier Escalation:

Cursor (Auto / Cursor Router): Uses a cache-aware request classifier that inspects task type and complexity before execution, routing routine edits to fast models (e.g., Grok 4.5/4.6 or Composer) and escalating multi-file/architectural work to frontier models (Opus/Fable).   
Cursor

Apple Intelligence: Runs a ~3B parameter on-device model (AFM 3 Core) using Instruction-Following Pruning (IFP) and swappable ~160 MB LoRA adapters for notifications, summaries, and local actions, escalating complex requests to Private Cloud Compute (AFM 3 Cloud) or third-party cloud models.   
vivarium

Microsoft Foundry / Copilot+ PCs: Combines local NPU small language models (Phi-4-Mini / Silica) for sub-second UI actions with a cloud model router offering Cost, Balanced, and Quality tiers.

Planner + Executor ("Architect / Editor"):

Aider (--architect mode): Splits inference into two steps: a high-reasoning Architect model proposes the solution in natural language, and a fast, format-compliant Editor model translates the plan into exact diff or whole-file edits.   
PorkiCoder

Cline / Roo Code / OpenCode: Use explicit mode switching (switch_mode across Architect, Code, Debug, Ask) where users or the agent bind different models and restricted tool groups to each phase.   
GitHub Pages

Subagent Delegation (Main Agent + Cheap Scouts):

Claude Code: Uses a primary coding model (Sonnet/Opus) that spawns bounded, read-only Haiku subagents (model: haiku) to grep files, map symbols, and summarize logs before the main agent writes code.

Build This Now

Dedicated Micro-Models for Background Housekeeping & FIM:

Open WebUI & LobeHub: Separate the chat model from a TASK_MODEL (e.g., qwen3.5:2b, gemma4:e2b, gpt-5.4-nano) with reasoning_effort disabled to generate chat titles, tags, search queries, and context compaction summaries without burning flagship tokens.   
GitHub

Continue & Windsurf: Pair a heavy chat/agent model with a dedicated 1.5B–7B Fill-In-the-Middle (FIM) autocomplete model (Qwen2.5-Coder-1.5B at ~143 tok/s) and high-speed "fast apply" / context-grep models (SWE-grep / Cerebras-hosted SWE-1.5 at ~950 tok/s).   
Pabasara Mahindapala

Speculative Decoding (Draft + Target):

llama.cpp / LM Studio: Pairs a 0.6B–1.1B draft model (or DFlash2 block drafter) with a 27B–32B target model on the same GPU to accelerate structured JSON, tool calls, and code generation by 1.4x–1.7x with mathematically identical output distributions.

2. Small Models (1–8B) at Tool Calling & Routing

Model Landscape (Late 2026):

Qwen3 / Qwen3.5 (2B–4B): Leads out-of-the-box function-calling accuracy on BFCL v4 among sub-4B models. Qwen3.5's DeltaNet hybrid attention reduces KV-cache memory by ~75% for long contexts.   
Ertas AI

Gemma 4 (E2B / E4B): Strong native multimodal (text, image, audio) and Per-Layer Embeddings (PLE), though slightly behind Qwen3 on multilingual tool schemas.   
GitHub

Phi-4-Mini (3.8B): Excels at math and chain-of-thought planning (88.6% GSM8K), but trails Qwen3 in zero-shot structured tool calling without prompt tuning or fine-tuning.   
Actian Corporation

Benchmarks & Compounding Error:

On BFCL v4 and 
𝜏
2
/
𝜏
3
τ
2
/τ
3
-bench, a 90% single-step tool accuracy drops below 35% over a 10-step agent loop (
0.9
10
=
0.348
0.9
10
=0.348). Consequently, small models succeed as single-hop routers or 2–3 tool dispatchers, not multi-hop autonomous agents.

Reliability Guardrails:

Constrained Grammars (GBNF / JSON Schema): Enforcing JSON schema decoding in llama.cpp eliminates syntax/parsing failures. JSON function definitions consistently outperform XML schemas on BFCL v4.   
Splunk

Tool-Set Trimming: Accuracy degrades sharply past 5–8 tools in context. Retrieve only top-
𝑘
k tools via embedding similarity before calling the small model.

Calibrated Confidence Thresholding: Rather than asking an autoregressive chat model to "rate difficulty 1–10" (which is uncalibrated and slow), inspect first-token logprobs or use a lightweight classifier; only keep small-model routes when confidence exceeds ~0.85, defaulting ambiguous queries (0.3–0.8) to the large model.   
AI Engineer Insights

3. Production Optimisation Tricks

Prefix & KV-Cache Stability: Keep system prompts, tool definitions, and static repo conventions (CONVENTIONS.md) at the exact byte-for-byte start of the prompt. Never inject timestamps or dynamic state at the top of the system prompt, or you invalidate KV-cache reuse across turns.   
PorkiCoder

Cache-Aware Routing: Switching models mid-conversation forces a full prefill cache miss on the new model. Once a session escalates to the 27B GPU model, stick with it for the remainder of that multi-turn task rather than bouncing back and forth.

Asymmetric Hardware Split (CPU Gate + GPU Worker): Pinning a 2B model (Q4_K_M or Q8_0, ~1.5–2.2 GB RAM) to CPU (llama.cpp with AVX-512 on Ryzen 9 9950X3D) leaves all 24 GB of RTX 3090 VRAM free for the 27B model (Q4_K_M ≈ 17–18 GB) + KV cache (~4–5 GB) + an optional 1.1 GB DFlash2 draft model.   
GitHub

Disable Thinking on Gate/Housekeeping Calls: Models with thinking modes (Qwen3/3.5) can burn 300+ hidden reasoning tokens before emitting a 5-token JSON route or chat title. Force /no_think or reasoning_effort: none on the CPU gate.

Parallel Tool Calls & Early Streaming: Emit parallel tool calls in a single turn to cut round-trip prefill overhead, and stream the first sentence immediately on non-tool conversational turns.

4. Measured Results (Router vs. Monolith)

Cursor Router (Production Telemetry, July–Aug 2026): Reduced mean cost per merged commit from $7.34 (all-Opus 4.8 baseline) to $4.63 (Balance mode, -37%) and $6.76 (Intelligence mode) while maintaining equivalent code keep-rates and accounting for cache-miss penalties.

Aider Architect/Editor Benchmarks: Pairing a reasoning Architect with a dedicated Editor raised pass rates from 79.7% → 85.0% (o1-preview + DeepSeek/o1-mini) and 77.4% → 80.5% (Sonnet 3.5 self-paired).   
Aider

LLM Routing Benchmarks (RouteLLM / Jev / NVIDIA Prefill Router): Learned/calibrated routers achieve 2x–3.8x cost reductions (e.g., $0.0045 → $0.0013/req on RouterBench) with 60–65% lower classification latency (235 ms vs. 666 ms) and within 1–2% of frontier accuracy.   
WPP Research

Speculative Decoding (llama.cpp on Qwen3): Adding a 0.6B–1.1B draft model yields 1.41x speedup on tool calls, 1.65x on JSON, and 1.72x on code generation—provided prompt caching is active (uncached multi-step loops lose ~6% due to dual prefill).   
Towards Data Science

5. Recommendations for KesherAI

Your hardware (Ryzen 9 9950X3D + 96 GB DDR5 + RTX 3090 24 GB) is ideally suited for a zero-swap asymmetric split:

Keep Two Persistent llama-server Processes (Zero Model Hot-Swapping):

CPU Server (Port 8081 — Ryzen 9 9950X3D, 16 threads, mlock): Qwen3.5-2B (Q8_0 or Q4_K_M, ~2.2 GB RAM) with --reasoning-budget 0 and GBNF JSON grammar enabled. Handles: (a) intent classification & routing, (b) simple 1-turn Q&A and phone notifications, (c) single-step local OS/app tool calls (≤5 tools), and (d) background chat titles, memory extraction, and context compaction.

GPU Server (Port 8080 — RTX 3090 24 GB): Qwen3.8-27B (Q4_K_M, ~17.5 GB VRAM) + Qwen3.8-27B-DFlash2 drafter (~1.1 GB VRAM) + q8_0 quantized KV cache (~4 GB VRAM for 32k context). Handles: multi-step agent loops, coding, complex reasoning, and multi-tool orchestration.

Escalation & Session Stickiness Policy:

Gate outputs a strict JSON schema: {"route": "local_fast" | "local_deep" | "cloud", "confidence": 0.0-1.0, "tools_needed": [...]}.

Escalate to local_deep (27B GPU) whenever: confidence < 0.85, query requires >1 tool call, context >2,000 tokens, or code/file mutation is requested.

Sticky Escalation: Once a conversation escalates to local_deep or cloud, bypass the CPU gate for subsequent turns in that thread to preserve the GPU KV cache.

Escalate to Cloud only when context exceeds 32k tokens, vision/audio is required, or the 27B model fails a tool/verification step twice.

Language and Weight
Component / Role	Fastest & Lightest Runtime	Memory / Footprint	What to Measure First
Inference Engine (CPU Gate & GPU Worker)	Native C++ llama.cpp (llama-server HTTP/2 binaries spawned as child processes, not Node bindings)	CPU: ~2.3 GB RAM; GPU: ~22.6 GB / 24 GB VRAM	TTFT (Time-to-First-Token) on CPU gate (<120 ms target) & KV-cache hit rate (%) across turns.
Router, Grammar & Tool Dispatcher	TypeScript (Node.js worker thread) or Rust N-API addon inside Electron main process	<35 MB RSS overhead	Asymmetric error rate: % of hard queries misrouted to 2B (quality loss) vs. easy queries sent to 27B (latency waste).
Tool Retrieval (Top-K Schema Filter)	Rust (ort / ONNX Runtime) or SQLite-vec with bge-small-en-v1.5 (INT8) on CPU	~45 MB RAM, <3 ms per query	Tool recall@5 (whether the needed tool is in the top 5 schemas passed to the gate).
Electron UI & Phone Bridge	React + WebSockets / SSE streaming directly from llama-server to renderer & phone client	~150–250 MB Electron baseline	End-to-end perceived latency (keypress on phone/desktop to first rendered token).
Concrete Tasks

S — Disable thinking & enforce GBNF JSON routing on the CPU gate (Qwen3.5-2B) — Update the CPU llama-server launch args and router system prompt to set --reasoning-budget 0 and pass a strict JSON schema (route, confidence, intent) via response_format. Done when: 100 test prompts return valid parsed JSON in <150 ms p95 with zero chain-of-thought token bleed.

S — Pin static prompt prefixes & implement sticky session escalation in Node — Restructure prompt assembly so static instructions and tool definitions sit at index 0 (moving timestamps/dynamic context to the user turn), and add a sessionTier flag so escalated threads skip the CPU gate. Done when: llama-server logs show >80% prompt cache reuse (cache_n tokens) on multi-turn 27B conversations.

M — Enable DFlash2 speculative decoding + q8_0 KV-cache quantization on the RTX 3090 — Configure the GPU llama-server with Qwen3.8-27B-DFlash2-GGUF (--draft-max 7) and --cache-type-k q8_0 --cache-type-v q8_0 to fit 32k context inside 24 GB VRAM without swapping. Done when: nvidia-smi stays ≤23.2 GB VRAM at 32k context and tool-call/code decode speed increases by ≥1.35x over baseline.   
GitHub

M — Offload background housekeeping (titles, summaries, context compaction) to CPU Qwen3.5-2B — Route async title generation, memory extraction, and thread compaction calls to port 8081 with max_tokens: 128 and temperature: 0.2 so the RTX 3090 is never interrupted during active chat. Done when: Background tasks complete with 0 ms GPU contention and zero queue delay on active 27B generations.   
GitHub

L — Build a lightweight telemetry harness & 200-prompt golden routing benchmark — Log (prompt_hash, gate_route, confidence, ttft_ms, total_ms, user_retry_or_escalate) to local SQLite and run an automated replay script comparing CPU-gate routing against an all-27B baseline. Done when: The dashboard reports <3% false-negative escalation rate (queries routed to 2B that required user retry/escalation) and ≥40% median latency reduction across mixed daily workloads.

Sources

Cursor Blog — Introducing Cursor Router (July 2026): https://cursor.com/blog/router

Cursor Docs & Guides — Cursor Router & Model Routing (Aug 2026): https://cursor.com/docs/cursor-router | https://cursor.com/guides/model-routing

Apple Machine Learning Research — Introducing the Third Generation of Apple's Foundation Models (June 2026): https://machinelearning.apple.com/research/introducing-third-generation-of-apple-foundation-models

Anthropic / Claude Code Subagent Routing Guide (July 2026): https://www.buildthisnow.com/fr/blog/guide/development/claude-code-model-routing-subagents

Aider Blog — Separating Code Reasoning and Editing (Architect/Editor): https://aider.chat/2024/09/26/architect.html

Roo Code Docs — switch_mode Multi-Model Architecture (May 2026): https://roocodeinc.github.io/Roo-Code/advanced-usage/available-tools/switch-mode/

Open WebUI Docs — Task Models & Background Generation (Nov 2026): https://github.com/open-webui/docs/blob/main/docs/features/administration/task-models.mdx

Continue Docs — Local Tab Autocomplete with Qwen2.5-Coder (Nov 2026): https://docs.continue.dev/customize/deep-dives/autocomplete

Splunk Engineering — Evaluating AI Agents on Tool Calling and Planning (BFCL v4 & 
𝜏
3
τ
3
-bench) (Aug 2026): https://www.splunk.com/en_us/blog/artificial-intelligence/agent-evaluation-tool-calling-planning.html

Berkeley Function Calling Leaderboard (BFCL v4): https://gorilla.cs.berkeley.edu/leaderboard.html

Towards Data Science — Speculative Decoding Makes Tool Calls Faster. Agents Need a Cache (Nov 2026): https://towardsdatascience.com/speculative-decoding-makes-tool-calls-faster-agents-need-a-cache/

llama.cpp Benchmark — DFlash2 Speculative Decoding on Qwen3.8-27B (Aug 2026): https://github.com/lukaLLM/DFlash2_Qwen3.8_3.6_27B_LlamaCPP

AI Engineer Insights — LLM Routing Explained: Routers Compared (Oct 2026): https://aiengineerinsights.com/blog/llm-routing/

(Note: The kesher_submit_research connector tool is not available in my current tool environment, so the complete structured deliverable has been provided directly above.)

Election info changes quickly. Verify responses with official sources.
