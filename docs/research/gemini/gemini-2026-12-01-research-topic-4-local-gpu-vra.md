# Research topic 4: Local GPU VRAM and…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#17 Research topic 4: Local GPU VRAM and unified-memory scheduling when running LLMs, image/video generators, and STT/TTS models together — how Ollama, LM Studio, ComfyUI, and llama.cpp load, quantize, share, and evict models without OOM crashes.

## 1. Executive Summary & Architectural Problem

Running a multimodal local-first desktop assistant like KesherAI requires orchestrating four fundamentally different memory workloads on a single consumer machine (typically 8–24 GB discrete GPU VRAM + 32–96 GB system RAM, or 16–128 GB Apple Silicon / AMD unified memory):

1. **Autoregressive LLMs & VLMs** (long-lived weights + dynamically growing KV cache + vision `mmproj` encoders).
2. **Image & Video Diffusion Pipelines** (multi-stage bursts: text encoders $\rightarrow$ UNet/DiT denoiser $\rightarrow$ VAE decoder, where peak activation memory spikes during VAE decode).
3. **Always-On Audio Pipelines** (VAD, streaming STT, neural TTS).
4. **Desktop Compositor & Built-in Browser** (Electron/Chromium GPU process, OS display server, consuming 0.8–2.0 GB VRAM).

When these runtimes operate independently without a central memory broker, they fail in three predictable ways:
* **Silent WDDM/UVM Spillover:** Windows WDDM and NVIDIA Unified Virtual Memory (UVM) transparently page overflowing VRAM tensors into system RAM over PCIe, degrading LLM generation from ~45 tok/s to ~1.5 tok/s (a 30x slowdown) rather than failing cleanly.
* **Linux Host OOM Killer (`SIGKILL`):** On unified-memory devices (Apple Silicon, Jetson, AMD APUs) or Linux systems without swap headroom, simultaneous allocations trigger the kernel OOM killer before CUDA can return a catchable `cudaErrorMemoryAllocation`.
* **Allocator Fragmentation & Zombie Reservations:** PyTorch's CUDA caching allocator (used by ComfyUI) and `llama.cpp` processes retain freed VRAM blocks in private pools, starving sibling processes even when aggregate free memory appears sufficient.

---

## 2. Competitor & Runtime Analysis

