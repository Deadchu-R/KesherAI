//! The Node binding (skeleton). The JS side (apps/desktop/src/native-capture.ts) checks `apiVersion()` and
//! `probe()` before it uses anything, and keeps JPEG capture whenever this addon is missing, throws or reports no
//! backend. Capture and encode (`open`, `next`, `switchDisplay`, `close`) come in the next step, per platform:
//! Windows DXGI + NVENC/AMF/Quick Sync/Media Foundation first (docs/REMOTE_CAPTURE.md).

use kesher_remote_capture::pick::{choose, Choice, Machine};
use napi_derive::napi;

/// The binding's API version (the loader refuses another one).
#[napi]
pub fn api_version() -> u32 {
    kesher_remote_capture::API_VERSION
}

/// What this machine can do: `{ ok, capture?, encoder?, reason? }` as JSON text.
/// The skeleton finds no encoders yet, so it always answers "not ok" with the reason.
#[napi]
pub fn probe() -> String {
    let m = Machine { platform: std::env::consts::OS.replace("windows", "win32").replace("macos", "darwin"), ..Default::default() };
    match choose(&m) {
        Choice::Native { capture, encoder } => format!(r#"{{"ok":true,"capture":"{capture:?}","encoder":"{encoder:?}"}}"#),
        Choice::None { reason } => format!(r#"{{"ok":false,"reason":"{reason}"}}"#),
    }
}
