# KesherAI models: testing DeepSeek…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#22 — Testing DeepSeek V4-Flash and Qwen 3.6-27B Locally

## 1. Executive Summary
Testing **DeepSeek V4-Flash** (`DeepSeek-V4-Flash-0731`, plus its September 2026 successor `DeepSeek-V4.1-Flash`) alongside **Qwen 3.6-27B** (`Qwen/Qwen3.6-27B`) on a **24 GB VRAM workstation (e.g., RTX 3090 / 4090) with 64–128 GB system RAM** highlights the fundamental trade-off between **giant sparse Mixture-of-Experts (MoE)** models and **frontier-grade dense** models:

* **DeepSeek V4-Flash (284B total / ~13B active parameters, 166.9 GB native FP4+FP8 weights, 1M context)** cannot fit inside 24 GB VRAM. Even at aggressive 2-bit/3-bit GGUF quants (`~85–115 GB`), it requires **heavy CPU/RAM MoE expert offloading** (`-ot ".ffn_.*_exps.=CPU"`), delivering **~6–12 tokens/sec** decode on fast DDR5 systems—viable for asynchronous background agent jobs, but sluggish for interactive chat and impossible on 32 GB RAM machines.
* **Qwen 3.6-27B (27.8B dense hybrid Gated DeltaNet + Gated Attention, native multimodal vision/video, 262K context)** fits **100% inside 24 GB VRAM** at **`UD-Q4_K_XL` (~16.5–17.5 GB)** or **`IQ4_XS` (~15.2 GB)** with room for 32K–98K KV cache (`q8_0` KV), delivering **~35–60 tokens/sec** single-stream decode while beating much larger models on coding (`77.2` SWE-bench Verified, `83.9` LiveCodeBench v6) and multimodal reasoning.

---

## 2. Model & Ecosystem Analysis

