//! KesherAI's native remote-control capture: the pure parts the platform backends share.
//!
//! The plan and what is measured are in `docs/REMOTE_CAPTURE.md`. In short: the platform capture (Windows DXGI
//! Desktop Duplication, macOS ScreenCaptureKit, Linux PipeWire) hands frames to a hardware H.264 encoder (NVENC, AMF,
//! Quick Sync, Media Foundation, VideoToolbox, VA-API); the access units go to the phone over WebRTC or the existing
//! WebSocket. Everything here is free of platform code so it is tested on any machine:
//!
//! - [`pick`]: which capture + encoder backend to use on this machine, and why not the others.
//! - [`annexb`]: splitting the encoder's Annex-B output into NAL units, keyframes, the WebCodecs codec string.
//! - [`rate`]: the adaptive bitrate from the phone's round trip and dropped frames.
//! - [`plan`]: the Windows backend's pure choices (encoded size, monitor ids, rotation, SPS in front of keyframes).
//! - [`stats`]: frame timing and bandwidth, for the measurements that decide whether this path ships.

pub mod annexb;
pub mod backend;
pub mod pick;
pub mod plan;
pub mod rate;
pub mod stats;

/// The binding's API version; the JS loader refuses an addon with another one (apps/desktop/src/native-capture.ts).
pub const API_VERSION: u32 = 1;
