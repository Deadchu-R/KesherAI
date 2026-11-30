# What to research next — pick the next…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# What to Research Next for KesherAI: Competitor Roadmap Analysis, Architectural Gaps, and High-Leverage Research Queue

## Executive Summary

KesherAI is an **open-source, local-first AI application** spanning desktop and mobile devices with integrated chat, image/video/audio generation, autonomous coding agents, and a built-in browser. Reviewing KesherAI's recent research trajectory—covering safe auto-merge for agent PRs (#4), multi-monitor remote control from a phone (#6), and Wear OS watch approvals (#7)—shows strong progress on **remote supervision and agent execution safety**.

To turn KesherAI into a cohesive, daily-driver local-first AI workstation across PC, phone, and watch, the next wave of research should target the **five highest-leverage architectural gaps** visible across leading open-source and commercial competitors (**Open WebUI**, **AnythingLLM**, **Jan**, **LM Studio**, **LibreChat**, **Continue / Cline**, and **Browser Use**):
1. **Local-First Encrypted Cross-Device Sync (PC <-> Phone <-> Watch without a cloud database)**
2. **Low-Token Built-In Browser Agent Grounding (Accessibility Tree + DOM pruning vs. vision-only)**
3. **Hybrid Local Memory & Cross-Modal RAG (SQLite FTS5 + `sqlite-vec` across chats, code, audio transcripts, and browser history)**
4. **Local-First Model Routing, Speculative Decoding, and VRAM/RAM Budget Scheduling (juggling LLM + Image + Audio models on consumer hardware)**
5. **Prompt-Injection Defense for Local Agents with Browser + Shell + MCP Access**

---

## 1. What Leading Competitors Do (and Where Their Public Roadmaps Focus)

