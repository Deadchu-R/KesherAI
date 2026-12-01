# the phone's own model when the PC is…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# KesherAI#1: On-Device Fallback LLM Architecture for Android (Snapdragon 8 Elite, 16 GB RAM)

When a user's PC is offline or unreachable, KesherAI on Android (targeting flagship hardware such as Snapdragon 8 Elite with 16 GB LPDDR5X RAM) needs a fast, private, battery-conscious local fallback capable of Hebrew comprehension, structured tool calling, and seamless handoff back to the PC host.

---

## 1. Landscape & Competitor Runtime Analysis

| Runtime / Stack | Hardware Acceleration (SD 8 Elite) | Supported Models | Speed (3B–4B Q4) | Hebrew Support | Tool Calling (JSON/Function) | Battery & Thermal Profile |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Google AICore / Gemini Nano** | Hexagon NPU (vendor-tuned) | Gemini Nano (1.8B / 3.25B) | ~40–60 tok/s | Limited / English-centric system prompts | Restricted (Google-defined APIs only; no custom schemas) | Best-in-class (shared OS daemon, zero app RAM overhead) |
| **LiteRT-LM / MediaPipe LLM Inference API** | Hexagon NPU (QNN delegate) + Adreno GPU | Gemma 2 (2B), Gemma 3 (1B/4B), Qwen 2.5 (1.5B/3B), Phi-3.5 | ~45–75 tok/s (NPU), ~30–45 tok/s (GPU) | Strong in Gemma 3 (4B) & Qwen 2.5 (3B) | Supported via prompt templates + constrained decoding (`@mediapipe/tasks-genai`) | Very good on NPU; moderate heat on sustained GPU prefill |
| **MLC LLM (TVM)** | Adreno 830 GPU (OpenCL) | Llama 3.2 (3B), Qwen 2.5 (3B/7B), Gemma 2/3 | ~40–65 tok/s | Strong in Qwen 2.5 & Gemma 3 | Native OpenAI-compatible function calling API | High GPU draw during long prefill; fast decode reduces total energy |
| **llama.cpp (Android NDK)** | CPU (ARMv9.2 SME2/i8mm) + Adreno OpenCL + Hexagon QNN | Any GGUF (Qwen 2.5/3, Gemma 3, Llama 3.2, DictaLM 2.0) | ~25–35 tok/s (CPU), ~45–65 tok/s (OpenCL/NPU) | Best (supports Hebrew-specialized models like DictaLM 2.0 7B/2B & Qwen) | Mature GBNF grammar-constrained JSON & native tool templates | Predictable; easy thread pinning & thermal throttling |

### Detailed Breakdown & Links