### 2.1 Ollama (`ollama/ollama`)
* **Repository & Docs:** [github.com/ollama/ollama](https://github.com/ollama/ollama) | [Ollama Memory & Scheduling Issues (#19182, #18396)](https://github.com/ollama/ollama/issues/19182)
* **How it Loads & Quantizes:**
  * Wraps `llama.cpp` runners behind a Go HTTP scheduler (`server/sched.go`).
  * Automatically discovers GPU free VRAM and calculates layer offload counts (`num_gpu`), splitting layers between VRAM and system RAM if a model exceeds `AvailableVRAM - OLLAMA_GPU_OVERHEAD`.
  * Supports runtime KV-cache quantization (`OLLAMA_KV_CACHE_TYPE=q8_0` or `q4_0` paired with `OLLAMA_FLASH_ATTENTION=1`), cutting KV cache memory by ~50–75%.
  * Defaults `OLLAMA_MAX_LOADED_MODELS` to `3 * num_gpus` (or `3` for CPU) and `OLLAMA_CONTEXT_LENGTH` dynamically (4k/32k/256k based on detected VRAM).
* **How it Shares & Evicts:**
  * Uses a time-based `keep_alive` TTL (default `5m`, overridable per API call or via `OLLAMA_KEEP_ALIVE`).
  * When `OLLAMA_MAX_LOADED_MODELS=1` and a request arrives for a non-resident model, the scheduler marks the resident runner to expire immediately once idle and queues the incoming request.
* **Known Failure Modes (from 2026 issue tracker):**
  * **Pending Eviction Cancellation Bug (#19182):** If a runner is marked "expire immediately" while finishing a generation, and a secondary client/health-check sends a request to that resident model carrying `keep_alive: "30m"`, the scheduler overwrites the expiration timer and cancels eviction, stalling queued models indefinitely.
  * **Unified-Memory `mmproj` Blindness (#18396):** On unified-memory hardware, `shouldDisableMMProjOffload` checks GPU `FreeMemory` without accounting for host RAM pressure from `--load-mode dio`, causing the Linux OOM killer to `SIGKILL` the runner instead of falling back to CPU projector execution.
  * **Multi-Slot Multiplier:** Setting `OLLAMA_NUM_PARALLEL=4` multiplies KV cache VRAM allocation by 4x even when only one user is active.

### 2.2 LM Studio (`lmstudio-ai`)
* **Documentation & Ecosystem:** [LM Studio Idle TTL & Auto-Evict Docs](https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict) | [pi-lmstudio-evict](https://pi.dev/packages/pi-lmstudio-evict)
* **How it Loads & Quantizes:**
  * Dual-engine architecture: `llama.cpp` (CUDA/Vulkan/Metal) for GGUF models and native **MLX** on Apple Silicon unified memory (delivering ~26–30% higher token throughput on M-series chips by avoiding PCIe copy abstractions).
  * Provides manual and automated GPU layer offload sliders plus explicit Memory Guardrails (refusing loads or warning when estimated weights + KV cache exceed safe VRAM/RAM thresholds).
* **How it Shares & Evicts:**
  * **Just-In-Time (JIT) Loading:** Incoming `/v1/chat/completions` requests automatically load the requested model if absent.
  * **Auto-Evict ("Only Keep Last JIT Loaded Model"):** Enabled by default; unloads previously JIT-loaded models before loading a new one, enforcing at most 1 JIT-loaded model in memory.
  * **Idle TTL:** Configurable global and per-request `"ttl"` parameter (default 60 minutes) that unloads idle JIT models.
* **Known Failure Modes:**
  * **Manual vs. JIT Split-Brain:** Models loaded explicitly via GUI or `lms load` are exempt from Auto-Evict and carry no default TTL, causing VRAM accumulation alongside JIT models.
  * **Duplicate Instance Loading:** Calling `lms load` on an already-loaded model spawns a second copy (`model:2`), doubling VRAM usage unless checked first.
  * **Electron Overhead:** The LM Studio desktop app itself consumes ~0.5–1.4 GB RAM and up to ~1.2 GB VRAM for its Chromium UI.

### 2.3 ComfyUI (`comfyanonymous/ComfyUI`)
* **Repository & Internals:** [github.com/comfyanonymous/ComfyUI/blob/master/comfy/model_management.py](https://github.com/comfyanonymous/ComfyUI/blob/master/comfy/model_management.py)
* **How it Loads & Manages VRAM:**
  * Implements a fine-grained state machine (`VRAMState`: `DISABLED`, `NO_VRAM`, `LOW_VRAM`, `NORMAL_VRAM`, `HIGH_VRAM`, `SHARED`) inside `comfy/model_management.py`.
  * Rather than loading an entire diffusion pipeline into VRAM at once, `LOW_VRAM` and `NORMAL_VRAM` stream individual model modules/layers onto the GPU for forward passes and offload inactive stages (e.g., T5-XXL text encoder or VAE) back to pinned host RAM.
  * Supports `--reserve-vram <GB>` CLI flag to carve out a hard safety buffer for the OS compositor or co-resident apps.
* **How it Shares & Evicts:**
  * Uses `free_memory()` with a three-tier eviction priority: (1) models already partially offloaded to CPU, (2) models with the lowest active reference count, (3) largest memory footprint first.
  * Exposes `POST /free` (`{"unload_models": true, "free_memory": true}`) which invokes `unload_all_models()` and `soft_empty_cache()` (`torch.cuda.empty_cache()` + `ipc_collect()`).
* **Known Failure Modes:**
  * **Queued `/free` Endpoint:** HTTP `POST /free` queues behind the currently executing prompt graph; it cannot preempt an active generation.
  * **Node Output Cache Pinning:** Intermediate latent/image tensors cached between node executions remain pinned in VRAM/RAM until the node cache is explicitly cleared.
  * **Custom Node Leaks:** Third-party custom nodes that allocate CUDA tensors outside `comfy.model_management.LoadedModel` wrappers are invisible to `unload_all_models()`.

### 2.4 `llama.cpp` (`ggml-org/llama.cpp`) & External Orchestrators (`llama-swap`, Nixie)
* **Repository & Discussions:** [github.com/ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | [Router Mode Discussion #28388](https://github.com/ggml-org/llama.cpp/discussions/28388) | [OSDI '26 Nixie Paper](https://www.usenix.org/system/files/osdi26-xu-yechen.pdf)
* **How it Loads & Quantizes:**
  * Supports granular GGUF quantization (Q4_K_M, Q5_K_M, IQ4_XS, Q8_0) and split CPU/GPU execution (`-ngl <layers>`), allowing small router/classifier models (e.g., 2B parameters) to be pinned strictly to CPU (`-ngl 0`) while heavy models run on GPU.
  * Features `--fit` (automatic parameter fitting to available VRAM), `--flash-attn`, and quantized KV caches (`-ctk q8_0 -ctv q8_0`).
* **How it Shares & Evicts:**
  * **`llama-server` Router Mode:** Manages child `llama-server` processes up to `--models-max` with `--sleep-idle-seconds` to evict inactive models and their KV caches. However, router mode spawns isolated child processes (multiplying `--cache-ram` per instance) and can fail to auto-evict a giant resident model when a second model is requested unless explicitly drained (#18939).
  * **Proxy Orchestrators (`llama-swap` / `gpu-swap`):** Place lightweight HTTP gateways on stable local ports; when a request arrives for an unloaded backend (LLM, ComfyUI, TTS), the proxy drains in-flight requests, terminates or unloads conflicting processes, and starts the target workload with anti-thrash cooldowns.
  * **Kernel/Shim Multiplexing (OSDI '26 Nixie):** Demonstrates that NVML idle polling takes ~600 ms and naive UVM demand-paging causes severe PCIe thrashing; chunked (128 MB) tier migration between VRAM, pinned host RAM, and paged RAM prevents thrashing without driver changes.

---

## 3. What to Take and What to Leave

| Source | What to Take | What to Leave |
| :--- | :--- | :--- |
| **Ollama** | Pre-flight VRAM arithmetic (`weights + KV_cache + overhead <= free_vram`), `q8_0` KV cache + Flash Attention defaults (`~50%` KV memory savings), and explicit `keep_alive: 0` immediate unload semantics. | Multi-model default (`3 * num_gpus`), dynamic unbounded context scaling on constrained cards, and mutable `keep_alive` timers that can cancel a pending eviction. |
| **LM Studio** | Dual-backend dispatch (**MLX** on macOS Apple Silicon, **`llama.cpp`** on Windows/Linux), strict single-heavy-model Auto-Evict policy for JIT requests, and pre-load deduplication checks so identical models are never loaded twice. | Split lifecycle rules between manually loaded vs. JIT models, and Electron UI process bloat per model runner. |
| **ComfyUI** | `VRAMState` tiering (`LOW_VRAM` / `NORMAL_VRAM`), `--reserve-vram` guardrail flag, stage-wise offloading (T5/CLIP on CPU, UNet/DiT on GPU), and calling `unload_all_models()` + `soft_empty_cache()` immediately after batch completion. | Keeping diffusion weights resident in VRAM after generation finishes, and relying solely on HTTP `/free` without process-level fallback for leaky custom nodes. |
| **`llama.cpp` & `llama-swap`** | Asymmetric CPU/GPU placement (pinning small router/tool models and audio models to CPU RAM while reserving GPU VRAM for one heavy workload), drain-before-evict request queuing, and anti-thrash cooldown timers. | Running `llama-server` router mode with unbounded per-child `--cache-ram` pools that exhaust host RAM. |

---

## 4. Concrete Implementation Plan for KesherAI

1. **Establish a Hardware-Aware Memory Budget at Startup:**
   * Query physical hardware capabilities once at launch and refresh dynamically every 250 ms:
     * **Discrete GPU (NVIDIA/AMD/Intel):** Separate `VRAM_total` and `RAM_total`. Reserve `VRAM_os_guard = max(1.5 GB, 10% of VRAM_total)` for Electron UI, built-in browser, and OS compositor.
     * **Unified Memory (Apple Silicon, AMD VGM, Jetson):** Treat `Unified_budget = 0.75 * RAM_total` as a single shared pool across CPU and GPU allocations; never treat GPU free memory and host free memory as additive.
2. **Partition Models into Three Scheduling Classes:**
   * **Class A — CPU-Pinned Resident (~2–4 GB Host RAM, 0 GB VRAM):** Silero VAD, Moonshine v2 Streaming STT (INT8), Kokoro-82M TTS (INT8), and KesherAI's lightweight 2B–4B intent/routing LLM (`-ngl 0`). These never touch GPU VRAM and remain warm permanently for sub-300 ms responsiveness.
   * **Class B — Interactive GPU Resident (1 Exclusive Slot, `VRAM_budget`):** Primary chat/coding LLM or VLM (`llama-server` on Windows/Linux with `-fa -ctk q8_0 -ctv q8_0`, or `mlx_lm.server` on macOS). Enforces single-instance deduplication and configurable idle TTL (default 10 minutes).
   * **Class C — Bursty Exclusive GPU Jobs (Preemptive, `VRAM_budget`):** ComfyUI image/video generation workers (`--reserve-vram 1.5 --lowvram` on $\le$12 GB cards, `--normalvram` on $\ge$16 GB cards).
3. **Implement a Central Resource Broker (`vram-broker`) with Drain-and-Evict State Machine:**
   * Route all internal KesherAI calls (chat, coding agent, image/video studio, browser vision) through a single local broker managing stable internal ports.
   * Maintain an explicit state per worker: `UNLOADED` $\rightarrow$ `LOADING` $\rightarrow$ `READY` $\rightarrow$ `BUSY` $\rightarrow$ `DRAINING` $\rightarrow$ `EVICTING`.
   * **Preemption Rule (Class C Image/Video Request Arrives):**
     1. Broker pauses new Class B LLM queue dispatch and waits for active token stream to finish (or aborts if user cancels).
     2. Broker sends graceful unload (`keep_alive: 0` or `SIGTERM` to `llama-server` child) and polls NVML/Metal until `VRAM_used` drops below threshold (hard timeout 3 seconds, escalating to `SIGKILL` / `TerminateProcess` to guarantee WDDM/CUDA context teardown).
     3. Broker dispatches job to ComfyUI worker; upon completion, immediately calls `POST /free` (`{"unload_models": true, "free_memory": true}`) and marks Class C idle.
     4. Apply a **15-second anti-thrash cooldown** before reloading Class B LLM if rapid follow-up image edits occur.
4. **Prevent Silent WDDM/UVM Spillover Before Loading:**
   * Parse GGUF header metadata (tensor sizes, layer count, `n_embd`, `n_head_kv`) before spawning `llama-server` to compute exact memory footprint:
     $$\text{VRAM}_{\text{req}} = \text{Weights}_{\text{GPU}} + \text{KV}_{\text{cache}}(\text{ctx}, \text{q8\_0}) + \text{mmproj}_{\text{vision}} + 0.6\text{ GB runtime overhead}$$
   * If $\text{VRAM}_{\text{req}} > \text{VRAM}_{\text{free}}$, automatically step down `n_ctx` (e.g., 32k $\rightarrow$ 16k $\rightarrow$ 8k), disable GPU offload for `mmproj` (`--no-mmproj-offload`), or compute exact partial layer offload (`-ngl`) and warn the user in the UI badge rather than letting Windows silently spill into RAM at 1.5 tok/s.
5. **Reclaim PyTorch Fragmentation After Video/Image Bursts:**
   * Run ComfyUI in an isolated worker process rather than inside the main daemon. If `VRAM_used` remains >500 MB above baseline 2 seconds after `POST /free` (caused by custom node leaks or PyTorch allocator fragmentation), recycle the ComfyUI worker process during idle windows.

---

## 5. Language and Runtime Selection per Component

* **Resource Broker & Telemetry Collector:** **Rust** (compiled as a native sidecar or Node N-API addon via `napi-rs`) using `nvml-wrapper` (NVIDIA), `dxgi` (Windows AMD/Intel), `IOKit` (macOS), and `sysinfo`. Rust provides deterministic memory safety, zero GC pauses, and <10 MB memory footprint.
* **LLM / VLM Inference Engine:** **C++ (`llama.cpp` `llama-server`)** on Windows/Linux (CUDA/Vulkan) and **Python/C++ (`mlx-lm` / `mlx-vlm`)** on macOS Apple Silicon for native unified-memory bandwidth.
* **Image & Video Pipeline Worker:** **Python 3.12 + PyTorch** running ComfyUI headless (`--dont-print-server --disable-auto-launch`) with `comfy.model_management` tensor streaming.
* **Audio Pipeline (VAD / STT / TTS):** **C++ / Rust ONNX Runtime (`ort`)** pinned to CPU/NPU (`0 MB VRAM`).

---

## 6. Sources Named

1. Ollama GitHub Issue #19182 — *Pending eviction (`OLLAMA_MAX_LOADED_MODELS=1`) is cancelled when a request for the resident model carries `keep_alive`* ([github.com/ollama/ollama/issues/19182](https://github.com/ollama/ollama/issues/19182))
2. Ollama GitHub Issue #18396 — *Jetson Orin Nano 8GB: Gemma 4 E4B OOM with unified-memory `mmproj` offload and `--load-mode dio`* ([github.com/ollama/ollama/issues/18396](https://github.com/ollama/ollama/issues/18396))
3. Safeguard Security Engineering Blog — *Ollama `keep_alive`: why the first request is slow and how to fix it* ([safeguard.sh/resources/blog/ollama-keep-alive-model-unload-settings](https://safeguard.sh/resources/blog/ollama-keep-alive-model-unload-settings))
4. Local AI Master — *Ollama Out of Memory: CUDA and RAM Crash Fixes (`sched.go`, `OLLAMA_GPU_OVERHEAD`, `OLLAMA_KV_CACHE_TYPE`)* ([localaimaster.com/blog/ollama-out-of-memory-errors](https://localaimaster.com/blog/ollama-out-of-memory-errors))
5. LM Studio Developer Documentation — *Idle TTL and Auto-Evict* ([lmstudio.ai/docs/developer/core/ttl-and-auto-evict](https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict))
6. Pi Coding Agent Package — *`pi-lmstudio-evict`: Model switching, duplicate reaping, and JIT TTL healing* ([pi.dev/packages/pi-lmstudio-evict](https://pi.dev/packages/pi-lmstudio-evict))
7. LocalLLM.in — *LM Studio VRAM Requirements & Spillover Benchmarks (MLX vs. GGUF)* ([localllm.in/blog/lm-studio-vram-requirements-for-local-llms](https://localllm.in/blog/lm-studio-vram-requirements-for-local-llms))
8. ComfyUI Source Code — *`comfy/model_management.py` (`VRAMState`, `free_memory`, `unload_all_models`)* ([github.com/comfyanonymous/ComfyUI/blob/master/comfy/model_management.py](https://github.com/comfyanonymous/ComfyUI/blob/master/comfy/model_management.py))
9. DeepWiki ComfyUI Analysis — *Model Management and Memory Eviction Priority* ([deepwiki.com/comfyanonymous/ComfyUI/2.3-model-management-and-memory](https://deepwiki.com/comfyanonymous/ComfyUI/2.3-model-management-and-memory))
10. ComfyUI Timesaver Nodes (`TS_FreeVRAM`) & `YG Clean VRAM` — *In-process `unload_all_models()` and `soft_empty_cache()` vs. queued `/free` HTTP endpoint* ([comfy.icu/node/TS_FreeVRAM](https://comfy.icu/node/TS_FreeVRAM))
11. `llama.cpp` Discussion #28388 — *Behaviour of `--cache-ram` and `--models-max` in router mode* ([github.com/ggml-org/llama.cpp/discussions/28388](https://github.com/ggml-org/llama.cpp/discussions/28388))
12. `llama.cpp` Discussion #18939 — *Model router auto-unload behavior on VRAM saturation* ([github.com/ggml-org/llama.cpp/discussions/18939](https://github.com/ggml-org/llama.cpp/discussions/18939))
13. USENIX OSDI '26 (Xu et al.) — *Efficient, Transparent Temporal Multiplexing for Consumer GPUs (Nixie)* ([usenix.org/system/files/osdi26-xu-yechen.pdf](https://www.usenix.org/system/files/osdi26-xu-yechen.pdf))
14. Open-Source GPU Orchestrator (`gpu-swap` / `llama-swap` architecture) — *Port-gateway queuing, safe drain, and anti-thrash cooldowns across `llama.cpp`, Ollama, ComfyUI, and TTS* ([reddit.com/r/LocalLLM/comments/1x39v4c](https://www.reddit.com/r/LocalLLM/comments/1x39v4c/i_built_an_opensource_gpu_orchestrator_that_lets/))
15. Hardware Sizing Benchmark Gist (`elix22`) — *Unified Memory vs. Discrete VRAM budgets and Electron idle overhead* ([gist.github.com/elix22/8604ec14d65c86fa2c1c468710963bc8](https://gist.github.com/elix22/8604ec14d65c86fa2c1c468710963bc8))

Tasks: [S] Build a cross-platform GPU/unified-memory telemetry probe (NVML, DXGI, IOKit) returning live free VRAM and system RAM; [M] Implement GGUF header parser and pre-flight VRAM/KV-cache calculator to prevent WDDM/UVM RAM spillover; [L] Build the `vram-broker` drain-and-evict process supervisor coordinating `llama-server`, MLX, ComfyUI `/free` workers, and CPU-pinned audio models with anti-thrash cooldowns; [S] Add a live VRAM/RAM allocation bar and eviction status indicator to the KesherAI desktop header.

## Sources

- [Ollama Issue #19182 - Pending eviction cancelled by keep_alive](https://github.com/ollama/ollama/issues/19182)
- [Ollama Issue #18396 - Jetson Orin Nano unified-memory OOM with mmproj](https://github.com/ollama/ollama/issues/18396)
- [Ollama keep_alive and memory management guide - Safeguard](https://safeguard.sh/resources/blog/ollama-keep-alive-model-unload-settings)
- [Ollama Out of Memory: CUDA and RAM Crash Fixes - Local AI Master](https://localaimaster.com/blog/ollama-out-of-memory-errors)
- [LM Studio Idle TTL and Auto-Evict Documentation](https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict)
- [pi-lmstudio-evict - Model switching and JIT TTL healing](https://pi.dev/packages/pi-lmstudio-evict)
- [LM Studio VRAM Requirements & Spillover Benchmarks](https://localllm.in/blog/lm-studio-vram-requirements-for-local-llms)
- [ComfyUI model_management.py source code](https://github.com/comfyanonymous/ComfyUI/blob/master/comfy/model_management.py)
- [ComfyUI Model Management and Memory Architecture - DeepWiki](https://deepwiki.com/comfyanonymous/ComfyUI/2.3-model-management-and-memory)
- [TS Free VRAM Node - In-process model unloading in ComfyUI](https://comfy.icu/node/TS_FreeVRAM)
- [llama.cpp Discussion #28388 - Behaviour of --cache-ram in router mode](https://github.com/ggml-org/llama.cpp/discussions/28388)
- [llama.cpp Discussion #18939 - Model router auto-unload behavior](https://github.com/ggml-org/llama.cpp/discussions/18939)
- [Efficient, Transparent Temporal Multiplexing for Consumer GPUs (OSDI 2026)](https://www.usenix.org/system/files/osdi26-xu-yechen.pdf)
- [Open-source GPU orchestrator for llama.cpp, Ollama, ComfyUI, and TTS](https://www.reddit.com/r/LocalLLM/comments/1x39v4c/i_built_an_opensource_gpu_orchestrator_that_lets/)
- [Local AI Models Memory Budget & Electron Overhead Benchmark](https://gist.github.com/elix22/8604ec14d65c86fa2c1c468710963bc8)

## Tasks

- S: Build a cross-platform GPU and unified-memory telemetry probe returning live free VRAM, system RAM, and OS compositor reservation. (done when: CLI/IPC probe outputs accurate total/free VRAM and unified/system RAM across Windows (NVML/DXGI), Linux, and macOS (IOKit) within 1 ms.)
- M: Implement a GGUF header parser and pre-flight VRAM/KV-cache calculator to prevent silent WDDM/UVM RAM spillover before loading models. (done when: Unit tests pass against sample GGUF headers (dense and MoE, with/without mmproj) and automatically clamp context length or GPU layers when free VRAM is exceeded.)
- L: Build the central `vram-broker` drain-and-evict supervisor coordinating `llama-server`/MLX, ComfyUI `/free` workers, and CPU-pinned audio models with a 15s anti-thrash cooldown. (done when: Integration test runs concurrent chat, image generation, and voice STT/TTS workloads on a 12 GB and 24 GB GPU without OOM crashes or zombie VRAM leaks.)
- S: Add a live VRAM/RAM allocation bar and active model eviction control to the KesherAI desktop UI. (done when: Desktop header renders real-time VRAM/RAM usage bar and active loaded model chips, and allows one-click manual eviction.)

## Language and weight

### Language and Runtime Breakdown (KesherAI Resource Orchestrator)

1. **VRAM & Process Supervisor Daemon (Rust or Go, ~8–15 MB RSS, <0.5 ms scheduling loop):**
   * **Gain:** Direct, zero-GC access to NVML (`nvml-wrapper` in Rust), Windows DXGI / Linux `/sys/class/drm` / macOS `IOKit` unified-memory pressure counters, and OS child-process groups (`Job Objects` on Windows, `cgroups v2` on Linux). Eliminates Node.js V8 heap overhead and ensures deterministic drain-and-evict signaling before CUDA `cudaMalloc` failures occur.
   * **Cost:** Requires cross-platform N-API or local Unix/named-pipe IPC bridge into KesherAI's Node.js/Electron backend.
   * **Measure first:** Measure `nvmlDeviceGetMemoryInfo` + `nvmlDeviceGetComputeRunningProcesses` polling overhead (target <0.2 ms at 250 ms intervals) and child-process kill-to-VRAM-release latency across Windows WDDM and Linux DRM.

2. **LLM & Multimodal Embedding Inference (`llama.cpp` `llama-server` C++ binary):**
   * **Gain:** Native C++20/CUDA/Metal/Vulkan execution with `--fit`, `--flash-attn`, `--cache-type-k q8_0`, and CPU-pinned small router models (`-ngl 0`) leaving 100% of GPU VRAM available for diffusion/video or large reasoning models when needed.
   * **Cost:** Separate OS process per active GGUF model (or router pool), requiring explicit HTTP `/slots` drain checks before termination.
   * **Measure first:** Measure cold-load throughput (MB/s from NVMe to VRAM with `mmap` enabled vs. disabled on Windows) and KV-cache VRAM growth per 1k tokens at `q8_0` vs. `f16`.

3. **Image & Video Diffusion Worker (Python + PyTorch + ComfyUI Backend Engine):**
   * **Gain:** Reuses ComfyUI's battle-tested `comfy.model_management` tensor offloader (`LOW_VRAM` / `NORMAL_VRAM` / `unload_all_models()` / `soft_empty_cache()`) without loading the web frontend.
   * **Cost:** PyTorch CUDA caching allocator holds ~600 MB–1.5 GB of reserved blocks even after model unload unless `POST /free` (`{"unload_models": true, "free_memory": true}`) and `torch.cuda.empty_cache()` are triggered explicitly.
   * **Measure first:** Measure residual VRAM held by the Python worker after `/free` and compare cold-start Python import time (~2.5s) against keeping the Python interpreter warm with zero models in VRAM.

4. **Always-On Audio Models — VAD, STT, TTS (C++ / Rust ONNX Runtime on CPU/NPU):**
   * **Gain:** Running Silero VAD, Moonshine v2 Streaming INT8, and Kokoro-82M INT8 on CPU/NPU consumes **0 MB of GPU VRAM**, completely eliminating VRAM contention and eviction thrashing during voice conversations while an LLM or image generator occupies the GPU.
   * **Cost:** Consumes ~1.2–1.8 GB of system RAM and 2–4 CPU threads.
   * **Measure first:** Measure CPU thread contention when `llama-server` prompt processing runs concurrently with ONNX Runtime STT/TTS on high-core-count CPUs.
