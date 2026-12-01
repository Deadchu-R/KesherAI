# KesherAI models: picking the ideal…

Source: Gemini research agent's scheduled chat, read by KesherAI on 2026-12-01.

KesherAI#21 KesherAI models: picking the ideal…

Research topic: KesherAI models: picking the ideal local model per task on an RTX 3090 (24GB) + 94GB RAM PC — current best chat/code/vision/Hebrew models, quantization, speed, how LM Studio/Ollama recommend

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

Output rule: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

Gemini said
Executive Summary: The RTX 3090 (24 GB VRAM) + 94 GB RAM Envelope

An NVIDIA RTX 3090 (24 GB GDDR6X at 936 GB/s bandwidth) paired with 94 GB system RAM creates a sharp performance cliff:

Full GPU Residency (<= 22 GB weights + KV cache): Runs at 35–130+ tokens/sec depending on dense vs. Mixture-of-Experts (MoE) active parameters.

RAM Spillover (> 24 GB total footprint): Offloading layers to DDR4/DDR5 system RAM drops throughput by 5x–20x (to ~2–10 tok/s) because PCIe/system RAM bandwidth is ~15–30x slower than GDDR6X. Your 94 GB RAM is therefore best used for OS/app headroom, background embedding/reranking models, CPU-bound ASR/TTS, and warming swapped model weights in page cache, rather than splitting a single 70B+ LLM across GPU and RAM for interactive chat.

1. Best Local Models Per Task on RTX 3090 (2026)
Task	Top Model Pick	Quant & VRAM Footprint	Expected Speed (RTX 3090)	Runner-Up / Trade-Off
General Chat & Reasoning	Qwen3.8-27B (Dense, Apache 2.0)	Q4_K_M (~17.1 GiB) + F16 KV cache (~21.3 GiB @ 64K ctx)	~45–50 tok/s decode; ~0.11s TTFT	Gemma 4 31B-it (Q4_K_M + Q8_0 KV cache = ~21.9 GiB @ 64K): better prose, 4x slower TTFT (~0.42s).
Coding & Agentic Loops	Qwen3.8-27B or Qwen3-Coder-30B-A3B (MoE)	Q4_K_M (~17.1 GiB) or IQ4_XS (~16.5 GiB)	~45–50 tok/s (27B dense); ~100–130 tok/s (30B-A3B MoE)	Qwen3.6-27B (Q4_K_M): slightly slower multi-step agent recovery than 3.8-27B.
Vision & Built-in Browser	Gemma 4 31B-it (Native VLM + strict tool calls)	Q4_K_M + 1.12 GiB mmproj + Q8_0 KV cache (~22.5 GiB)	~40–45 tok/s	Qwen3.8-27B (0.86 GiB projector) or Ministral-3 14B (Q6_K, ~12 GiB) when leaving VRAM headroom for simultaneous TTS/STT.
Hebrew (Sovereign / High-Register)	Dicta-LM 3.0 24B (Mistral-Small-3.1 base, 65K ctx)	Q4_K_M (~14.5 GiB) or Q5_K_M (~17.2 GiB)	~50–55 tok/s	HEBATRON 30B-A3B (Nemotron-3 MoE, 3B active, 65K ctx): ~9x active compute efficiency (~110+ tok/s) with strong Hebrew morphological precision.
Fast Routing / Background / Phone Sync	Qwen3.5-9B or Gemma 4 E4B	Q5_K_M (~6.5 GiB) or Q8_0 (~9.5 GiB)	~90–120 tok/s	Fits alongside a 14B model or runs in <1.5 GB VRAM for instant intent classification.
2. Quantization & Format Trade-Offs on RTX 3090

GGUF (Q4_K_M / IQ4_XS / Q5_K_M): The universal standard via llama.cpp. Uses per-layer mixed precision (K-quants give sensitive attention layers 5–6 bits). On an RTX 3090, Q4_K_M preserves ~95–99% of BF16 benchmark accuracy while fitting 27B–31B models comfortably inside 24 GB.

KV Cache Quantization (Q8_0 + Flash Attention): Crucial for 32K–64K context windows on 24 GB. Enabling Flash Attention and setting KV cache to Q8_0 cuts context memory in half with negligible perplexity loss; avoid Q4_0/Q4_1 KV cache for coding agents, as syntax accuracy degrades.

