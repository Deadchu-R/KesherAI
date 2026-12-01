# llama.cpp speed on one RTX 3090

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said Schedule this task: run it once tonight at 01:15 (Israel time). Title the chat exactly as the next l…

Schedule this task: run it once tonight at 01:15 (Israel time). Title the chat exactly as the next line.

KesherAI research: llama.cpp speed on one RTX 3090

Prompt processing and generation tuning (flash attention, KV cache quantization, batch/ubatch, slots, prompt cache reuse, speculative decoding/MTP, MoE expert offload to RAM) with numbers; why prompt speed drops under shared GPU load; how to cut the first-turn time of an agent with a ~15K-token tool list.

Context: KesherAI is an open-source, local-first AI desktop app. PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; llama.cpp server.

Output: 1) a short report with sources (links); 2) "Language and weight"; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

I'll have your KesherAI research: llama.cpp speed on one RTX 3090 report ready for you by 1:15 AM tonight (November 30, Israel time).

I'll send you a notification in the mobile app at your scheduled time. You can view or edit your scheduled actions at any time in the left side navigation bar under "Scheduled".

KesherAI research: llama.cpp speed on one RTX 3090
Completed

You said


Gemini said
KesherAI research: llama.cpp speed on one RTX 3090
ran on 30 November at 0:50
1. Technical Report: llama.cpp Tuning on a Single RTX 3090 (24 GB)
A. Prompt Processing (PP) & Token Generation (TG) Tuning

Flash Attention (-fa on) & Ampere KV Cache Quantization (--cache-type-k / -v):

Enabling Flash Attention (-fa on) is mandatory on Ampere (compute capability 8.6) to fuse attention operations and reduce quadratic memory overhead at long context lengths.

