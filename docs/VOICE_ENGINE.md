# kesher-voice-core: the 10 ms full-duplex engine

Source: `packages/core/src/voice/` (a Rust crate, no dependencies). From research topic 6 (sub-300 ms voice).

## What one tick does (every 10 ms, 160 samples at 16 kHz)

1. Take the next TTS frame from the `tts` ring, apply the barge-in gain, and push it to the `speaker` ring.
2. Give that frame to the echo canceller as the render reference (`EchoCanceller::render`).
3. Pop the mic frame from the `capture` ring and subtract the echo (`EchoCanceller::capture`).
4. Run the VAD on the clean frame. The gate (Silero's hysteresis: on at 0.5, off below 0.35 after 100 ms) decides
   whether the user is speaking. That speech only counts when the double-talk detector says the mic holds more than
   echo.
5. Step the duck-then-cancel machine: 30 ms of speech ducks the agent to 0.3, 300 ms cancels the reply and drains
   the TTS ring, and quiet before that releases the duck (a backchannel).
6. Record the echo, VAD and whole-tick times and the underrun counters in `Metrics`.

The three rings are lock-free SPSC (`ring.rs`). `Ring::split(&mut self)` hands out exactly one producer and one
consumer. No tick allocates, locks or waits. The engine thread runs `tick_when_ready()`, so the device clock paces it.

## Acceptance

`Metrics::meets_acceptance()`: zero capture and TTS underruns, the VAD under 0.5 ms on every chunk, and every tick
under 10 ms. `engine::tests` checks it in a simulated room (the speaker echoes back into the mic, delayed and
attenuated) and with real threads on a 10 ms clock. Run `cargo test` in the crate folder. The test profile is
optimized, so the timings mean something.

## Seams (the platform parts, kept out of this crate)

| Seam | Fallback in the crate | Real backend (to wire) |
| --- | --- | --- |
| `EchoCanceller` | `NlmsEcho` (NLMS with a Geigel double-talk detector) | WebRTC AEC3 (`AnalyzeRenderStream` / `ProcessCaptureStream`, 10 ms frames) |
| `EchoCanceller` | `HardwareEcho` (pass-through) | CoreAudio `VoiceProcessingIO` (the OS cancels the echo) |
| `SileroModel` | none (the `SileroVad` framing is done: 512 + 64 context, 2x1x128 state) | `ort` session over `silero_vad.onnx` v5 |
| `Vad` | `EnergyVad` (adaptive noise floor) | `SileroVad<OrtModel>` |
| `AudioDevice` | `FakeRoom` | `cpal` (WASAPI / ALSA / Pulse), CoreAudio |

## Still open

- The backend crate with cpal, AEC3, VoiceProcessingIO and ort. It needs dependencies, which must be approved first.
- The binding to Node (napi) or the companion app, and the `API_VERSION` check on load.
- Measuring the VAD budget with the real Silero model on the target machines. Silero runs once every 3.2 ticks.