EXL2 (ExLlamaV2) & AWQ: EXL2 delivers 15–30% higher token generation speed than GGUF on NVIDIA Tensor Cores and supports fractional bitrates (e.g., 4.25 bpw or 4.65 bpw) to pack exact byte budgets into 24 GB. However, EXL2 is NVIDIA-only and cannot fall back to CPU/RAM or Apple Silicon.

3. What Competitors Do (and How They Recommend Models)

LM Studio (lmstudio.ai)

How it works: Bundles llama.cpp (CUDA/Vulkan/Metal) and MLX. Uses a pre-load hardware estimator (lms load --estimate-only and UI color badges: green/yellow/red) that computes exact GGUF weight size + Flash Attention KV cache + multimodal projector (mmproj) size against detected VRAM and system RAM.

What to take: The pre-load memory budget calculator (accounting for context length and vision projectors before allocating) and per-model saved load profiles.

What to leave: Manual single-model loading workflows—by default, external API callers cannot trigger automatic unloading/swapping between task-specific models without manual UI intervention or CLI scripts.

Ollama (ollama.com / github.com/ollama/ollama)

How it works: Wraps llama.cpp behind a background daemon with automatic layer offloading (inspects free VRAM via CUDA/ROCm drivers and spills excess layers to system RAM) and automatic lifecycle management (OLLAMA_KEEP_ALIVE unloads idle models and hot-swaps on incoming requests).

What to take: Automatic on-demand model swapping with configurable keep-alive TTLs and OpenAI-compatible routing.

What to leave: Silent RAM spillover—allowing a 32B Q6_K model to silently spill 4 layers into system RAM degrades RTX 3090 speed from 45 tok/s to 8 tok/s without warning the user. Also avoid its default 4096 context truncation.

Jan (jan.ai / github.com/menloresearch/jan)

How it works: Open-source (Apache 2.0) local-first desktop app built on llama.cpp (Cortex engine) with hardware-filtered model hub tags ("Recommended for your GPU") and local OpenAI-compatible server endpoints.

What to take: Curated, hardware-gated model presets ("Best for 24 GB VRAM") instead of exposing raw Hugging Face quant matrices to non-technical users.

What to leave: Single-model-at-a-time chat assumptions that don't distinguish between coding agents, Hebrew chat, and vision/browser tasks.

llama-swap (github.com/mostlygeek/llama-swap)

How it works: Lightweight transparent proxy in front of llama-server binaries that inspects the requested model field in OpenAI API payloads, kills/unloads the current process, and boots the requested model with custom CLI flags (--ctx-size, --cache-type-k q8_0, --mmproj).

What to take: Process-level hot-swapping driven by task intent so KesherAI can switch between a 22 GB Vision/Browser model and a 21 GB Coding/Hebrew model cleanly on a single 24 GB card.

What to leave: Cold-start disk read latency if models aren't pre-warmed into the OS page cache (where your 94 GB RAM shines).

Open WebUI (openwebui.com / github.com/open-webui/open-webui)

How it works: Web/mobile-friendly client layer supporting per-workspace/per-agent model pinning, tool-calling pipelines, and hybrid local/cloud fallback.

What to take: Task-scoped model profiles (e.g., pinning a fast model for title generation/routing and a heavy model for coding agents) and seamless mobile-to-desktop API proxying.

What to leave: Heavy multi-user server dependencies (Docker/Postgres/Redis) for a local-first desktop/phone companion.

4. Concrete Plan for KesherAI

Build a Hardware & VRAM Budget Profiler at Startup: Query nvidia-smi / NVML (or Vulkan/Metal equivalents) for exact free VRAM and available system RAM. Reserve 1.5–2.0 GB VRAM overhead for desktop compositors and browser rendering, leaving ~22.0 GB usable VRAM on an RTX 3090.

Enforce a "Zero-Spillover" Fit Formula: Compute Required_VRAM = Weights_Bytes + (Layers * KV_Bytes_Per_Token * Context_Len) + Multimodal_Projector_Bytes. Automatically select the highest quant (Q5_K_M -> Q4_K_M -> IQ4_XS) that fits 100% in VRAM at the target context (32K–64K) with Flash Attention = ON and KV_Cache = Q8_0. Warn explicitly if a user forces a model that spills to system RAM.

Implement Task-Based Auto-Routing with Page-Cache Warming: Map KesherAI's built-in modes to specialized local slots:

Default / Coding Agent: Qwen3.8-27B (Q4_K_M, 64K ctx) or Qwen3-Coder-30B-A3B (IQ4_XS).

Hebrew Language Mode (auto-triggered on Hebrew script input or user toggle): Dicta-LM 3.0 24B (Q4_K_M) or HEBATRON-30B-A3B (Q4_K_M).