### 1.1 Open WebUI (`open-webui/open-webui`)
- **Capabilities & Architecture:** Self-hosted, extensible AI interface supporting Ollama and OpenAI-compatible backends, built-in RAG document/web ingestion, web search, Python/Pyodide code execution, voice/video calls, and RBAC (Open WebUI GitHub Repository, https://github.com/open-webui/open-webui; Open WebUI Documentation, https://docs.openwebui.com/).
- **What Stands Out:** Rich plugin/tool ecosystem (Pipelines, Functions, MCP support) and seamless voice-call mode with STT/TTS.
- **Gap for KesherAI:** Open WebUI is server-centric (Python + Docker + PostgreSQL/SQLite on a single host) rather than a true **peer-to-peer local-first desktop + mobile app** with offline sync, native OS control, and embedded browser automation.

### 1.2 Jan (`menloresearch/jan` — formerly `janhq/jan`)
- **Capabilities & Architecture:** Open-source, offline-first desktop AI application (Electron/Tauri + `llama.cpp` / Cortex engine) offering local model management, OpenAI-compatible local API server, assistants, and MCP tool integration (Jan GitHub Repository, https://github.com/menloresearch/jan; Jan Official Website, https://jan.ai/).
- **What Stands Out:** Clean hardware-aware model runner (automatic GPU VRAM detection, GGUF quantization recommendations) and strict local-first privacy defaults.
- **Gap for KesherAI:** Jan focuses primarily on desktop chat and local inference runtime; it lacks a built-in agentic browser, multi-device phone/watch remote control, and unified image/video/audio creation workflows.

### 1.3 AnythingLLM (`Mintplex-Labs/anything-llm`)
- **Capabilities & Architecture:** All-in-one desktop and Docker AI app combining multi-provider LLMs, embedded vector database (LanceDB), no-code agent builder, web scraper, and MCP compatibility (AnythingLLM GitHub Repository, https://github.com/Mintplex-Labs/anything-llm; AnythingLLM Docs, https://docs.anythingllm.com/).
- **What Stands Out:** Zero-setup local RAG workspaces (LanceDB + local embedders) and simple visual agent flows that non-technical users can run locally.
- **Gap for KesherAI:** Single-device desktop state without CRDT/P2P sync to a mobile companion, and limited autonomous multi-file coding/PR workflows.

### 1.4 LM Studio (`lmstudio-ai`)
- **Capabilities & Architecture:** Cross-platform desktop local LLM workstation built on `llama.cpp` and Apple `MLX`, featuring speculative decoding, structured JSON output enforcement, headless CLI (`lms`), and local model server (LM Studio Official Website, https://lmstudio.ai/; LM Studio Docs, https://lmstudio.ai/docs).
- **What Stands Out:** Industry-leading inference optimization on consumer hardware (speculative decoding with draft models, flash attention, KV-cache quantization, and Apple Silicon MLX acceleration).
- **Gap for KesherAI:** Closed-source proprietary binary focused solely on text/vision LLM inference rather than an open-source multi-modal agent platform.

### 1.5 Cline (`cline/cline`) & Continue (`continuedev/continue`)
- **Capabilities & Architecture:** Open-source autonomous coding agents (VS Code / JetBrains / CLI) with MCP tool execution, terminal command approval, browser testing via Puppeteer/CDP, and checkpoint/diff rollback (Cline GitHub Repository, https://github.com/cline/cline; Continue GitHub Repository, https://github.com/continuedev/continue).
- **What Stands Out:** Granular checkpoint snapshots (shadow Git commits before every agent step so users can restore workspace state in one click) and MCP marketplace discovery.
- **Gap for KesherAI:** Tied to IDE extensions rather than a standalone desktop + phone + watch AI OS with built-in browser and media generation.

### 1.6 Browser Use (`browser-use/browser-use`)
- **Capabilities & Architecture:** Open-source browser automation framework that extracts simplified DOM/accessibility representations plus optional screenshots so LLM agents can click, type, extract data, and navigate multi-step web workflows reliably (Browser Use GitHub Repository, https://github.com/browser-use/browser-use).
- **What Stands Out:** Dramatically higher task completion and lower token burn than naive screenshot-only computer use.
- **Gap for KesherAI:** Runs as a standalone Python library rather than an integrated, user-visible built-in browser tab inside a local-first desktop/mobile app.

---

## 2. Comparative Summary Matrix

| Competitor | Open Source? | Local-First Desktop + Mobile Sync? | Built-In Agent Browser? | Unified Media (Img/Vid/Audio)? | Key Strength to Study |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Open WebUI** | Yes (BSD-3) | Web/PWA to single server | Web search/scrape only | Voice/TTS + Image API | Extensible tool/MCP pipelines & real-time voice mode |
| **Jan** | Yes (AGPL-3) | Desktop-only (mobile planned) | No | No | Hardware VRAM detection & local `llama.cpp` lifecycle |
| **AnythingLLM** | Yes (MIT) | Desktop or Docker server | Basic web scraper | TTS/STT + basic image | Zero-config embedded LanceDB RAG workspaces |
| **LM Studio** | No | Desktop-only | No | No | Speculative decoding, KV-cache quantization & MLX speed |
| **Cline** | Yes (Apache-2) | IDE-only | Headless Puppeteer | No | Shadow-Git workspace checkpoints & MCP execution |
| **Browser Use** | Yes (MIT) | Python library | Yes (DOM + Vision) | No | Compact Accessibility/DOM element indexing for agents |

---

## 3. What to Take and What to Leave for Selecting Research Topics

### What to Take
1. **Pick Concrete, Decision-Ready Engineering Questions:** Each research item should compare 4–6 concrete implementations/libraries, quantify memory/latency/token trade-offs, and produce a numbered build plan with S/M/L tasks (matching KesherAI's research format).
2. **Focus on Cross-Feature Synergies Unique to KesherAI:** KesherAI already combines **chat + media + coding agents + built-in browser + PC/phone/watch**. The highest-value research topics sit at the *intersections* (e.g., how the built-in browser feeds context to coding agents safely; how PC and phone sync SQLite/CRDT state P2P; how desktop GPUs swap LLM, diffusion, and TTS models without OOM crashes).
3. **Prioritize Local-First & Low-Resource Constraints:** Every chosen topic must solve how to run fast and light on a user's own PC and phone without mandatory cloud servers.

### What to Leave
1. **Broad Survey Topics ("State of AI in 2026"):** Too vague to yield actionable code tasks; keep every topic tightly scoped to a specific subsystem of KesherAI.
2. **Cloud-SaaS-Only Architectures:** Skip topics assuming multi-tenant Kubernetes clusters, hosted Pinecone/Weaviate, or cloud-only auth.
3. **Redundant Topics Already Covered:** Avoid re-researching PR auto-merge (#4), multi-monitor phone remote control (#6), or Wear OS approvals (#7); build directly on top of them.

---

## 4. Concrete Plan for KesherAI's Next Research Cycle

1. **Step 1: Prioritize Local-First State & Device Sync (Topic 1)**
   - Before adding more features across PC, phone, and watch, establish how chats, agent checkpoints, memories, and media metadata sync peer-to-peer with end-to-end encryption (`iroh`, `automerge`, `yjs`, `ElectricSQL`, `PowerSync`, `Syncthing` patterns).
2. **Step 2: Harden Built-In Browser Agent Grounding & Prompt-Injection Defense (Topics 2 & 3)**
   - Because KesherAI pairs a **built-in browser** with **coding/shell agents**, an untrusted webpage containing hidden prompt injections could try to hijack the coding agent. Research (a) fast low-token DOM/Accessibility Tree extraction vs. vision grounding, and (b) taint-tracking / capability-sandbox defenses separating untrusted web content from privileged shell/MCP tools.
3. **Step 3: Optimize Local Multi-Modal Resource Scheduling & Hybrid Memory (Topics 4 & 5)**
   - Users running chat LLMs + image/video generators + Whisper/TTS simultaneously on an 8–16 GB VRAM GPU or mobile phone hit OOMs and slow swaps. Research VRAM/RAM model eviction schedulers (`llama.cpp`, `ComfyUI`, `Ollama`, `MLX`) and unified local hybrid search (`SQLite FTS5` + `sqlite-vec` / `LanceDB`) across chats, code, browser pages, and audio transcripts.
4. **Step 4: Enable Shadow-Git Checkpoints & Full-Duplex Voice Interrupts (Topic 6)**
   - Research instant workspace rollback (Cline-style shadow Git repositories + SQLite state snapshots) and sub-300 ms full-duplex voice barge-in (`Silero VAD` + streaming STT/TTS) for hands-free desktop/mobile interaction.

---

## 5. Recommended Languages & Runtimes by Research Area

- **P2P Encrypted Sync & Local Hybrid Search (`SQLite` + `iroh` / `sqlite-vec`):** **Rust** (exposed via `napi-rs` to Electron and UniFFI to iOS/Android) or **SQLite C extensions + TypeScript**, keeping memory under 30 MB and sharing one sync/storage core across desktop and mobile.
- **Built-In Browser Agent Grounding & Taint Isolation:** **TypeScript** inside Electron's `WebContents` / Chrome DevTools Protocol (`Accessibility.getFullAXTree` + isolated preload scripts), avoiding external Python/Playwright subprocess overhead.
- **Local Multi-Modal VRAM/RAM Scheduler & Voice Pipeline:** **C++ / Rust** bindings around `llama.cpp`, `whisper.cpp`, and `ONNX Runtime` (`Silero VAD`), orchestrated by a lightweight **TypeScript or Rust** supervisor daemon that tracks live GPU/unified memory pressure.

---

## 6. Sources

1. **Open WebUI GitHub Repository (`open-webui/open-webui`):** https://github.com/open-webui/open-webui
2. **Open WebUI Official Documentation:** https://docs.openwebui.com/
3. **Jan Open-Source Local AI GitHub Repository (`menloresearch/jan`):** https://github.com/menloresearch/jan
4. **Jan Official Website:** https://jan.ai/
5. **AnythingLLM GitHub Repository (`Mintplex-Labs/anything-llm`):** https://github.com/Mintplex-Labs/anything-llm
6. **AnythingLLM Official Documentation:** https://docs.anythingllm.com/
7. **LM Studio Official Website & Documentation:** https://lmstudio.ai/
8. **Cline Autonomous Coding Agent GitHub Repository (`cline/cline`):** https://github.com/cline/cline
9. **Continue Open-Source Coding Agent GitHub Repository (`continuedev/continue`):** https://github.com/continuedev/continue
10. **Browser Use GitHub Repository (`browser-use/browser-use`):** https://github.com/browser-use/browser-use
11. **`sqlite-vec` Vector Search SQLite Extension (`asg017/sqlite-vec`):** https://github.com/asg017/sqlite-vec
12. **Automerge CRDT Library Documentation & GitHub (`automerge/automerge`):** https://automerge.org/
13. **iroh Peer-to-Peer QUIC Networking (`n0-computer/iroh`):** https://github.com/n0-computer/iroh
14. **`llama.cpp` Inference Engine (`ggml-org/llama.cpp`):** https://github.com/ggml-org/llama.cpp
15. **Silero VAD Voice Activity Detection (`snakers4/silero-vad`):** https://github.com/snakers4/silero-vad
16. **Simon Willison — Prompt Injection & Dual-LLM Privilege Separation Patterns:** https://simonwillison.net/series/prompt-injection/

Tasks:
- [S] Research topic 1: Encrypted local-first P2P sync between PC, phone, and watch without a cloud server — comparing Automerge/Yjs CRDTs, SQLite replication (PowerSync/ElectricSQL/cr-sqlite), and iroh/WebRTC QUIC transport for chats, settings, and agent state.
- [M] Research topic 2: Built-in browser agent grounding for Electron/mobile — comparing Chromium Accessibility Tree (`getFullAXTree`), DOM pruning (Browser Use / Skyvern), and Set-of-Mark screenshot overlays for token cost, speed, and click accuracy.
- [M] Research topic 3: Prompt-injection and privilege-separation defenses when an autonomous coding agent shares context with a built-in web browser and MCP tools — comparing Dual-LLM quarantine, taint-tagged context windows, and capability-based tool gating.
- [M] Research topic 4: Local GPU VRAM and unified-memory scheduling when running LLMs, image/video generators, and STT/TTS models together — how Ollama, LM Studio, ComfyUI, and llama.cpp load, quantize, share, and evict models without OOM crashes.
- [S] Research topic 5: Unified local-first hybrid memory and cross-modal RAG (chats, codebases, visited browser pages, and audio transcripts) using SQLite FTS5 + `sqlite-vec` vs. LanceDB on desktop and phone.
- [S] Research topic 6: Sub-300 ms full-duplex voice conversation with barge-in on desktop and phone — comparing Silero VAD, WebRTC AEC echo cancellation, streaming Whisper/Moonshine STT, and Kokoro/Piper local TTS.

## Sources

- [Open WebUI GitHub Repository](https://github.com/open-webui/open-webui)
- [Open WebUI Official Documentation](https://docs.openwebui.com/)
- [Jan Open-Source Local AI GitHub Repository](https://github.com/menloresearch/jan)
- [Jan Official Website](https://jan.ai/)
- [AnythingLLM GitHub Repository](https://github.com/Mintplex-Labs/anything-llm)
- [AnythingLLM Official Documentation](https://docs.anythingllm.com/)
- [LM Studio Official Website](https://lmstudio.ai/)
- [Cline Autonomous Coding Agent GitHub Repository](https://github.com/cline/cline)
- [Continue Open-Source Coding Agent GitHub Repository](https://github.com/continuedev/continue)
- [Browser Use GitHub Repository](https://github.com/browser-use/browser-use)
- [sqlite-vec GitHub Repository](https://github.com/asg017/sqlite-vec)
- [Automerge CRDT Official Website](https://automerge.org/)
- [iroh Peer-to-Peer Networking GitHub Repository](https://github.com/n0-computer/iroh)
- [llama.cpp GitHub Repository](https://github.com/ggml-org/llama.cpp)
- [Silero VAD GitHub Repository](https://github.com/snakers4/silero-vad)
- [Simon Willison — Prompt Injection Series](https://simonwillison.net/series/prompt-injection/)

## Tasks

- S: Research topic 1: Encrypted local-first P2P sync between PC, phone, and watch without a cloud server — comparing Automerge/Yjs CRDTs, SQLite replication (PowerSync/ElectricSQL/cr-sqlite), and iroh/WebRTC QUIC transport for chats, settings, and agent state. (done when: Research report delivered covering CRDTs (Automerge/Yjs), SQLite sync (cr-sqlite/PowerSync), and P2P QUIC/WebRTC transport with concrete recommendation for KesherAI.)
- M: Research topic 2: Built-in browser agent grounding for Electron/mobile — comparing Chromium Accessibility Tree (`getFullAXTree`), DOM pruning (Browser Use / Skyvern), and Set-of-Mark screenshot overlays for token cost, speed, and click accuracy. (done when: Research report delivered comparing Chromium Accessibility Tree, DOM pruning, and Set-of-Mark screenshot grounding with token/latency benchmarks and an Electron implementation plan.)
- M: Research topic 3: Prompt-injection and privilege-separation defenses when an autonomous coding agent shares context with a built-in web browser and MCP tools — comparing Dual-LLM quarantine, taint-tagged context windows, and capability-based tool gating. (done when: Research report delivered detailing Dual-LLM quarantine, taint-tagged context windows, and capability gating to prevent browser prompt injections from triggering shell/MCP actions.)
- M: Research topic 4: Local GPU VRAM and unified-memory scheduling when running LLMs, image/video generators, and STT/TTS models together — how Ollama, LM Studio, ComfyUI, and llama.cpp load, quantize, share, and evict models without OOM crashes. (done when: Research report delivered analyzing VRAM/RAM budgeting, model eviction policies, and speculative decoding across Ollama, LM Studio, ComfyUI, and llama.cpp for multi-modal local workloads.)
- S: Research topic 5: Unified local-first hybrid memory and cross-modal RAG (chats, codebases, visited browser pages, and audio transcripts) using SQLite FTS5 + `sqlite-vec` vs. LanceDB on desktop and phone. (done when: Research report delivered benchmarking SQLite FTS5 + `sqlite-vec` vs. LanceDB for unified cross-modal search across chats, code, browser history, and transcripts on desktop and mobile.)
- S: Research topic 6: Sub-300 ms full-duplex voice conversation with barge-in on desktop and phone — comparing Silero VAD, WebRTC AEC echo cancellation, streaming Whisper/Moonshine STT, and Kokoro/Piper local TTS. (done when: Research report delivered comparing Silero VAD, WebRTC AEC, streaming Whisper/Moonshine STT, and Kokoro/Piper local TTS with an architecture for sub-300 ms barge-in voice chat.)

## Language and weight

- **Local-First Memory & Knowledge Graph Indexing (Rust or SQLite + `sqlite-vec` / `usearch`):** Native Rust or SQLite C-extension (`sqlite-vec` + FTS5 BM25 hybrid search) runs inside the existing desktop/mobile host process with ~15–30 MB RSS and sub-10 ms hybrid retrieval over 100k local chunks, avoiding heavy external Python/Docker vector databases. Measure index build throughput and p95 query latency first.
- **Cross-Device Sync & Encrypted P2P Mesh (Rust `iroh` / `automerge` or TypeScript `yjs` + WebRTC):** Rust `iroh` (QUIC hole-punching + BLAKE3 verified streaming) or `automerge` CRDTs keep desktop, phone, and watch state synchronized offline-first with ~10–20 MB RSS and zero mandatory cloud relay. Measure cold NAT traversal success rate and sync convergence time first.
- **Browser Automation & Accessibility Tree Extraction (TypeScript Playwright/CDP + Accessibility Snapshotter):** Using Chromium's native Accessibility Tree (`Accessibility.getFullAXTree`) instead of raw 1080p screenshots cuts multimodal token usage by 80–90% and reduces agent action latency from ~2.5 s to <300 ms per step. Measure element grounding accuracy and token cost per task first.
- **On-Device Voice Activity Detection & Streaming STT/TTS (C++ `whisper.cpp` / `sherpa-onnx` + Silero VAD):** Native C++/ONNX runtimes run Silero VAD (<2 MB RSS, <1 ms/frame) and quantized Whisper/Kokoro models on desktop GPU/NPU and mobile Neural Engine/NNAPI with <250 ms first-audio latency. Measure thermal throttling and battery drain on phone first.
