# Research topic 6: Sub-300 ms…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#19 Research topic 6: Sub-300 ms full-duplex voice conversation with barge-in on desktop and phone — comparing Silero VAD, WebRTC AEC echo cancellation, streaming Whisper/Moonshine STT, and Kokoro/Piper local TTS.

## 1. The Sub-300 ms Latency Budget & Barge-In Physics

Human conversational turn-taking averages a ~200–250 ms gap between speakers. When a local voice assistant exceeds ~500 ms—or fails to stop talking within ~100 ms when interrupted—the interaction feels broken.

In a naive sequential pipeline (`VAD wait` $\rightarrow$ `STT batch` $\rightarrow$ `LLM full reply` $\rightarrow$ `TTS full file`), latencies add linearly to 2,000–3,500 ms. Achieving **<300 ms mouth-to-ear latency** requires **overlapped streaming** across four stages:

| Pipeline Stage | Target Budget | How to Hit Target |
| :--- | :--- | :--- |
| **1. Audio Capture + AEC3 + VAD Endpointing** | **120–160 ms** | 10 ms frame clock; WebRTC AEC3 removes self-echo; Silero VAD + semantic EOU detector triggers at 150 ms trailing silence (down from 500–800 ms). |
| **2. Streaming STT Finalization** | **40–70 ms** | Incremental sliding-window encoding while user speaks; final decode takes <60 ms after EOU. |
| **3. LLM Time-To-First-Clause (TTFC)** | **50–90 ms** | WarmKV-cached system prompt in `llama.cpp`; stream tokens and emit first clause ($\ge$5–7 words) immediately. |
| **4. Streaming TTS First-Chunk Audio** | **30–60 ms** | Synthesize first short clause immediately and write PCM frames directly to the audio output ring buffer. |
| **Total Perceived Turn Latency** | **240–380 ms** | **Sub-300 ms median** on desktop GPU/Apple Silicon and mid-range mobile SoCs. |

**Why DIY Multi-Process Stacks Fail at Barge-In:**
As documented in on-device voice engineering analyses (`runedge.ai`, 2026), assembling separate Python/CLI processes for Whisper, `llama.cpp`, and Piper breaks barge-in for two reasons:
1. **Clock & Reference Desync:** Acoustic Echo Cancellation (AEC) requires exact sample-level alignment between the speaker render stream and microphone capture stream. Across separate processes with separate audio buffers, echo leaks into the mic during double-talk and triggers false self-interruptions.
2. **Cross-Seam Cancellation Delay:** An interrupt detected at the VAD must immediately flush the audio output ring buffer, abort in-flight TTS synthesis, and cancel `llama.cpp` token generation within 1–2 audio frames (<20 ms).

---

## 2. Component-by-Component Benchmark & Comparison