### A. DeepSeek V4-Flash (`DeepSeek-V4-Flash-0731` & `V4.1-Flash`)
* **Links:** [yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026](https://www.yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026) | [geodd.io/blog/deepseek-v4-flash-size](https://geodd.io/blog/deepseek-v4-flash-size) | [lindy.ai/blog/deepseek-v4-flash](https://www.lindy.ai/blog/deepseek-v4-flash)
* **Architecture & Sizes:**
  * **V4-Flash-0731:** **284B total parameters** (304B with DSpark speculative decoding draft module), **~13B active per token**, **166.9 GB** official weights (mixed FP4/FP8), **1M context** via hybrid Compressed Sparse Attention. (Note: DeepSeek's API replaced V4-Flash with **V4.1-Flash**—552B MoE backbone + 196B Engram, 8B input / 16B output active, native vision—on September 10, 2026, while V4-Flash weights remain MIT-licensed on Hugging Face.)
  * **GGUF Quants & 24 GB VRAM + RAM Offload Reality:**
    * `Q4_K_M` (~160 GB) and `Q3_K_XL` (~125 GB) exceed 94–128 GB total system RAM + 24 GB VRAM once KV cache and OS overhead are added.
    * Only **`IQ2_XXS` / `Q2_K` / `IQ3_XXS` (~86–105 GB)** fit inside a **24 GB VRAM + 96–128 GB RAM** PC, keeping shared attention, embeddings, and 1–2 layers in VRAM (~20–22 GB) and streaming routed MoE experts from system DDR4/DDR5 RAM.
  * **Real Tokens/Sec:** ~**5–8 tok/s** on DDR4 / 64 GB setups; ~**10–14 tok/s** on fast DDR5 + RTX 3090/4090 (`-cmoe` / tensor override), dropping to **~5–7 tok/s** past 128K context.

### B. Qwen 3.6-27B (`Qwen/Qwen3.6-27B` & `unsloth/Qwen3.6-27B-GGUF`)
* **Links:** [huggingface.co/Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B) | [qwen.ai/blog?id=qwen3.6-27b](https://qwen.ai/blog?id=qwen3.6-27b) | [kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization](https://kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization)
* **Architecture & Sizes:**
  * **27.8B dense parameters**, 64 layers using a **3:1 hybrid layout** (`16 × [3 × Gated DeltaNet linear attention + 1 × Gated Attention]`), **262,144 native context** (extensible to 1M), plus a built-in **Vision-Language encoder** (`mmproj` ~0.8–1.2 GB) and `preserve_thinking` support for agentic coding.
  * **GGUF Quants on 24 GB VRAM:**
    * `BF16` (~55.6 GB) & `Q8_0` (~29.5 GB): Require partial CPU offload on 24 GB VRAM (drops speed from ~45 tok/s to ~10–14 tok/s because dense layers touch every weight on every token).
    * **`UD-Q4_K_XL` (~16.8 GB)** or **`Q4_K_M` (~16.5 GB)**: **Sweet spot for 24 GB VRAM.** Fits 100% in VRAM alongside `mmproj` (~1.0 GB) and a **32K–65K `q8_0` KV cache** (~3–4 GB), leaving ~2 GB headroom.
    * **`IQ3_M` / `UD-Q3_K_XL` (~13.2 GB)**: Leaves >9 GB VRAM free for **128K+ context** (recommended by Qwen for deep thinking tasks) with minimal quality degradation.
  * **Real Tokens/Sec:** **~42–58 tok/s** decode and **~1,500–2,500 tok/s** prompt processing on RTX 3090/4090 when 100% resident in VRAM (with thinking disabled or steady post-thinking generation).

### C. Hebrew Quality & Dicta-LM 3.0 Comparison
* **Links:** [dicta.org.il/dicta-lm-3](https://dicta.org.il/dicta-lm-3) | [iiai.co.il/articles/hebrew-ai-models-2026](https://www.iiai.co.il/articles/hebrew-ai-models-2026)
* **Findings:**
  * **Qwen 3.6-27B** has strong multilingual pre-training (248K padded vocabulary), handling Hebrew code-switching, technical English-Hebrew explanations, and Hebrew RAG summarization reliably at `Q4_K_M`+, though morphology-heavy tasks (Nikud diacritization, legal/literary register, RTL punctuation mixing) still lag dedicated Hebrew models.
  * **DeepSeek V4-Flash** excels at complex Hebrew-prompted coding and math reasoning, but exhibits occasional English/Chinese token leakage in long creative Hebrew outputs—and aggressive `Q2_K` quantization degrades non-English morphological precision noticeably faster than 4-bit dense models.
  * **Benchmark Baseline:** Dedicated sovereign Hebrew models like **Dicta-LM 3.0 24B** (`dicta.org.il/dicta-lm-3`, Apache 2.0, GGUF `Q4_K_M` ~14.5 GB) remain the gold standard for pure Hebrew fluency, summarization, and Nikud on 24 GB VRAM.

---

## 3. How to Benchmark Locally & Fairly

Community `tok/s` posts often mislead because testers mix cold/warm caches, short 20-token prompts vs. 32K contexts, or silent Windows WDDM shared-GPU-memory spillover. A fair KesherAI benchmark harness must enforce five controls:
1. **Disable WDDM Sysmem Fallback (`nvidia-smi` / CUDA memory cap):** On Windows, NVIDIA drivers silently spill overflow VRAM into slow system RAM over PCIe instead of raising OOM—masking a 4× slowdown. Lock `--n-gpu-layers` so `VRAM Used <= 22.8 GB` on a 24 GB card.
2. **Separate Prompt Processing (`PP`) from Token Generation (`TG`) Across 3 Context Tiers:** Measure `PP` and `TG` separately at **512**, **8,192**, and **32,768** input tokens with **warm cache disabled** (`--cache-reuse 0`) and identical sampling (`temp=0.2` for code/evals, `seed=42`).
3. **Measure End-to-End "Thinking + Answer" Wall-Clock Time:** Reasoning models (Qwen 3.6 thinking mode, DeepSeek V4) emit 500–3,000 hidden `<think>` tokens before the visible answer—report **Time-to-First-Visible-Token (TTFVT)** and **Total Task Wall Time**, not raw `TG tok/s` alone.
4. **Prevent Quantization-Induced Tool-Call Regressions:** Run a 20-task structured JSON + multi-step tool-calling suite (`Tool-eval-bench` style) on every candidate quant (`Q4_K_M` vs. `IQ3_M` vs. `Q2_K`), because MoE router weights and JSON bracket fidelity break first under low-bit quants.
5. **Include a Dedicated Hebrew Suite:** Evaluate 4 axes: (a) Hebrew instruction following without English fallback, (b) English-Hebrew mixed technical RAG accuracy, (c) RTL code-comment/UI string generation, and (d) Hebrew summarization/morphology.

---

## 4. What to Take and What to Leave for KesherAI

### What to Take
* **Make Qwen 3.6-27B (`UD-Q4_K_XL` / `Q4_K_M`) the Default 24 GB Flagship:** It fits cleanly in 24 GB VRAM alongside vision (`mmproj`), runs at ~45–55 tok/s, and handles chat, coding, and image/screen understanding in one resident model.
* **Provide an Automatic Quant + Context Calculator Before Download:** Compute `weights_gb + mmproj_gb + kv_cache_gb(context, q8_0) + 1.5 GB headroom <= free_vram` so KesherAI never triggers silent Windows WDDM PCIe spillover.
* **Ship a Built-In "Local Model Benchmark & Hebrew Check" Runner:** Let users run a 60-second standardized `PP / TG / JSON Tool / Hebrew` test on any downloaded GGUF and view honest local numbers before assigning the model to an agent role.

### What to Leave
* **Leave out DeepSeek V4-Flash on <96 GB RAM / single-GPU machines:** Do not recommend 284B–552B MoE checkpoints for interactive desktop chat on 24 GB VRAM + 32 GB RAM PCs; restrict V4-Flash to users with $\ge 96\text{–}128\text{ GB}$ RAM who explicitly opt into slow (~8–12 tok/s) background/batch tasks.
* **Leave out Dense CPU Offloading on 27B+ Models:** Offloading even 6 layers of a dense 27B model (`Q8_0`) drops speed by 3×–4×; always step down quantization (`Q8_0 → Q4_K_M → IQ3_M`) to keep dense weights 100% in VRAM.

---

## 5. Concrete Plan for KesherAI

1. **Implement a VRAM & RAM Fit Estimator (`ModelFitCalculator.ts`):**
   Read GGUF header metadata (parameter count, dense vs. MoE active experts, layer count, KV head count, `mmproj` size) and compute exact VRAM/RAM footprints for `Q4_K_M`, `UD-Q4_K_XL`, `IQ3_M`, and `Q2_K` across `8K / 32K / 128K` context with `q8_0` KV cache quantization.
2. **Add Pre-Configured `llama.cpp` Launch Profiles for Qwen 3.6-27B & MoE Offload:**
   * For **Qwen 3.6-27B** on 24 GB VRAM: auto-configure `-ngl 99 -fa on -ctk q8_0 -ctv q8_0 -c 32768` (plus optional `mmproj` toggle to reclaim ~1.2 GB VRAM when vision isn't needed).
   * For **MoE models (DeepSeek V4-Flash)** on 24 GB VRAM + $\ge 96\text{ GB}$ RAM: auto-inject `-cmoe` / `-ot ".ffn_.*_exps.=CPU"` so attention/shared tensors stay in VRAM while routed experts stream from RAM.
3. **Build the 4-Stage Fair Benchmark Harness (`LocalBenchmarkRunner.ts`):**
   Execute standardized `PP (512 / 8K / 32K)`, `TG`, `Structured Tool-Call JSON`, and `Hebrew Bilingual` probes against `llama-server`, recording `TTFVT`, `tok/s`, peak VRAM (`nvidia-smi`), and pass/fail scores in SQLite.
4. **Surface Thinking-Token Budget Controls in KesherAI's Chat UI:**
   Expose a quick toggle (`Fast / Non-Thinking` vs. `Deep Thinking` with max thinking-token cap) for Qwen 3.6-27B so users get instant ~1 s responses for casual Hebrew/English chat and full reasoning for multi-file coding.

---

## 6. Language and weight
* **C++ / CUDA (`llama.cpp` `llama-server` / `llama-benchy`):** Fastest and lightest runtime for hybrid GPU+CPU MoE offloading (`--cpu-moe` / `-ot` tensor overrides, FlashAttention, quantized KV cache) on a 24 GB VRAM + high-RAM desktop (~200 MB runtime overhead outside model weights).
* **Python (`lm-evaluation-harness` + `benchmark-runner` script):** Best for automated, reproducible quality evaluation (`MMLU-Pro`, `LiveCodeBench`, Hebrew `HeQ` / `SNLI` / `Nikud` prompts) against KesherAI's local OpenAI-compatible `/v1` endpoint.
* **TypeScript (KesherAI Hardware Profiler & Auto-Tuner):** Inspects `nvidia-smi` free VRAM and system DDR bandwidth to pick the exact GGUF quant and KV-cache setting automatically.
* **What to measure first:** `llama-benchy` / `llama-server` prompt-processing (`pp512` and `pp16384` tok/s), token-generation (`tg128` at 0K, 32K, and 128K context), and peak VRAM allocation (`nvidia-smi`) to verify zero silent CUDA-to-Host PCIe spill.

### Public Sources Named
* Yotta Labs — DeepSeek V4 Flash Hardware Requirements: GPU, Memory, and Deployment (2026) ([yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026](https://www.yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026))
* Geodd — DeepSeek V4 Flash Size: RAM, Quantization, Hardware (2026) ([geodd.io/blog/deepseek-v4-flash-size](https://geodd.io/blog/deepseek-v4-flash-size))
* Lindy — DeepSeek V4 Flash: Specs, Pricing, and What V4.1 Changed (2026) ([lindy.ai/blog/deepseek-v4-flash](https://www.lindy.ai/blog/deepseek-v4-flash))
* Hugging Face — `Qwen/Qwen3.6-27B` Model Card & Benchmarks ([huggingface.co/Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B))
* Qwen Official Blog — Qwen3.6-27B: Flagship-Level Coding in a 27B Dense Model ([qwen.ai/blog?id=qwen3.6-27b](https://qwen.ai/blog?id=qwen3.6-27b))
* Kie.ai — Qwen 3.6 27B Benchmark Deep Dive: The Measured Numbers ([kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization](https://kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization))
* Dicta — Dicta-LM 3.0: Advancing The Frontier of Hebrew Sovereign LLMs ([dicta.org.il/dicta-lm-3](https://dicta.org.il/dicta-lm-3))
* Israeli Institute for AI (IIAI) — Hebrew AI Models & Evaluation in 2026 ([iiai.co.il/articles/hebrew-ai-models-2026](https://www.iiai.co.il/articles/hebrew-ai-models-2026))

Tasks: [S] Implement GGUF header parser and VRAM/RAM fit calculator (`ModelFitCalculator.ts`) accounting for dense vs. MoE expert offload, `mmproj`, and `q8_0` KV cache; [M] Add `llama.cpp` launch profiles with automatic `-fa on -ctk q8_0 -ctv q8_0` for 24 GB VRAM dense models and `-cmoe` expert offloading for large MoEs; [M] Build reproducible 4-stage local benchmark runner measuring `PP`, `TG`, `TTFVT`, JSON tool-calling, and Hebrew quality with `nvidia-smi` spill detection; [S] Add `Thinking / Non-Thinking` mode toggle and thinking-token cap in KesherAI's model settings UI.

## Sources

- [DeepSeek V4 Flash Hardware Requirements (2026) - Yotta Labs](https://www.yottalabs.ai/post/deepseek-v4-flash-hardware-requirements-gpu-memory-2026)
- [DeepSeek V4 Flash Size: RAM, Quantization, Hardware - Geodd](https://geodd.io/blog/deepseek-v4-flash-size)
- [DeepSeek V4 Flash: Specs, Pricing, and What V4.1 Changed - Lindy](https://www.lindy.ai/blog/deepseek-v4-flash)
- [Qwen/Qwen3.6-27B - Hugging Face](https://huggingface.co/Qwen/Qwen3.6-27B)
- [Qwen3.6-27B: Flagship-Level Coding in a 27B Dense Model - Qwen Blog](https://qwen.ai/blog?id=qwen3.6-27b)
- [Qwen 3.6 27B Benchmark Deep Dive - Kie.ai](https://kie.ai/blog/qwen-3-6-27b-deep-dive-benchmarks-quantization)
- [Dicta-LM 3.0: Advancing The Frontier of Hebrew Sovereign LLMs](https://dicta.org.il/dicta-lm-3)
- [Hebrew AI Models and Evaluation in 2026 - IIAI](https://www.iiai.co.il/articles/hebrew-ai-models-2026)

## Tasks

- S: Implement GGUF header parser and VRAM/RAM fit calculator accounting for dense vs. MoE expert offload, mmproj, and q8_0 KV cache. (done when: ModelFitCalculator accurately computes VRAM, RAM, and KV-cache usage from GGUF metadata and flags any configuration that exceeds 95% of physical VRAM.)
- M: Add llama.cpp launch profiles with automatic FlashAttention/KV quantization for 24 GB dense models and CPU expert offloading for large MoEs. (done when: Launching Qwen 3.6-27B on 24 GB VRAM keeps all layers in GPU memory with FlashAttention and q8_0 KV cache, while large MoE models auto-apply CPU expert offloading.)
- M: Build reproducible 4-stage local benchmark runner measuring PP, TG, TTFVT, JSON tool-calling, and Hebrew quality with nvidia-smi spill detection. (done when: Running the benchmark harness produces a JSON/UI report with PP/TG tok/s at 512/8K/32K, TTFVT, tool-call pass rate, Hebrew score, and peak VRAM.)
- S: Add Thinking vs. Non-Thinking mode toggle and thinking-token cap in KesherAI's model settings UI. (done when: Toggling Fast vs. Deep Thinking on Qwen 3.6-27B applies the model chat template flags and enforces max thinking tokens cleanly.)

## Language and weight

- **C++ / CUDA (`llama.cpp` `llama-server` / `llama-benchy`):** Fastest and lightest runtime for hybrid GPU+CPU MoE offloading (`--cpu-moe` / `-ot` tensor overrides, FlashAttention, quantized KV cache) on a 24 GB VRAM + high-RAM desktop (~200 MB runtime overhead outside model weights).
- **Python (`lm-evaluation-harness` + `benchmark-runner` script):** Best for automated, reproducible quality evaluation (`MMLU-Pro`, `LiveCodeBench`, Hebrew `HeQ` / `SNLI` / `Nikud` prompts) against KesherAI's local OpenAI-compatible `/v1` endpoint.
- **TypeScript (KesherAI Hardware Profiler & Auto-Tuner):** Inspects `nvidia-smi` free VRAM and system DDR bandwidth to pick the exact GGUF quant and KV-cache setting automatically.
- **What to measure first:** `llama-benchy` / `llama-server` prompt-processing (`pp512` and `pp16384` tok/s), token-generation (`tg128` at 0K, 32K, and 128K context), and peak VRAM allocation (`nvidia-smi`) to verify zero silent CUDA-to-Host PCIe spill.