The RTX 3090 q4_0 vs. q8_0 Kernel Caveat: While f16 KV cache is the fastest raw option when VRAM allows, quantizing the K cache to q8_0 on an RTX 3090 with Flash Attention can trigger a fallback/unfused dequantization kernel path (see llama.cpp Issue #29371), causing severe prompt evaluation slowdowns and extra scratch-buffer overhead. Switching --cache-type-k q4_0 --cache-type-v q4_0 (or q4_0/q5_1) routes through the fast Ampere path: real-world RTX 3090 benchmarks on a dense 27B model (Qwen 3.6 27B Q5_K_M) show prompt processing jumping ~10× from ~100 t/s (q8_0 K-cache) to ~1,150 t/s (q4_0 K-cache) while holding ~60 t/s generation (Kauan Lopes Benchmarks).

Batch & Micro-Batch Sizing (-b / -ub):

-b (logical batch, default 2048) controls max tokens processed per server step; -ub (physical micro-batch, default 512) controls the maximum chunk fed to the GPU in a single forward pass.

For single-user interactive latency with large agent prompts, -b 2048 -ub 512 (or -ub 1024) saturates the RTX 3090's Tensor Cores during prefill without allocating excessive activation scratch buffers. Pushing -ub to 2048 yields minor PP gains (~5–8%) at the cost of higher peak VRAM spikes and longer decode stalls if a second slot is active (LlamaCppEx Performance Guide).

Parallel Slots (-np) & KV Splitting:

-np N partitions total context -c into N equal slots (slot_ctx = c / N). Setting -np 4 on -c 65536 leaves only 16,384 tokens per slot—immediately truncating a 15K-token tool prompt.

Recommendation: Keep -np 1 (or -np 2 max if background sub-agents run concurrently, doubling -c accordingly) so a single slot retains the full context window without wasting VRAM on idle slot partitions.

Prompt Cache Reuse & Slot Save/Restore:

llama-server enables "cache_prompt": true and RAM-backed idle slot caching (--cache-ram 8192, --cache-idle-slots) by default (llama.cpp Issue #27148). If the longest common prefix (LCP) matches an active or cached slot (-sps similarity threshold), prefill is skipped for the cached prefix.

Launching with --slots --slot-save-path <dir> exposes POST /slots/{id}?action=save and action=restore, restoring a pre-computed KV state from NVMe/RAM in <1–15 ms instead of re-evaluating 15K tokens (llama.cpp Discussion #13606).

Speculative Decoding & Multi-Token Prediction (MTP):

On models with built-in MTP heads (e.g., Qwen 3.6 27B), --spec-type draft-mtp --spec-draft-n-max 2 --parallel 1 boosts code generation from ~33–42 t/s to 60–100+ t/s (+42% to +150%, mean acceptance ~2.56 tokens), at the cost of ~0.6–2.0 GB extra VRAM and an ~18% drop in prompt processing (1,020 t/s 
→
→ 830 t/s) (r/LocalLLM RTX 3090 MTP Benchmarks).

Caveat: Under -np > 1, draft-mtp acceptance currently collapses to 0.0 (llama.cpp Issue #27572), and DFlash/draft models on MoE targets yield smaller gains (+17% to +27% on Qwen 3.6 35B-A3B) due to extra expert activations per rejected token (qwen3.6-speculative-decoding-rtx3090).

MoE Expert Offloading to System RAM (--n-cpu-moe / -ot):

Never lower -ngl on MoE models (which offloads dense attention layers). Instead, keep -ngl 999 so attention, embeddings, and KV cache stay on the RTX 3090 (936 GB/s GDDR6X), and offload cold expert FFN layers to your 96 GB DDR5 system RAM using --n-cpu-moe N or --override-tensor ".ffn_.*_exps.=CPU" (OpenClawDC MoE Offload Guide).

Because a 35B-A3B or 80B-A3B MoE only activates ~3B parameters per token, your Ryzen 9 9950X3D + DDR5 can sustain 45–60 t/s decode while keeping VRAM under 22 GB.

B. Why Prompt Speed Drops Under Shared GPU Load (Windows WDDM)

Silent VRAM Spillover to Shared System Memory: Windows Desktop Window Manager (DWM), Electron apps (KesherAI itself), browsers, and UE5/Unity editors typically consume 1.5–3.5 GB of VRAM. When llama-server allocates close to 24 GB (e.g., >21.5 GB), CUDA/WDDM does not always throw an OOM error; instead, Windows pages weight/KV buffers across PCIe 4.0 x16 (~25 GB/s) into system RAM. Prompt processing collapses by ~9× (e.g., 1,137 t/s 
→
→ 121 t/s) (llama.cpp Issue #30250).

WDDM Time-Slicing & Compute Preemption: Unlike headless Linux TCC mode, Windows WDDM serializes GPU command queues across processes. Hardware-accelerated Electron/Chromium rendering contends for the 3090's copy engines and SM occupancy during large ubatch GEMM dispatches.

Mitigation: Always leave a 2.5–3.0 GB VRAM headroom (target 
≤
21.0
 GB
≤21.0 GB allocation via --fit-target 2560), disable hardware acceleration in secondary background apps if heavy models are loaded, and pass --no-mmap (-lm none) when offloading MoE experts to RAM so Windows does not thrash page faults.

C. Cutting First-Turn TTFT for an Agent with a ~15K-Token Tool List

At ~950 t/s prompt processing, a cold 15,000-token tool list adds ~15.8 seconds of dead air before the first token. Cutting this to <500 ms requires combining four techniques:

Strict Prefix Determinism + Warm Slot Pre-Seeding: Keep the system prompt and tool JSON schemas byte-identical across turns (never inject dynamic timestamps, random UUIDs, or shifting tool orders at the top of the prompt). At app startup/model load, fire a background max_tokens: 1 warmup request with the static system + tool prefix, then save it (POST /slots/0?action=save 
→
→ agent_base.bin) so cold sessions restore KV state in <15 ms (llama.cpp Discussion #13606).

Two-Tier / Lazy Tool Loading (Meta-Tools): Do not inject 15K tokens of full JSON schemas upfront. Expose only 4–6 core tools + a search_tools(query) / load_tool_schema(name) meta-tool (~1.2K tokens total). Only append full schemas into the conversation tail when requested—preserving the cached KV prefix.

Local Semantic Tool Router (CPU Gate): Use a tiny embedder or 1–4B gate model on the Ryzen 9 9950X3D (or in-process cosine similarity over tool descriptions) to select only the top-5 relevant tools (~1.5K tokens) before calling the 3090, cutting cold prefill by 90%.

Compact Tool Schema Minification: Strip verbose markdown descriptions, redundant examples, and whitespace from JSON schemas (JSON.stringify without indentation, concise 1-line parameter descriptions), typically shrinking a 15K-token tool payload to ~6K–8K tokens with zero loss in tool-calling accuracy.

2. Language and Weight

Runtime & Integration Stack (KesherAI):

Inference Engine: Native llama-server.exe (CUDA 12.x build, compiled with GGML_CUDA_FA_ALL_QUANTS=ON if custom-built) managed as a local child process by KesherAI's Node.js / TypeScript main process over [http://127.0.0.1](http://127.0.0.1):<port> (HTTP keep-alive / Undici). Avoid running inside Docker/WSL2 on Windows to eliminate WDDM virtualization overhead and extra VRAM tax.

Client/Orchestration Logic: Keep prompt assembly, deterministic JSON canonicalization, and slot routing in TypeScript in the Node backend so the React renderer never blocks on tokenization or schema filtering.

Model Architecture & Quantization Sweet Spot (Single RTX 3090 24 GB + 96 GB RAM):

Primary Dense Daily Driver (Zero RAM Offload): 24B–27B dense models (e.g., Qwen 3.6 27B / Gemma 4 26B-27B) at Q4_K_M (or IQ4_XS / Q5_K_M when context 
≤
64
K
≤64K). Weight footprint: ~15.5–18.5 GB, leaving 3.0–5.5 GB for q4_0 KV cache (64K–131K context) + MTP draft head + 2.5 GB Windows WDDM safety buffer.

Primary MoE Alternative (Hybrid VRAM + 96 GB DDR5): 35B-A3B to 80B-A3B MoE at Q4_K_M or UD-Q4_K_XL, keeping all attention layers and hot experts in VRAM (-ngl 999) and spilling remaining experts via --n-cpu-moe to stay under 21.0 GB VRAM. Use dense 27B when multi-turn agent stability and MTP speed matter most; use MoE when broad world knowledge is prioritized over MTP decode speed.

3. Concrete Actionable Tasks

S — Enforce a 21.0 GB VRAM ceiling and Ampere Flash Attention defaults in KesherAI's llama-server launcher (-fa on --cache-type-k q4_0 --cache-type-v q4_0 -b 2048 -ub 512 -np 1 --fit-target 2560) — Launch a 27B Q4_K_M model with 64K context while running KesherAI's Electron UI and a browser, verify nvidia-smi reports 
≤
21.5
 GB
≤21.5 GB used (zero Shared GPU Memory growth in Windows Task Manager), and confirm prompt processing exceeds 900 t/s.

S — Canonicalize system prompt and tool definitions in KesherAI's agent builder so static instructions and sorted tool schemas always sit at index 0 of the message array, with dynamic context (timestamps, active file state, retrieved memory) appended at the end — Run two consecutive agent turns with a 15K-token tool list and verify llama-server logs report n_prompt_tokens_cache matching the full system + tool prefix (~15,000 tokens) and turn-2 TTFT drops below 300 ms.

M — Implement startup slot pre-warming and disk persistence (--slots --slot-save-path) in KesherAI's Node backend so changing an agent's toolset pre-computes and saves slot0.bin in the background, restoring it via POST /slots/0?action=restore before the user's first message — Cold-start KesherAI, send a first-turn agent message with a 15K-token tool list, and verify first-turn TTFT is under 600 ms (down from ~15s).

M — Build a JSON schema minifier and two-tier lazy tool loader (list_tools / enable_tools meta-tools) in KesherAI's tool registry so inactive MCP/local tools only expose 1-line summaries until invoked — Measure total injected tool tokens on a 50-tool MCP workspace and verify initial prompt size drops from ~15,000 tokens to < 2,500 tokens while still successfully executing an unprimed tool in 2 turns.

M — Add an automatic hardware-profile calibrator in KesherAI that detects MoE GGUF metadata and sweeps --n-cpu-moe + --spec-type draft-mtp (only when -np 1 and free VRAM 
>
2.5
 GB
>2.5 GB) during model import — Run the calibrator on both a 27B dense GGUF and a 35B+ MoE GGUF and verify it saves per-model launch flags that achieve 
≥
55
 t/s
≥55 t/s decode without triggering Windows WDDM VRAM spillover.

L — Add a local semantic tool router in KesherAI's Node backend using lightweight local embeddings (or a CPU-pinned 1B–3B gate model on the 9950X3D) to dynamically select the top-6 tools per user turn when total registered tools exceed 4K tokens — Benchmark 20 multi-domain agent prompts across a 15K-token tool library and verify 
≥
95
%
≥95% tool-recall accuracy with cold first-turn TTFT under 1.5 seconds.