### 2.1 Echo Cancellation & Voice Activity Detection: WebRTC AEC3 + Silero VAD
* **Sources:** [WebRTC AEC3 Rust Crate (`crates.io/crates/aec3`)](https://crates.io/crates/aec3) | [XMic Windows AEC3 + RNNoise (`mengshouer/XMic`)](https://github.com/mengshouer/XMic) | [RunEdge Barge-In Architecture](https://www.runedge.ai/blog/barge-in-interruption-handling-on-device-voice) | [AlterSquare Latency Analysis](https://altersquare.medium.com/voice-agent-latency-where-the-2-3-second-delay-actually-lives-in-the-pipeline-and-how-to-reduce-it-50d54c2bd211)
* **WebRTC AEC3 (`EchoCanceller3`):**
  * Industry-standard sub-band adaptive linear + nonlinear echo suppressor operating on 10 ms frames at 16 kHz or 48 kHz.
  * **Platform Native Shortcuts:** On **iOS** and **macOS**, Apple's `AVAudioEngine` / CoreAudio `VoiceProcessingIO` audio unit provides hardware-calibrated AEC3-grade echo cancellation and automatic gain control natively. On **Android**, `AudioRecord` with `VOICE_COMMUNICATION` + `AcousticEchoCanceler` (or Oboe + embedded WebRTC AEC3 when OEM hardware AEC varies) handles speakerphone echo. On **Windows/Linux**, embedding WebRTC AEC3 (`aec3` Rust crate or `webrtc-audio-processing` C++ library) fed directly by the TTS render buffer and WASAPI/ALSA mic capture is mandatory for speaker playback without headphones.
* **Silero VAD (v5/v6 ONNX):**
  * ~2 MB ONNX model processing 30 ms audio chunks in **<0.5 ms on a single CPU thread**.
  * Runs continuously even while TTS is playing (post-AEC3 output).
  * **Three-Layer Barge-In Gate:**
    1. *Acoustic Gate (0–30 ms):* AEC3-cleaned energy + Silero VAD speech probability >0.65 for 3 consecutive 30 ms frames (90 ms) immediately **ducks** TTS playback volume by 80% (preventing clipped false alarms from coughs/keyboard clicks).
    2. *Confirmation Gate (150–200 ms):* Sustained speech or non-backchannel tokens from streaming STT **hard-cancels** TTS playback, flushes the audio ring buffer, and sends HTTP `DELETE /slots/{id}` / abort signal to `llama-server`.
    3. *Backchannel Filter:* Short utterances matching `["uh-huh", "yeah", "okay", "right", "mm-hmm"]` while the assistant is speaking restore TTS volume and let the assistant finish without resetting the turn.

### 2.2 Streaming STT: Moonshine v2 vs. Faster-Whisper (`large-v3-turbo`)
* **Sources:** [Moonshine v2 Paper (`arXiv:2602.12241v1`)](https://arxiv.org/html/2602.12241v1) | [Moonshine v2 Streaming ONNX (`Hugging Face`)](https://huggingface.co/Mazino0/moonshine-streaming-small-onnx) | [STT Serving Benchmarks (`llms.blog`)](https://www.llms.blog/posts/speech-to-text-serving-in-production-comparing-faster-whisper-moonshine-sensevoice-and-nemo-canary-architecture-streaming-latency-and-gpu-economics) | [Open Source STT Ranking Nov 2026 (`micdrop.dev`)](https://micdrop.dev/blog/top-open-source-speech-to-text-models) | [RealtimeSTT `sherpa-onnx` Benchmarks](https://github.com/KoljaB/RealtimeSTT/blob/master/docs/engines/sherpa-onnx.md)

| Metric | Useful Sensors Moonshine v2 (`Tiny` / `Small`) | Faster-Whisper (`large-v3-turbo` INT8) |
| :--- | :--- | :--- |
| **Encoder Architecture** | **Causal Sliding-Window + RoPE** (scales linearly with actual audio duration $T$; fixed per-frame compute) | **Fixed 30-second Mel Window** (every 2s utterance is zero-padded to 3,000 frames) |
| **Compute Target** | **CPU / Mobile ARM64 / NPU** (0 MB GPU VRAM) | Discrete GPU (CUDA/CTranslate2) or Apple Metal |
| **End-of-Utterance Latency (2–3s speech)** | **~50 ms** (`Tiny`) / **~70–148 ms** (`Small` ONNX INT8) | **~120–180 ms** (GPU FP16/INT8); >1,500 ms on CPU |
| **Streaming Partial Transcripts** | **Native** (causal 50 Hz feature frontend with zero lookahead) | Requires chunked buffer re-decoding (LocalAgreement / SimulStreaming) |
| **Language Coverage** | **English-strong** (MIT license for English/streaming models) | **99+ languages** (including strong Hebrew, Arabic, Spanish, etc.) |

* **Verdict:** Use **Moonshine v2 Streaming (`Small` INT8 ONNX)** as the primary zero-VRAM English streaming STT on both desktop and phone; switch dynamically to **Faster-Whisper `large-v3-turbo` (INT8)** (or `Qwen3-ASR` / `sherpa-onnx` streaming checkpoints) when the user's conversation language is Hebrew or another non-English language.

### 2.3 Streaming Local TTS: Kokoro-82M vs. Piper (VITS)
* **Sources:** [Kokoro-FastAPI Repository & Benchmarks (`remsky/Kokoro-FastAPI`)](https://github.com/remsky/Kokoro-FastAPI) | [Paradee / Kokoro-82M Quantization Analysis (`arXiv:2610.06817v1`)](https://arxiv.org/html/2610.06817v1) | [Local TTS Server Guide (`localaimaster.com`)](https://localaimaster.com/blog/local-tts-api-server-kokoro-fastapi) | [Piper vs. Kokoro Analysis (`bytesweavers.tech`)](https://bytesweavers.tech/piper-vs-kokoro-local-tts/)

| Metric | Kokoro-82M (StyleTTS2-derived, Apache 2.0) | Piper (VITS ONNX, MIT) |
| :--- | :--- | :--- |
| **Parameters & Footprint** | 82M params (~165 MB FP16 / ~85 MB weight-only INT8); ~2.4–3.1 GB VRAM in PyTorch or ~350 MB RAM in ONNX | 15–30M params (~30–65 MB ONNX); <80 MB RAM on CPU |
| **Voice Quality (UTMOS)** | **~4.52** (natural prosody, low listening fatigue) | **~3.7–4.0** (clear, fast, slightly robotic on long passages) |
| **First-Chunk Latency** | **~80–150 ms** (GPU/MPS small clause) / **~200–350 ms** (fast CPU ONNX) / >1s on older CPUs | **~25–50 ms** on desktop or mobile ARM CPU |
| **Quantization Sensitivity** | Sensitive to *activation* INT8 quantization (+65 ms duration drift); **weight-only INT8 (`activations fp32`)** preserves quality | Robust at standard ONNX INT8 on mobile CPUs |
| **Language Coverage** | English (US/GB), Japanese, Mandarin, Spanish, French, Hindi, Italian, Portuguese (no native Hebrew) | 30+ languages and community voice packs |

* **Verdict:** Use **Kokoro-82M (ONNX FP16 / weight-only INT8)** on desktop (GPU or modern multi-core CPU) for natural conversational voice, and **Piper ONNX** on mobile phones (Android/iOS) and for unsupported languages/low-power laptops where sub-40 ms CPU synthesis and minimal battery drain win.

---

## 3. What to Take and What to Leave

| Component / Framework | What to Take | What to Leave |
| :--- | :--- | :--- |
| **Audio Engine & Barge-In (`aec3` / WebRTC APM + Silero VAD)** | Single-process audio engine owning both mic capture and speaker render ring buffers; WebRTC AEC3 (or Apple `VoiceProcessingIO`) + Silero VAD 2-stage duck-then-cancel barge-in + backchannel filtering. | Separate unaligned processes for mic capture and audio playback; relying on raw volume thresholds without AEC3 reference subtraction. |
| **Pipecat / LiveKit Patterns** | Frame-based async pipeline (`AudioFrame` $\rightarrow$ `TextFrame` $\rightarrow$ `ControlFrame(Cancel)`) where a `CancelFrame` propagates downstream in <1 ms to flush TTS queues and abort LLM generation. | Heavy Python WebRTC/FastAPI server overhead on mobile devices or routing local mic audio over loopback HTTP/WebSockets when in-process FFI/ring buffers are available. |
| **STT (`Moonshine v2` + `Faster-Whisper`)** | Moonshine v2 Streaming INT8 ONNX for <70 ms CPU English transcription; automatic fallback to `faster-whisper` (`large-v3-turbo`) for Hebrew/multilingual turns. | Padding short 1–3 second voice turns to 30 seconds on CPU with standard Whisper. |
| **TTS (`Kokoro-82M` + `Piper`)** | Clause-level streaming synthesis (synthesizing the first 5–8 words as soon as a comma/period arrives from the LLM); weight-only INT8 ONNX for Kokoro on desktop; Piper ONNX on mobile. | Waiting for the entire LLM paragraph to finish before starting TTS; using dynamic-activation INT8 Kokoro models that distort phoneme timing. |

---

## 4. Concrete Implementation Plan for KesherAI

1. **Build a Unified In-Process Audio Engine (`kesher-voice-core`):**
   * Implement a single real-time audio loop running on a dedicated high-priority thread with a **10 ms frame tick** (160 samples at 16 kHz for VAD/STT; 24 kHz or 48 kHz resampled output for TTS).
   * Feed every outgoing TTS PCM frame into both the hardware output ring buffer and the **AEC3 Render Reference Buffer** simultaneously so AEC3 has zero-jitter echo cancellation.
   * On **macOS/iOS**, bind directly to CoreAudio `VoiceProcessingIO`; on **Windows/Linux/Android**, run `aec3` (Rust) / WebRTC APM (C++) in the capture callback.
2. **Implement Two-Stage Barge-In & Semantic End-of-Turn (EOU):**
   * Run **Silero VAD** on every 30 ms post-AEC3 frame (<0.5 ms CPU).
   * **Barge-In Trigger:** When TTS is `PLAYING` and Silero VAD detects speech for 90 ms (3 frames), immediately **duck** playback gain to `0.15` (soft fade over 15 ms). If speech continues past 180 ms (and isn't a single backchannel word), fire a `CancelSignal` that: (a) zeros the TTS playback ring buffer, (b) aborts the active TTS synthesis task, and (c) aborts the active `llama-server` HTTP stream.
   * **Fast Endpointing:** Lower trailing-silence EOU timeout from 600 ms to **160 ms** when streaming STT ends on terminal punctuation (`.`, `?`, `!`) or complete syntactic clause, and **350 ms** when trailing off mid-clause.
3. **Wire Streaming STT $\rightarrow$ Prompt-Cached LLM $\rightarrow$ Clause-Chunked TTS:**
   * **STT:** Stream 16 kHz PCM frames into **Moonshine v2 Streaming Small (INT8 ONNX)** (`intra_op_num_threads=4`, spinning disabled so it doesn't starve the audio thread). Emit partial transcripts to the UI live and commit final text within ~50–70 ms of EOU.
   * **LLM:** Keep the voice persona system prompt + recent turn KV cache warm in `llama-server` (`cache_prompt: true`). Stream tokens into a **Clause Chunker** that flushes the first segment to TTS as soon as it sees `[.!?,;:]` after at least 5 words (or 12 words max without punctuation) so first audio starts within ~150 ms of EOU.
   * **TTS:**
     * *Desktop:* Run **Kokoro-82M ONNX (FP16 / weight-only INT8)** streaming PCM chunks directly into the output ring buffer.
     * *Phone (Android/iOS):* Run **Piper ONNX** natively via C++ FFI for <35 ms first-chunk latency and minimal battery impact.
4. **Expose Unified Voice State to Desktop & Phone UI:**
   * Emit lightweight state events (`IDLE`, `LISTENING`, `THINKING`, `SPEAKING`, `BARGE_IN_DUCKED`) plus 30 Hz RMS amplitude levels over IPC/FFI to drive KesherAI's calm dark-mode voice waveform indicator without React re-render overhead.

---

## 5. Language and Runtime Selection per Component

* **Real-Time Audio Loop, Ring Buffers, AEC3 & Barge-In State Machine:** **Rust** (`cpal` + `rtrb` lock-free ring buffers + `aec3` crate + `ort` ONNX Runtime for Silero VAD), compiled as a native Node N-API addon on desktop and native C-ABI static library (`UniFFI` / JNI) on iOS/Android.
* **Streaming STT (`Moonshine v2` / `sherpa-onnx`):** **C++ / Rust ONNX Runtime (`ort`)** running in a dedicated worker thread pool (`num_threads=4`, `allow_spinning=false`).
* **LLM Inference:** **C++ (`llama.cpp` `llama-server`)** on desktop (GPU/Metal) or **MLX (`mlx-lm`)** on Apple Silicon, with `cache_prompt: true` enabled for sub-80 ms TTFT.
* **Streaming TTS:** **Rust/C++ ONNX Runtime (`ort`)** hosting **Kokoro-82M ONNX** on desktop and **Piper VITS ONNX** on Android/iOS.

---

## 6. Sources Named

1. AlterSquare Engineering Blog (May 2026) — *Voice Agent Latency: Where the 2–3 Second Delay Actually Lives in the Pipeline and How to Reduce It* ([altersquare.medium.com/voice-agent-latency-where-the-2-3-second-delay-actually-lives-in-the-pipeline-and-how-to-reduce-it-50d54c2bd211](https://altersquare.medium.com/voice-agent-latency-where-the-2-3-second-delay-actually-lives-in-the-pipeline-and-how-to-reduce-it-50d54c2bd211))
2. RunEdge AI Engineering Blog (Jul 2026) — *Barge-in and Interruption Handling for On-Device Voice Agents (Silero VAD, AEC Alignment, and C++ Loop Architecture)* ([runedge.ai/blog/barge-in-interruption-handling-on-device-voice](https://www.runedge.ai/blog/barge-in-interruption-handling-on-device-voice))
3. Useful Sensors / Moonshine AI Paper (Feb 2026) — *Moonshine v2: Ergodic Streaming Encoder ASR for Latency-Critical Edge Applications* ([arxiv.org/html/2602.12241v1](https://arxiv.org/html/2602.12241v1))
4. Moonshine v2 Streaming Small ONNX INT8 Model Card (Feb 2026) — *Encode/Decode Latency and Memory Benchmarks* ([huggingface.co/Mazino0/moonshine-streaming-small-onnx](https://huggingface.co/Mazino0/moonshine-streaming-small-onnx))
5. `llms.blog` ASR Benchmark (Aug 2026) — *Speech-to-Text Serving in Production: Comparing Faster-Whisper, Moonshine, SenseVoice, and NeMo Canary* ([llms.blog/posts/speech-to-text-serving-in-production-comparing-faster-whisper-moonshine-sensevoice-and-nemo-canary-architecture-streaming-latency-and-gpu-economics](https://www.llms.blog/posts/speech-to-text-serving-in-production-comparing-faster-whisper-moonshine-sensevoice-and-nemo-canary-architecture-streaming-latency-and-gpu-economics))
6. `micdrop.dev` Benchmark (Nov 2026) — *Best Open Source Speech to Text Models in 2026: 10 Ranked* ([micdrop.dev/blog/top-open-source-speech-to-text-models](https://micdrop.dev/blog/top-open-source-speech-to-text-models))
7. RealtimeSTT `sherpa-onnx` Documentation — *CPU INT8 Thread-Pool Tuning and Spinning Contention Benchmarks* ([github.com/KoljaB/RealtimeSTT/blob/master/docs/engines/sherpa-onnx.md](https://github.com/KoljaB/RealtimeSTT/blob/master/docs/engines/sherpa-onnx.md))
8. Rust `aec3` Crate (`crates.io`, Sep 2026) — *Pure-Rust Port of WebRTC AEC3, NS, AGC2, and Real-Time Audio Graph* ([crates.io/crates/aec3](https://crates.io/crates/aec3))
9. `XMic` Open-Source Processor (`mengshouer/XMic`, Nov 2026) — *Real-Time Windows WASAPI Loopback + WebRTC AEC3 + RNNoise Pipeline* ([github.com/mengshouer/XMic](https://github.com/mengshouer/XMic))
10. `Talky` Open-Source Voice App (`itskhalil/talky`) — *Tauri/Rust Desktop Integration of WebRTC AEC3, Silero VAD, and ONNX ASR* ([github.com/itskhalil/talky](https://github.com/itskhalil/talky))
11. `Kokoro-FastAPI` Repository (`remsky/Kokoro-FastAPI`) — *Streaming Chunking, Sentence Stitching, and First-Chunk Latency Benchmarks* ([github.com/remsky/Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI))
12. Paradee / Kokoro-82M Distillation & Quantization Paper (Oct 2026) — *Weight-Only INT8 vs. Dynamic Activation INT8 Sensitivity Analysis* ([arxiv.org/html/2610.06817v1](https://arxiv.org/html/2610.06817v1))
13. Local AI Master TTS Guide (Nov 2026) — *Kokoro-FastAPI vs. Speaches Latency and VRAM Benchmarks* ([localaimaster.com/blog/local-tts-api-server-kokoro-fastapi](https://localaimaster.com/blog/local-tts-api-server-kokoro-fastapi))
14. ByteWeavers Technical Comparison (Aug 2026) — *Piper vs. Kokoro TTS: Which Local Voice Model Should You Use?* ([bytesweavers.tech/piper-vs-kokoro-local-tts/](https://bytesweavers.tech/piper-vs-kokoro-local-tts/))
15. `Pipecat` Local Voice Companion Reference (`xanguera/aicompanion`) — *Streaming Sentence Pipelining and Barge-In Interruption Handling* ([github.com/xanguera/aicompanion](https://github.com/xanguera/aicompanion))

Tasks: [M] Build the Rust `kesher-voice-core` 10 ms real-time audio engine with lock-free ring buffers, WebRTC AEC3 / CoreAudio `VoiceProcessingIO`, and Silero VAD; [M] Integrate Moonshine v2 Streaming INT8 ONNX for English and `faster-whisper` fallback for Hebrew/multilingual STT; [M] Build the streaming LLM clause-chunker and dual TTS backend (Kokoro-82M ONNX on desktop, Piper ONNX on mobile); [L] Implement the 2-stage duck-then-cancel barge-in state machine and verify <300 ms mouth-to-ear latency across desktop and mobile.

## Sources

- [Voice Agent Latency: Where the 2-3 Second Delay Actually Lives - AlterSquare](https://altersquare.medium.com/voice-agent-latency-where-the-2-3-second-delay-actually-lives-in-the-pipeline-and-how-to-reduce-it-50d54c2bd211)
- [Barge-in and Interruption Handling for On-Device Voice Agents - RunEdge AI](https://www.runedge.ai/blog/barge-in-interruption-handling-on-device-voice)
- [Moonshine v2: Ergodic Streaming Encoder ASR Paper (arXiv:2602.12241v1)](https://arxiv.org/html/2602.12241v1)
- [Moonshine v2 Streaming Small ONNX INT8 Model Card](https://huggingface.co/Mazino0/moonshine-streaming-small-onnx)
- [Speech-to-Text Serving in Production: Comparing Faster-Whisper & Moonshine](https://www.llms.blog/posts/speech-to-text-serving-in-production-comparing-faster-whisper-moonshine-sensevoice-and-nemo-canary-architecture-streaming-latency-and-gpu-economics)
- [Best Open Source Speech to Text Models in 2026 - micdrop.dev](https://micdrop.dev/blog/top-open-source-speech-to-text-models)
- [RealtimeSTT sherpa-onnx CPU Thread-Pool Benchmarks](https://github.com/KoljaB/RealtimeSTT/blob/master/docs/engines/sherpa-onnx.md)
- [Rust aec3 Crate - WebRTC AEC3 Port](https://crates.io/crates/aec3)
- [XMic - Windows WASAPI Loopback + WebRTC AEC3 + RNNoise](https://github.com/mengshouer/XMic)
- [Talky - Open Source Desktop Voice App with WebRTC AEC3 & Silero VAD](https://github.com/itskhalil/talky)
- [Kokoro-FastAPI Repository & Streaming Latency Benchmarks](https://github.com/remsky/Kokoro-FastAPI)
- [Paradee: Distilling Kokoro-82M & Quantization Sensitivity Analysis (arXiv:2610.06817v1)](https://arxiv.org/html/2610.06817v1)
- [Kokoro-FastAPI Self-Hosted TTS Guide - Local AI Master](https://localaimaster.com/blog/local-tts-api-server-kokoro-fastapi)
- [Piper vs Kokoro TTS: Which Local Voice Model Should You Use?](https://bytesweavers.tech/piper-vs-kokoro-local-tts/)
- [Pipecat Local Voice Companion Reference (aicompanion)](https://github.com/xanguera/aicompanion)

## Tasks

- M: Build the Rust `kesher-voice-core` 10 ms full-duplex audio engine with lock-free ring buffers, WebRTC AEC3 / CoreAudio VoiceProcessingIO, and Silero VAD. (done when: 10 ms audio loop captures mic, subtracts TTS render reference via AEC3/VoiceProcessingIO, and runs Silero VAD in <0.5 ms per chunk with zero buffer underruns.)
- M: Integrate Moonshine v2 Streaming INT8 ONNX for English STT and Faster-Whisper fallback for Hebrew/multilingual speech recognition. (done when: English utterances finalize within 70 ms of EOU on CPU via Moonshine v2 INT8, and switching session language to Hebrew routes automatically to Faster-Whisper.)
- M: Build the streaming LLM clause-chunker and dual TTS backend (Kokoro-82M ONNX on desktop, Piper ONNX on mobile). (done when: First clause of an LLM reply begins audio playback within 150 ms of EOU using Kokoro-82M ONNX on desktop and Piper ONNX on Android/iOS.)
- L: Implement the 2-stage duck-then-cancel barge-in state machine with backchannel filtering and verify <300 ms turn latency on desktop and phone. (done when: Speakerphone barge-in ducks TTS within 90 ms and hard-cancels playback + LLM stream within 180 ms without self-echo false triggers, achieving <300 ms median turn latency.)

## Language and weight

### Language and Runtime Breakdown (KesherAI Full-Duplex Voice Engine)

1. **Real-Time Audio I/O, AEC3 & Silero VAD Loop (Rust native daemon / mobile NDK-Swift module):**
   * **Gain:** Lock-free ring buffers (`rtrb`), sample-accurate alignment between speaker render frames and microphone capture frames, WebRTC AEC3 (`aec3` Rust crate or `webrtc-audio-processing` C++ FFI), and Silero VAD (`ort` ONNX Runtime) running in a single deterministic 10 ms audio clock thread. Eliminates Python GIL jitter and cross-process clock drift that break barge-in.
   * **Cost:** Requires platform audio backend integration (`cpal` / WASAPI loopback on Windows, CoreAudio VoiceProcessingIO on macOS/iOS, Oboe/AAudio on Android).
   * **Measure first:** Measure end-to-end audio hardware round-trip delay + AEC3 convergence time and verify barge-in mute latency (<30 ms from speech onset to speaker playback halt).

2. **Streaming Speech-to-Text (`Moonshine v2` Streaming INT8 via ONNX Runtime / `sherpa-onnx`):**
   * **Gain:** Sliding-window RoPE encoder runs in ~50–148 ms on CPU with zero 30-second padding overhead and **0 MB GPU VRAM**, leaving the GPU dedicated to LLM generation.
   * **Cost:** English-first accuracy (`sherpa-onnx` / ONNX INT8); requires fallback to `faster-whisper` (`large-v3-turbo` INT8) or `Qwen3-ASR` when the user selects non-English languages (e.g., Hebrew).
   * **Measure first:** Measure end-of-utterance (EOU) transcript finalization latency on 2s, 5s, and 10s utterances on desktop CPU and mobile ARM64.

3. **Streaming LLM Token-to-Sentence Chunker (`llama.cpp` `llama-server` SSE stream in Rust/TypeScript):**
   * **Gain:** Streams tokens immediately after STT EOU (TTFT ~40–90 ms on local GPU) and splits output at clause/sentence boundaries (`.`, `?`, `!`, `,` after $\ge$6 words) so TTS begins synthesizing before the LLM finishes its reply.
   * **Cost:** Aggressive early clause splitting can slightly alter prosody on long sentences; requires smart punctuation buffering.
   * **Measure first:** Measure LLM Time-To-First-Sentence (TTFS) from STT final token to first TTS dispatch.

4. **Streaming Neural TTS (`Kokoro-82M` FP16/weight-only INT8 ONNX on Desktop, `Piper` VITS ONNX on Mobile):**
   * **Gain:** `Kokoro-82M` delivers near-human prosody (UTMOS ~4.52) with sub-150 ms first-chunk latency on desktop GPU/Apple Silicon, while `Piper` (VITS) runs at >20x real-time on mobile ARM CPUs in <40 MB RAM with ~30 ms first-audio latency.
   * **Cost:** Dynamic activation INT8 quantization on Kokoro shifts phoneme durations by ~65 ms and degrades quality; use weight-only INT8 (`activations fp32`) or FP16.
   * **Measure first:** Measure Time-To-First-Audio-Byte (TTFAB) from first LLM sentence arrival to speaker output buffer enqueue.
