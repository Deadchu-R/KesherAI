# the ideal local model for Hebrew + code + tools (Dec 2026)

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said Schedule this task: run it once tonight at 00:45 (Israel time). Title the chat exactly as the next l…

Schedule this task: run it once tonight at 00:45 (Israel time). Title the chat exactly as the next line.

KesherAI research: the ideal local model for Hebrew + code + tools (Dec 2026)

Current open models (Qwen, Gemma, DeepSeek, Mistral, DictaLM, others) for Hebrew, coding and tool calling at 24 GB VRAM, and small CPU models (1–4B) for a fast "gate" model; quantizations; benchmarks with sources; what to test first.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React). PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; local models via llama.cpp.

Output: 1) a short report with sources (links); 2) "Language and weight"; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

I'll have your KesherAI model research ready for you by 12:45 AM tonight (Israel time).

I'll send you a notification in the mobile app at your scheduled time. You can view or edit your scheduled actions at any time in the left side navigation bar under "Scheduled".

KesherAI research: the ideal local model for Hebrew + code + tools (Dec 2026)
Completed

You said


Gemini said
KesherAI research: the ideal local model for Hebrew + code + tools (Dec 2026)
ran on 30 November at 0:44
1) Research Report: Local Models for KesherAI (December 2026)
GPU Primary Models (24 GB VRAM — RTX 3090)

On an RTX 3090 (~21.6 GB usable VRAM after desktop/runtime overhead), Mixture-of-Experts (MoE) architectures dominate because they fit 26B–35B total parameters at 4-bit quantization while activating only 3B–4B parameters per token, yielding ~100+ tok/s generation speeds alongside generous KV cache headroom.

Best Overall (Code + Tools + Multilingual): Qwen3.6-35B-A3B (or Qwen3-Coder 30B-A3B for pure repo-scale coding without thinking overhead). Qwen3.6-35B-A3B supersedes Qwen3-Coder 30B on agentic coding, adds native thinking/non-thinking toggling, and natively supports 100+ languages including Hebrew. In Q4_K_M (~19.5–20.5 GB), it leaves room for a 32K–64K context window when paired with 8-bit KV cache quantization (--cache-type-k q8_0 --cache-type-v q8_0).

Best Hebrew Fluency + Tool Calling: DictaLM 3.0 24B (DictaLM-3.0-24B-Thinking / Instruct, built on Mistral Small 3.1 24B). Trained by DICTA and the Israeli National Program for NLP, it leads the Open Hebrew LLM Leaderboard for all models up to 70B—excelling at Hebrew morphology, diacritization (Nikud), and summarization—while supporting native tool calling and preserving strong English reasoning.

Best Cross-Lingual Stability & Multimodal Context: Gemma 4 26B A4B (MoE) or Gemma 4 31B (Dense). Research on cross-lingual capability gaps shows Gemma 4 maintains substantially more consistent reasoning performance when prompted in Hebrew versus English compared to Qwen and Mistral, and both models include native function calling and 256K context windows.

Other Notable 24 GB Contenders:

GLM-4.7-Flash (30B-A3B, MIT License): ~19 GB at Q4_K_M; strong alternative to Qwen3 for agentic tool execution.

Devstral Small 24B: Strong dense coding model that fits comfortably at Q5_K_M or Q6_K on 24 GB VRAM, though weaker in Hebrew than DictaLM 3.0 or Qwen3.6.

DeepSeek: Current flagship open-weight DeepSeek models (e.g., R1/V3 successors) are massive MoE architectures requiring hundreds of GB of RAM; smaller distills are largely outperformed at the 24 GB tier by Qwen3.6-35B-A3B and Gemma 4 26B A4B.

Fast CPU "Gate" / Router Models (1–4B on Ryzen 9 9950X3D)

With a 16-core Ryzen 9 9950X3D (high L3 V-Cache and dual-channel DDR5), a 1B–4B GGUF model at Q4_K_M or Q8_0 uses only ~0.8–2.8 GB of system RAM (leaving >90 GB untouched) and executes routing/classification prompts in tens of milliseconds without disturbing the 24 GB GPU memory allocation:

Top All-Rounder & Tool Router: Qwen3.5-4B (or Qwen3.5-2B for sub-100ms latency). On tool-calling benchmarks, Qwen3.5-4B scores 50.3 on BFCL-V4 and 79.9 on TAU2-Bench (outperforming several 8B–9B peers), and uses a hybrid attention layout where only 8 of 32 layers maintain a growing KV cache.

Best Hebrew-Native Edge Gate: DictaLM 3.0 1.7B (DictaLM-3.0-1.7B-Instruct / Thinking). Purpose-built for Hebrew intent classification, morphology, and fast tool routing on CPU via llama.cpp, beating Qwen3-1.7B on Hebrew chat/NLP benchmarks.

Best Cross-Lingual Consistency: Gemma 4 E2B / E4B (2.3B / 4.5B effective parameters). Native function calling, Apache 2.0 license, and minimal performance degradation on Hebrew prompts.

Ultra-Fast English/Code Gate: Granite 4.2 3B (52.41 on BFCL v4) or LFM2.5-1.2B (<0.8 GB at Q4_K_M).

Quantizations, Benchmarks & What to Test First

Recommended GGUF Quantizations (llama.cpp):

24 GB GPU Models: Use Q4_K_M (or IQ4_XS if you need >64K context) with --flash-attn and --cache-type-k q8_0 --cache-type-v q8_0. Never drop to Q3 unless testing 32B+ dense models, as tool-call JSON syntax degrades sharply below 4-bit.

CPU Gate Models (1–4B): Use Q8_0 (or Q6_K). Because the 9950X3D has 96 GB RAM and small models are compute-bound rather than bandwidth-bound on modern AVX-512 CPUs, Q8_0 preserves near-FP16 tool-routing accuracy with negligible RAM cost (~1.8–4.2 GB).

