//! KesherAI's full-duplex voice engine: the 10 ms audio loop, its lock-free buffers, the echo
//! reference subtraction, and the duck-then-cancel barge-in state machine.
//!
//! Everything here is pure Rust with no dependencies, so it is tested on any machine
//! (`cargo test` inside this folder). The platform parts — microphone and speaker through
//! `cpal` (or CoreAudio `VoiceProcessingIO` on Apple), WebRTC AEC3, and the Silero VAD ONNX
//! model — are seams behind the traits in [`backend`], so the loop and its rules are tested with
//! fakes and the real backends drop in without touching this code.
//!
//! - [`ring`]: the lock-free single-producer single-consumer ring, one per direction.
//! - [`chunk`]: frame sizes and the sample-rate constants (10 ms at 16 kHz = 160 samples).
//! - [`vad`]: the voice-activity seam and the energy fallback used when no model is loaded.
//! - [`echo`]: the echo-cancellation seam and the render-reference bookkeeping.
//! - [`bargein`]: the duck-then-cancel state machine (two-stage, backchannel-aware).
//! - [`engine`]: the 10 ms loop that ties capture, echo, VAD and barge-in together.
//! - [`backend`]: the traits a platform backend implements, and the fake used in tests.
//! - [`metrics`]: per-chunk timing and underrun counters (the acceptance numbers).
//! - [`clock`]: the monotonic time source the engine measures with.

pub mod backend;
pub mod bargein;
pub mod chunk;
pub mod clock;
pub mod echo;
pub mod engine;
pub mod metrics;
pub mod ring;
pub mod vad;

/// The binding's API version; a caller that loads a build with another one must refuse it.
pub const API_VERSION: u32 = 1;