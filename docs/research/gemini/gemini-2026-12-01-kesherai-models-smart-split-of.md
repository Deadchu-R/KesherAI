# KesherAI models: smart split of one AI…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#20 — Smart Split of One AI Job Across Several Home PCs (Local Network)

## 1. Executive Summary
Splitting **one AI inference job across several home PCs on a local network** is fundamentally **bandwidth- and latency-bound, not compute-bound**. In autoregressive LLM decoding, every generated token requires synchronizing activations across every split boundary in sequence (`layer_1..N` on PC A → network hop → `layer_N+1..M` on PC B):
* **Wi-Fi (50–400 Mbps, 5–25 ms jitter)** slows decode by **3×–10×** (often <1–3 tok/s) because sequential network round-trips happen on every single token.
* **1 GbE Ethernet (~940 Mbps / ~125 MB/s, <0.8 ms RTT)** is viable **only** for **pipeline layer-splitting** of models too large for one PC's memory (1 hop per token), whereas **10 GbE (1.25 GB/s, ~0.17–0.5 ms RTT) or Thunderbolt RDMA** is required for low-latency tensor parallelism (`AllReduce` inside transformer layers).
* **The Critical 2-PC Home Insight:** If a model already fits inside PC #1's VRAM (e.g., `Qwen 3.6-27B` on an RTX 3090 24 GB), splitting it across two home PCs makes it **slower**, not faster. A 2-PC home setup gets dramatically higher real-world throughput by **routing whole tasks/sub-agents to separate PCs in parallel** (e.g., PC #1 runs the main coding/chat model while PC #2 runs background sub-agents, vision, Whisper/TTS audio, or embeddings) and reserving **layer-split distributed inference (`llama.cpp` RPC)** strictly for **oversized models** that exceed PC #1's memory.

---

## 2. Competitor & Ecosystem Analysis