Key Benchmark Sources:

VDF.AI: Best Local LLM by VRAM (Oct 2026) — VRAM/KV cache sizing formulas and 24 GB model rankings (Qwen3.6-35B-A3B, Gemma 4 26B A4B).

VDF.AI: Best Small Language Models Compared by Task (Oct 2026) — BFCL-V4 and TAU2-Bench tool-calling scores across Qwen3.5 (0.8B–9B), Granite 4.2 (3B/8B), and Gemma 4 (E2B/E4B).

DICTA: Dicta-LM 3.0 Release & Benchmarks — Open Hebrew LLM Leaderboard & Hebrew Chat Leaderboard results for DictaLM 3.0 (24B, 12B, 1.7B).

Bishal K. Shah: Best Local LLM for Coding in 2026 & Llama Builds: Qwen3 Coder 30B-A3B — RTX 3090 throughput (~135 tok/s) and agentic coding evaluations.

arXiv (2608.25832v1): Cross-Lingual Skill Inconsistency — Evaluation of Hebrew vs. English capability drops across Gemma 4, Qwen 3, and Ministral 3.

What to Test First:

Benchmark Qwen3.6-35B-A3B (Q4_K_M) vs. DictaLM-3.0-24B-Instruct (Q4_K_M) on a 20-prompt KesherAI suite mixing Hebrew user queries, TypeScript/React code diffs, and strict JSON schema tool calls.

Run DictaLM-3.0-1.7B-Instruct (Q8_0) vs. Qwen3.5-4B (Q8_0) on the 9950X3D CPU (llama-server pinned to 8–12 physical cores) to measure Time-To-First-Token (TTFT) and routing accuracy on Hebrew/English intent classification.

2) Language and Weight

In local-first desktop apps like KesherAI, parameter count and language specialization govern a fundamental trade-off between tool-schema reliability and Hebrew linguistic fluency:

The Hebrew Tokenization & Capability Tax: Standard multilingual models (Qwen, Gemma, Mistral) allocate a small fraction of their vocabulary and pretraining tokens to Hebrew. Because Hebrew is morphologically rich (prefixes, omitted vowels/nikud, right-to-left punctuation mixed with LTR code), general models consume roughly 1.5×–2× more tokens per Hebrew word than specialized models, shrinking effective context windows and causing "cross-lingual capability degradation"—where a model that writes flawless JSON tool calls in English hallucinates parameters when prompted in Hebrew.

Why Weight Matters at 24 GB: At the 24 GB VRAM ceiling, MoE weights (30B–35B total, ~3B active) like Qwen3.6-35B-A3B and Gemma 4 26B A4B overcome the generalist penalty through sheer parameter capacity and RL post-training on agentic tool traces, making them superior for heavy coding and multi-step Electron/Node tool orchestration. Conversely, Hebrew-sovereign dense weights (24B) like DictaLM 3.0 24B invest massive continued pretraining (hundreds of billions of Hebrew/English tokens) into a Mistral 24B backbone, giving unmatched idiomatic Hebrew comprehension and morphology without sacrificing English code/tool syntax.

Gate Model Weight Economics (1.7B–4B): On the CPU gate layer, weight determines whether routing adds perceptible UI lag. A 1.7B Hebrew-tuned model (DictaLM 3.0 1.7B) processes Hebrew system prompts faster due to higher Hebrew token fertility, whereas a 4B generalist (Qwen3.5-4B) provides higher zero-shot accuracy when classifying complex multi-tool intents.

3) Concrete Actionable Tasks

S — Provision llama.cpp dual-server configuration — Configure two local llama-server profiles in KesherAI's Node backend (GPU port 8080 with --flash-attn -ngl 99 --cache-type-k q8_0 --cache-type-v q8_0; CPU gate port 8081 with -ngl 0 -t 12) and verify both /health endpoints return 200 OK simultaneously while nvidia-smi shows <22 GB VRAM used.

S — Download baseline GGUF candidates — Pull Qwen3.6-35B-A3B-Q4_K_M.gguf, DictaLM-3.0-24B-Instruct-Q4_K_M.gguf, DictaLM-3.0-1.7B-Instruct-Q8_0.gguf, and Qwen3.5-4B-Q8_0.gguf into KesherAI's local model directory and verify SHA-256 hashes and successful llama-server startup without OOM or partial CPU layer offloading.

M — Build a Hebrew + Code + Tool-Calling eval harness — Create a 30-case automated test script in Node/TypeScript covering (a) Hebrew prompts requesting file/shell tool calls, (b) mixed Hebrew/English React/Electron bug fixes, and (c) multi-turn JSON schema adherence, checking that ≥95% of tool outputs parse cleanly against Zod schemas.

M — Benchmark CPU gate latency and routing accuracy on Ryzen 9 9950X3D — Run the 30-case prompt set through DictaLM-3.0-1.7B and Qwen3.5-4B on CPU-only inference, recording TTFT and classification accuracy; verify that the winning gate model routes ≥92% of prompts accurately with <150 ms TTFT.

L — Implement dynamic gate-to-GPU routing and context-budget manager in KesherAI — Wire the CPU gate model into KesherAI's Electron/Node message pipeline to classify incoming Hebrew/English queries (direct-chat vs. tool-agent vs. heavy-code) and dynamically adjust num_ctx and thinking-mode flags on the 24 GB GPU model; verify end-to-end with an integration test suite showing zero VRAM OOMs across 10 consecutive 32K-token tool-calling sessions.

You can also see how small 4B models perform in agentic routing workflows in Can A 4B Parameter Local AI Model Be Useful?, which breaks down post-trained Qwen3.5-4B variants for local tool routing.