Built-in Browser / Vision: Gemma 4 31B-it (Q4_K_M + Q8_0 KV) for strict DOM/tool JSON adherence and screenshot reasoning.

Always-Hot Micro-Slot (<= 2.5 GB VRAM): Keep a tiny router/embedding/whisper-turbo pipeline resident alongside the active 17–20 GB primary model, using the 94 GB system RAM to pin inactive GGUF files in OS page cache (mmap warm) so GPU swaps take ~1.5–2.5 seconds instead of disk-read speeds.

Expose One-Click Hardware Tiers in UI: Present users with curated profiles ("24 GB Performance Tier — RTX 3090/4090") with pre-tested GGUF URLs, chat templates, and optimal sampling parameters (temp, min_p, tool-call grammar), while keeping raw llama-server flags accessible under an "Advanced" drawer.

Enable Phone-to-PC Offloading: When the KesherAI mobile app connects to the desktop host over LAN/Tailscale, route heavy inference (30B coding/Hebrew/vision) to the RTX 3090 orchestrator while falling back to on-device 2B–4B models (Gemma 4 E2B / Dicta-LM 3.0 1.7B) when offline.

5. Recommended Language & Runtime per Component
Component	Recommended Language / Runtime	Why It Fits
Core LLM / VLM Inference Engine	C++ / CUDA (llama.cpp / llama-server) (optional ExLlamaV2 plugin for NVIDIA-only speed)	Native GGUF Q4_K_M/IQ4_XS + Q8_0 KV cache + Flash Attention support, multimodal mmproj support, and cross-platform portability (CUDA on RTX 3090, Metal on Mac).
VRAM Profiler & Process Supervisor (Hot-Swapper)	Rust (or Go)	Zero-overhead daemon, direct NVML C-bindings (nvml-wrapper) for sub-millisecond VRAM polling, reliable child-process lifecycle management, and mmap page-cache pre-warming across your 94 GB RAM.
Task Router & OpenAI-Compatible Gateway	TypeScript (Node.js / Bun) or Rust	Low-latency HTTP/SSE streaming proxy that detects Hebrew Unicode ranges, image attachments, or coding-agent tool schemas and triggers the right model slot before forwarding tokens.
Desktop & Mobile UI	TypeScript (React / React Native or Tauri)	Shares state, VRAM budget gauges, and model profile manifests cleanly across computer and phone clients.
Sources

Kingy AI — Qwen3.8 vs Qwen3.6 vs Gemma 4: 24GB GPU Test (Aug 2026)

Pierre Kasparian — Qwen3.8 vs Gemma 4: Best Local LLM for a 24GB GPU (Aug 2026)

BetterClaw — Gemma vs Qwen (2026): Which Local Model Wins at Each Size (Aug 2026)

DEV Community — How to Run Reliable Local LLM Agents on an RTX 3090 (Jun 2026)

Shmidman et al. — Dicta-LM 3.0: Advancing The Frontier of Hebrew Sovereign LLMs (arXiv:2602.02104, Feb 2026)

Hebatron Team — HEBATRON: A Hebrew-Specialized Open-Weight Mixture-of-Experts Language Model (arXiv:2605.11255, May 2026)

Local AI Zone — GGUF vs EXL2 vs AWQ vs GPTQ Quantization Formats Guide (Aug 2026)

DEV Community — VRAM for Local LLMs: Why Memory Bandwidth Sets Your Tokens Per Second (Sep 2026)

LM Studio Guide — LM Studio System Requirements & Memory Estimation (lms load --estimate-only) (Nov 2026)

InnerZero — Running Multiple AI Models on One PC: Ollama vs LM Studio Swapping

Open WebUI Docs — Open WebUI & Jan Architecture Comparison (Aug 2026)

Reddit r/LocalLLaMA — Local AI: Managing VRAM by Dynamically Swapping Models via API (llama-swap)

Tasks: [S] Implement NVML/system-RAM hardware detector and exact GGUF + Q8_0 KV cache + mmproj VRAM fit calculator; [M] Build curated 24GB hardware model preset registry (Qwen3.8-27B, Qwen3-Coder-30B-A3B, Gemma 4 31B-it, Dicta-LM 3.0 24B, HEBATRON-30B-A3B) with optimal llama-server flags; [L] Build task-aware model router and hot-swap supervisor with RAM page-cache warming for seamless switching across chat, Hebrew, coding agent, and browser vision modes.