1. **Google AICore & Gemini Nano (ML Kit GenAI)**
   - **What it does:** OS-level system service managing Gemini Nano weights across apps via Android AICore (`com.google.ai.edge.aicore`).
   - **Links:** [Android AICore Overview](https://developer.android.com/ai/aicore) | [ML Kit GenAI APIs](https://developers.google.com/ml-kit/genai)
   - **Limitations:** Strictly gated to specific OEM devices (Pixel 8/9, Samsung S24/S25 series), lacks custom system-prompt freedom, does not support arbitrary user-defined tool/function schemas, and has weaker Hebrew generation compared to open multilingual weights.

2. **Google LiteRT-LM & MediaPipe LLM Inference API**
   - **What it does:** Google's successor to TFLite for generative AI (`LiteRT-LM`), offering pre-compiled `.task` / `.litertlm` bundles with direct Qualcomm QNN (Hexagon NPU) delegation.
   - **Links:** [MediaPipe LLM Inference Guide](https://ai.google.dev/edge/mediapipe/solutions/genai/llm_inference) | [LiteRT-LM GitHub](https://github.com/google-ai-edge/LiteRT-LM)
   - **Strengths:** Direct NPU execution on Snapdragon 8 Elite cuts power consumption dramatically compared to GPU/CPU; native support for Gemma 3 4B and Qwen 2.5 3B.

3. **MLC LLM (Machine Learning Compilation)**
   - **What it does:** Compiles model architectures into optimized OpenCL kernels targeting Qualcomm Adreno GPUs, exposing an OpenAI-compatible local REST/C++ interface.
   - **Links:** [MLC LLM Documentation](https://llm.mlc.ai/) | [MLC Android SDK](https://llm.mlc.ai/docs/deploy/android.html)
   - **Strengths:** High token generation speed on Adreno 830 and built-in JSON schema / function calling support. However, model packaging requires pre-compiling weights per model architecture.

4. **llama.cpp (with OpenCL & Qualcomm QNN backends)**
   - **What it does:** The de facto open-source C/C++ inference engine supporting GGUF quantized models, ARMv9.2 instructions (`i8mm`, `dotprod`), Adreno OpenCL, and experimental Hexagon QNN.
   - **Links:** [llama.cpp GitHub](https://github.com/ggml-org/llama.cpp) | [llama.cpp Android Build Guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/android.md)
   - **Strengths:** Unmatched model flexibility (can run multilingual Qwen 2.5/3, Gemma 3, or Hebrew-tuned models like DictaLM), GBNF grammar enforcement for guaranteed valid tool-call JSON, and zero-copy `mmap` loading.

---

## 2. What to Take and What to Leave

### What to Take
- **`llama.cpp` (via `llama.rn` or custom JNI + `llama-server` C++ core) as the primary fallback engine:** Gives KesherAI 100% open-source parity with its PC backend, GGUF ecosystem compatibility, and deterministic GBNF grammar-constrained tool calling.
- **LiteRT-LM / QNN NPU backend as an optional accelerator tier:** Use Qualcomm's QNN / LiteRT NPU execution path for long-running background tasks (e.g., summarizing notifications or offline voice notes) where battery efficiency matters most.
- **Qwen 2.5 (3B / 7B Q4_K_M) and Gemma 3 (4B Q4_K_M) as default mobile models:** Both fit comfortably inside 3–5 GB of a 16 GB phone's RAM, deliver strong Hebrew comprehension and generation, and support structured tool-calling chat templates.
- **OpenAI-compatible local transport abstraction:** Expose the on-device model behind the exact same TypeScript/Kotlin client interface (`POST /v1/chat/completions` or in-process JSI/JNI stream) that talks to the PC host.

### What to Leave
- **Google AICore / Gemini Nano as a primary dependency:** Too restrictive on device allowlists, custom system prompts, and arbitrary tool schemas; at most, treat it as a zero-download fallback for basic text summarization on supported Samsung/Pixel phones.
- **7B+ dense models running continuously on GPU:** Even with 16 GB RAM, sustained 7B–8B inference on mobile GPUs triggers thermal throttling within 3–4 minutes and drains battery rapidly. Cap default mobile models at 3B–4B parameters (or MoE models with ~1B–2B active parameters).
- **Cloud-dependent routing:** Never require a cloud relay to discover whether the PC is reachable; rely on local mDNS/Tailscale/WireGuard direct reachability checks.

---

## 3. How Apps Switch Between Phone and PC Models

Modern local-first apps (such as PocketPal AI, ChatterUI, Ollama clients, and MLC Chat) use a **tiered health-checked router** with explicit session state rules:

1. **Discovery & Fast Probe (Sub-300ms):**
   - Maintain a persistent WebSocket or HTTP/2 heartbeat to the PC host over LAN (mDNS `_kesherai._tcp`) or overlay VPN (Tailscale/WireGuard).
   - If a request arrives and the last heartbeat is older than 5 seconds, fire a `GET /health` probe with a strict **300ms timeout**.
2. **State-Aware Routing Modes:**
   - **Auto (Recommended Default):** Route to PC when `latency < 300ms` and PC battery/load is healthy; transparently fail over to the phone's local runtime when offline or timed out.
   - **PC-Only / Phone-Only Pinning:** Allow users to lock execution (e.g., pin Phone-Only on flights to avoid 300ms probe timeouts, or PC-Only when running heavy coding agents).
3. **Mid-Conversation Context Handoff:**
   - Store the canonical conversation transcript (user messages, assistant messages, and tool results—stripped of PC-only system prompt bloat) in a shared SQLite store on the phone.
   - When switching from PC (e.g., 32B model) to Phone (3B/4B model), trim context to the last **4,096 tokens**, swap in a compact mobile tool-calling system prompt, and re-prefill the KV cache locally.
   - Clearly badge each message in the UI with the runtime icon (`PC · Qwen-32B` vs. `Phone · Gemma-3-4B`) so the user understands capability shifts (e.g., local PC file/coding tools are paused while offline, while phone-local tools like calendar, contacts, notes, and built-in browser remain active).
4. **Memory & Battery Lifecycle Management:**
   - Lazy-load the GGUF model via `mmap` only when the PC goes offline and a user opens the chat or triggers a prompt.
   - Unload weights after **3 minutes of inactivity** or immediately upon receiving `ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW`.
   - Monitor `PowerManager.getCurrentThermalStatus()`; if status reaches `THERMAL_STATUS_MODERATE` or higher, reduce `n_threads` and cap generation `max_tokens`.

---

## 4. Concrete Plan for KesherAI (Numbered Steps)

1. **Define Unified Provider Interface (`ModelRouter`):** Create a single streaming completion interface supporting `pc-remote` and `android-local` backends with identical SSE/async-iterator chunk events and OpenAI-format `tool_calls`.
2. **Bundle `llama.cpp` Android Native Library:** Compile `llama.cpp` via Android NDK (`arm64-v8a`) with ARMv9.2 `dotprod`/`i8mm` and Adreno OpenCL enabled, packaged as an on-demand Android Dynamic Feature Module (`play:feature-delivery` / sideload APK split) to keep base APK size small.
3. **Implement Model Manager & Downloader:** Build a resumable background downloader (`WorkManager`) that fetches verified GGUF weights (default: `Gemma-3-4B-it-Q4_K_M.gguf` ~2.5 GB and `Qwen2.5-3B-Instruct-Q4_K_M.gguf` ~2.0 GB) with SHA-256 verification and storage space checks.
4. **Build Constrained Tool-Calling Adapter:** Port KesherAI's mobile-capable tool definitions (web search/browser, local notes, reminders, clipboard) into compact JSON schemas enforced via `llama.cpp` GBNF grammars so 3B–4B models never emit malformed JSON.
5. **Optimize Hebrew System Prompts & Tokenization:** Test Hebrew + English mixed prompts (RTL formatting, tool argument extraction in Hebrew) across Gemma 3 4B and Qwen 2.5 3B, using concise English system instructions with explicit Hebrew response rules to save ~30% context tokens.
6. **Implement Fast PC-to-Phone Failover & Context Compaction:** Wire the 300ms PC health check into `ModelRouter`. On failover, automatically compact conversation history to fit a 4K mobile context window and filter out PC-only tools (like desktop shell/filesystem agents).
7. **Add Thermal, Battery & RAM Safeguards:** Hook into Android `PowerManager` thermal callbacks and `ActivityManager` memory signals to throttle threads under heat and auto-unload the model after 3 minutes idle or when the PC comes back online.
8. **Ship UI Status Indicator & Offline Mode Toggle:** Add a compact header pill showing active runtime (`PC Connected` / `On-Device Offline`), current model name, and manual override (`Auto` / `Phone` / `PC`).

---

## 5. Recommended Language & Runtime per Component

- **C++20 / Android NDK (`llama.cpp` + JNI bridge):** Core tensor inference, `mmap` weight loading, OpenCL/CPU kernel execution, and GBNF grammar sampling.
- **Kotlin (Coroutines + `WorkManager` + `PowerManager`):** Android foreground service, resumable GGUF model downloads, thermal/memory lifecycle listeners, and native Android tool execution (intents, calendar, notifications).
- **TypeScript (Shared KesherAI Core / React Native or WebView bridge):** `ModelRouter` failover state machine, conversation context compaction, OpenAI-compatible tool schema normalization, and UI state indicators.

---

Tasks:
- [S] Benchmark `Gemma-3-4B-it-Q4_K_M` and `Qwen2.5-3B-Instruct-Q4_K_M` on Snapdragon 8 Elite using `llama.cpp` Android CLI for Hebrew prompt accuracy, tool-calling JSON validity, tok/s, and peak RAM.
- [M] Build the C++20 JNI bridge and Kotlin lifecycle wrapper (`mmap` load/unload, 3-minute idle timer, `PowerManager` thermal status throttling).
- [M] Implement `ModelRouter` in TypeScript with 300ms PC health probe, automatic failover to on-device runtime, and 4K context window compaction.
- [M] Implement GBNF grammar-constrained tool calling for mobile-safe tools (built-in browser, local notes, device actions) and disable PC-only tools when offline.
- [L] Build the Android Dynamic Feature Module packaging (`llama.cpp` OpenCL + CPU binaries) and `WorkManager` GGUF model download manager with SHA-256 verification and UI status pill.

## Sources

- [Android AICore Overview - Android Developers](https://developer.android.com/ai/aicore)
- [ML Kit GenAI APIs - Google Developers](https://developers.google.com/ml-kit/genai)
- [MediaPipe LLM Inference Guide for Android - Google AI Edge](https://ai.google.dev/edge/mediapipe/solutions/genai/llm_inference)
- [LiteRT-LM GitHub Repository - Google AI Edge](https://github.com/google-ai-edge/LiteRT-LM)
- [MLC LLM Android Deployment Documentation](https://llm.mlc.ai/docs/deploy/android.html)
- [llama.cpp GitHub Repository - ggml-org](https://github.com/ggml-org/llama.cpp)
- [llama.cpp Android Build Documentation](https://github.com/ggml-org/llama.cpp/blob/master/docs/android.md)

## Tasks

- S: Benchmark Gemma-3-4B-it-Q4_K_M and Qwen2.5-3B-Instruct-Q4_K_M on Snapdragon 8 Elite using llama.cpp Android CLI for Hebrew accuracy, tool-calling JSON validity, speed, and peak RAM. (done when: Markdown table of TTFT, decode tok/s, peak RSS RAM, thermal delta, and Hebrew tool-call pass rate across 20 test prompts recorded on Snapdragon 8 Elite.)
- M: Build the C++20 JNI bridge and Kotlin lifecycle wrapper with mmap load/unload, 3-minute idle timer, and PowerManager thermal status throttling. (done when: JNI wrapper loads a GGUF model via mmap, streams tokens to Kotlin Flow, throttles threads at THERMAL_STATUS_MODERATE, and frees RSS memory within 3 minutes of inactivity.)
- M: Implement ModelRouter in TypeScript with a 300ms PC health probe, automatic failover to the on-device runtime, and 4K context window compaction. (done when: Toggling Wi-Fi/Airplane Mode switches inference from PC to Android in under 400ms with compacted 4K context and accurate UI badge updates.)
- M: Implement GBNF grammar-constrained tool calling for mobile-safe tools and disable PC-only tools when the PC host is offline. (done when: 100% of mobile tool invocations emit schema-valid JSON in Hebrew and English queries while desktop-only tools are filtered out offline.)
- L: Build the Android Dynamic Feature Module for llama.cpp binaries and the WorkManager GGUF model download manager with SHA-256 verification and runtime status UI. (done when: App installs without bundled weights, downloads verified GGUF weights via WorkManager with pause/resume, and displays active PC/Phone runtime status in the chat header.)

## Language and weight

- **Inference Runtime (C++20 / OpenCL / Hexagon NPU SDK):** `llama.cpp` compiled with Android NDK (`-DGGML_OPENCL=ON`) or LiteRT-LM C++ NPU delegate. Native C++ eliminates JVM garbage collection stalls and achieves 35–65 tok/s on Snapdragon 8 Elite Adreno 830 GPU / Hexagon NPU. **Gain:** 3x–5x faster prefill and 40% lower power draw vs CPU-only execution. **Cost:** ~15–25 MB APK binary overhead (or dynamic feature download). **Measure first:** Time-to-first-token (TTFT) and mW/token on a 4-bit quantized 3B–4B model over a 500-token context.
- **Native JNI Bridge & Background Service (Kotlin + Android WorkManager / Foreground Service):** Thin JNI wrapper managing model lifecycle (`mmap` loading/unloading) and thermal throttling listeners (`PowerManager.OnThermalStatusChangedListener`). **Gain:** Zero-copy weight mapping (`mmap`) keeps RSS memory clean and lets Android reclaim pages under pressure. **Cost:** ~1,500 lines of Kotlin/JNI glue. **Measure first:** Peak RSS memory footprint alongside the main UI process (target < 3.2 GB total on 16 GB RAM).
- **Routing & Tool-Calling Orchestrator (TypeScript / Kotlin shared state machine):** Lightweight local HTTP/IPC router that probes the PC endpoint (with a 300ms timeout) and seamlessly falls back to the local JNI engine, normalizing OpenAI-compatible JSON tool schemas. **Gain:** Sub-second failover with identical UI/tool behavior offline and online. **Cost:** ~500 lines of state-machine logic. **Measure first:** Failover latency when toggling Airplane Mode / Wi-Fi mid-session.