### A. Exo (`exo-explore/exo`)
* **Links:** [github.com/exo-explore/exo](https://github.com/exo-explore/exo) | [arxiv.org/html/2604.21072v2](https://arxiv.org/html/2604.21072v2)
* **What it does:** Connects multiple devices on a LAN or Thunderbolt cable into a cluster with automatic discovery and memory-aware model partitioning. Excels on **Apple Silicon (`MLX` + RDMA over Thunderbolt 5)** supporting both pipeline and tensor parallelism, and requires matching Exo versions across cluster nodes.

### B. `llama.cpp` RPC Backend (`rpc-server` + `llama-server`)
* **Link:** [fungies.io/multi-node-local-llm-inference-guide-2026/](https://fungies.io/multi-node-local-llm-inference-guide-2026/)
* **What it does:** Built directly into `llama.cpp` (`-DGGML_RPC=ON`). Remote nodes run `rpc-server -H 0.0.0.0 -p 50052` exposing GPU/RAM memory without needing a local copy of the GGUF file; the master node runs `llama-server --rpc host1:50052,... --tensor-split ...` and passes activations across contiguous layer groups over TCP. Requires **exact `llama.cpp` commit/version parity** across nodes and has **no built-in authentication** (must sit on a trusted LAN or encrypted tunnel).

### C. `distributed-llama` (`b4rtaz/distributed-llama`)
* **Link:** [github.com/b4rtaz/distributed-llama](https://github.com/b4rtaz/distributed-llama)
* **What it does:** C++ distributed inference engine (`dllama` root + `dllama worker`) using **tensor parallelism** across Ethernet (optimized for x86_64 AVX2, ARM, and experimental Vulkan). Enforces a **$2^n$ node count (`1, 2, 4, 8...`)**, supports specific quantizations (`Q40` weights with `Q80` sync buffers), and requires low-latency wired Ethernet because tensor slices synchronize inside each transformer layer.

### D. Petals
* **Link:** [explainx.ai/blog/petals-distributed-llm-inference-revisited-july-2026](https://explainx.ai/blog/petals-distributed-llm-inference-revisited-july-2026)
* **What it does:** Petals splits transformer blocks across peer nodes via `hivemind` DHT (~2–6 tok/s for 70B on Llama 2 era), suffering from inter-node network bottlenecks; modern LAN-focused inference architectures prefer **single-node execution whenever the model fits** and fall back to layer splits only for oversized models.

---

## 3. Latency, Bandwidth Limits & What Fits a 2-PC Home

| Interconnect | Real Bandwidth / RTT | Pipeline Split (`llama.cpp` RPC) | Tensor Split (`distributed-llama` / Exo) | Verdict for 2-PC Home |
| :--- | :--- | :--- | :--- | :--- |
| **Wi-Fi 6 / 6E** | ~100–400 Mbps, 5–25 ms | **1–3 tok/s** (jitter-bound) | **<1 tok/s** (impractical) | **Do not split a single model over Wi-Fi**; use whole-job routing only. |
| **1 GbE Wired Ethernet** | ~940 Mbps (~125 MB/s), <0.8 ms | **6–14 tok/s** on 70B–120B (1 hop/token) | **2–4 tok/s** (intra-layer syncs) | **Viable 2-PC split mode** via `llama.cpp` RPC when pooling memory for large models. |
| **10 GbE / Direct DAC / Thunderbolt** | 9.4–40+ Gbps, ~0.17–0.5 ms | **12–25+ tok/s** | **15–35+ tok/s** | Handles both pipeline and tensor parallelism with low overhead. |

* **Best 2-PC Home Split Strategy:**
  1. **Parallel Whole-Job Routing (Default):** PC #1 runs primary chat/coding (`Qwen 3.6-27B`) at full local speed; PC #2 runs sub-agents, Whisper/TTS audio, image generation, or embeddings concurrently.
  2. **`llama.cpp` RPC Layer Split (Overflow Only):** When a selected model exceeds PC #1's memory and PC #1 + PC #2 are linked by wired Ethernet (`>=1 Gbps`), launch `rpc-server` on PC #2 and split layers proportionally via `--rpc` and `--tensor-split`.

---

## 4. What to Take and What to Leave for KesherAI
* **Take:**
  * **`llama.cpp` RPC Backend (`rpc-server` + `--rpc`)** reusing KesherAI's existing GGUF runtime across Windows/macOS/Linux.
  * **LAN Discovery + Link Speed/RTT Probe** before enabling layer-split inference.
  * **Dual-Mode Scheduler (`Whole-Task Pool` first, `Layer-Split` only when model exceeds single-PC capacity).**
* **Leave:**
  * **Leave out Petals / public P2P internet swarms** (high latency, privacy exposure, outdated stack).
  * **Leave out unauthenticated `0.0.0.0:50052` RPC exposure** (`rpc-server` has no auth; bind to loopback/LAN allowlist or encrypted tunnel).
  * **Leave out `distributed-llama` as default** ($2^n$ node restriction and limited `Q40` quant support are too restrictive for heterogeneous home PCs).

---

## 5. Concrete Plan for KesherAI
1. **Implement LAN Peer Discovery & 2-Second Link Probe (`LanClusterManager.ts`):** Discover KesherAI nodes on the local network, exchange GPU/VRAM/RAM specs and `llama.cpp` build hashes, and measure RTT and throughput.
2. **Enforce Version Parity & Authenticated Transport for `rpc-server`:** Match `llama.cpp` build commits across nodes and restrict `rpc-server` access to verified peer IPs / encrypted tunnel rather than exposing an open unauthenticated port.
3. **Build `ClusterPlacementPlanner.ts`:** Route whole sub-tasks to PC #2 when the primary model fits on PC #1; launch `rpc-server --tensor-split` only when `model_memory > PC1_capacity` and the link is wired (`>=1 Gbps`, low RTT), warning and falling back to single-PC execution over Wi-Fi.
4. **Surface Cluster & Link Telemetry in KesherAI Settings:** Display connected PCs, pooled VRAM/RAM, link type (`Wired` vs. `Wi-Fi`), and per-node throughput.

---

## 6. Language and weight
* **C++ / CUDA / Metal / Vulkan (`llama.cpp` `rpc-server` & `llama-server`):** Native `ggml` RPC layer-splitting across heterogeneous Windows/macOS/Linux PCs with zero Python dependencies, supporting every GGUF model and `--tensor-split` ratios.
* **TypeScript (KesherAI LAN Discovery, Link Probe & Placement Planner):** Handles mDNS peer discovery, 2-second bandwidth/RTT testing, binary hash verification, and task vs. layer-split routing.
* **What to measure first:** Inter-PC TCP RTT and throughput (1 GbE vs. Wi-Fi) and `llama-server --rpc` decode `tok/s` vs. single-PC CPU offload on a 70B GGUF model to verify the exact break-even threshold.

### Public Sources Named
* GitHub `exo-explore/exo` — Run frontier AI locally ([github.com/exo-explore/exo](https://github.com/exo-explore/exo))
* Fungies — How to Set Up Multi-Node Local LLM Inference: The Complete 2026 Guide ([fungies.io/multi-node-local-llm-inference-guide-2026/](https://fungies.io/multi-node-local-llm-inference-guide-2026/))
* GitHub `b4rtaz/distributed-llama` — Distributed LLM Inference ([github.com/b4rtaz/distributed-llama](https://github.com/b4rtaz/distributed-llama))
* ExplainX — Petals Distributed LLM Inference: Why It Struggles (July 2026) ([explainx.ai/blog/petals-distributed-llm-inference-revisited-july-2026](https://explainx.ai/blog/petals-distributed-llm-inference-revisited-july-2026))
* Distributed Generative Inference of LLM at Internet Scales ([arxiv.org/html/2604.21072v2](https://arxiv.org/html/2604.21072v2))

Tasks:
M — Implement LAN peer discovery and a 2-second TCP bandwidth/RTT probe between home PCs — How to check it is done: Two KesherAI desktop instances on the same LAN automatically discover each other, exchange free VRAM/RAM specs, and classify the link as Wired (>=1 Gbps) or Wi-Fi.
M — Bundle version-pinned llama.cpp rpc-server and wrap RPC traffic in an authenticated local tunnel — How to check it is done: KesherAI verifies matching ggml build hashes before starting rpc-server and rejects unauthenticated LAN connections to port 50052.
M — Build ClusterPlacementPlanner to choose between parallel whole-task routing and llama.cpp RPC layer splitting — How to check it is done: Models fitting on PC #1 run locally while sub-agents/media offload to PC #2, whereas oversized models on wired Ethernet automatically pool VRAM via --rpc and --tensor-split.
S — Add a LAN Cluster status card in KesherAI Settings showing pooled VRAM, link speed, and Wi-Fi split warnings — How to check it is done: Settings UI displays connected home PCs, combined VRAM capacity, and blocks slow Wi-Fi layer splits with a clear warning.

## Sources

- [GitHub - exo-explore/exo: Run frontier AI locally](https://github.com/exo-explore/exo)
- [How to Set Up Multi-Node Local LLM Inference: The Complete 2026 Guide](https://fungies.io/multi-node-local-llm-inference-guide-2026/)
- [GitHub - b4rtaz/distributed-llama](https://github.com/b4rtaz/distributed-llama)
- [Petals Distributed LLM Inference — Why It Struggles (July 2026)](https://explainx.ai/blog/petals-distributed-llm-inference-revisited-july-2026)
- [Distributed Generative Inference of LLM at Internet Scales](https://arxiv.org/html/2604.21072v2)

## Tasks

- M: Implement LAN peer discovery and a 2-second TCP bandwidth/RTT probe between home PCs. (done when: Two KesherAI desktop instances on the same LAN automatically discover each other, exchange free VRAM/RAM specs, and classify the link as Wired (>=1 Gbps) or Wi-Fi.)
- M: Bundle version-pinned llama.cpp rpc-server and wrap RPC traffic in an authenticated local tunnel. (done when: KesherAI verifies matching ggml build hashes before starting rpc-server and rejects unauthenticated LAN connections to port 50052.)
- M: Build ClusterPlacementPlanner to choose between parallel whole-task routing and llama.cpp RPC layer splitting. (done when: Models fitting on PC #1 run locally while sub-agents/media offload to PC #2, whereas oversized models on wired Ethernet automatically pool VRAM via --rpc and --tensor-split.)
- S: Add a LAN Cluster status card in KesherAI Settings showing pooled VRAM, link speed, and Wi-Fi split warnings. (done when: Settings UI displays connected home PCs, combined VRAM capacity, and blocks slow Wi-Fi layer splits with a clear warning.)

## Language and weight

- **C++ / CUDA / Metal / Vulkan (`llama.cpp` `rpc-server` & `llama-server`):** Native `ggml` RPC layer-splitting across heterogeneous Windows/macOS/Linux PCs with zero Python dependencies, supporting every GGUF model and `--tensor-split` ratios.
- **TypeScript (KesherAI LAN Discovery, Link Probe & Placement Planner):** Handles mDNS peer discovery, 2-second bandwidth/RTT testing, binary hash verification, and task vs. layer-split routing.
- **What to measure first:** Inter-PC TCP RTT and throughput (1 GbE vs. Wi-Fi) and `llama-server --rpc` decode `tok/s` vs. single-PC CPU offload on a 70B GGUF model to verify the exact break-even threshold.
