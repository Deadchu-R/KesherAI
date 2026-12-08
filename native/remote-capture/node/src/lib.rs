//! The Node binding. The JS side (apps/desktop/src/native-capture.ts) checks `apiVersion()` and `probe()` before it
//! uses anything; packages/core/src/native-live.ts then calls `outputs`, `open`, `nextFrame`, `keyframe`,
//! `setBitrate` and `close`, and keeps JPEG capture whenever this addon is missing, throws or reports no backend.
//!
//! One capture session per process, behind a mutex (remote control shows one monitor at a time). Every function that
//! can fail returns a JS error with a short text; nothing panics across the boundary.

use kesher_remote_capture::backend::{Backend, BackendError, Session};
#[cfg(feature = "fake")]
use kesher_remote_capture::backend::FakeBackend;
#[cfg(all(not(windows), not(feature = "fake")))]
use kesher_remote_capture::backend::UnsupportedBackend;
#[cfg(all(not(windows), not(feature = "fake")))]
use kesher_remote_capture::pick::{choose, Choice, Machine};
use napi::bindgen_prelude::Buffer;
use napi::{Error, Result};
use napi_derive::napi;
use std::sync::Mutex;

/// The Windows backend (DXGI Desktop Duplication + Media Foundation hardware H.264). Not in fake builds, so tests
/// and Linux/macOS builds never touch it.
#[cfg(all(windows, not(feature = "fake")))]
mod win;

/// The one session; created on first use.
static SESSION: Mutex<Option<Session<Box<dyn Backend>>>> = Mutex::new(None);

/// The platform's backend (the fake one only in a `--features fake` build).
fn make_backend() -> Box<dyn Backend> {
    #[cfg(feature = "fake")]
    {
        Box::new(FakeBackend::two_monitors())
    }
    #[cfg(all(windows, not(feature = "fake")))]
    {
        // Creates nothing yet; the GPU work starts when a live session opens a monitor.
        Box::new(win::WinBackend::new())
    }
    #[cfg(all(not(windows), not(feature = "fake")))]
    {
        // macOS (ScreenCaptureKit) and Linux (PipeWire) backends come after Windows is measured.
        Box::new(UnsupportedBackend)
    }
}

/// Runs `f` on the session, creating it if needed; a poisoned lock is recovered (a panic elsewhere must not
/// brick remote control until restart).
fn with_session<T>(f: impl FnOnce(&mut Session<Box<dyn Backend>>) -> std::result::Result<T, BackendError>) -> Result<T> {
    let mut guard = SESSION.lock().unwrap_or_else(|p| p.into_inner());
    let s = guard.get_or_insert_with(|| Session::new(make_backend()));
    f(s).map_err(|e| Error::from_reason(match e {
        BackendError::Unsupported(r) => r.to_string(),
        BackendError::NoSuchOutput => "no such monitor".to_string(),
        BackendError::Closed => "capture is not open".to_string(),
        BackendError::Failed(r) => r.chars().take(120).collect(),
    }))
}

/// One monitor for JS (desktop pixels).
#[napi(object)]
pub struct NativeOutput {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

/// One encoded picture for JS.
#[napi(object)]
pub struct NativeFrame {
    /// The Annex-B access unit.
    pub data: Buffer,
    pub key: bool,
    pub codec: Option<String>,
    pub width: u32,
    pub height: u32,
}

/// The binding's API version (the loader refuses another one).
#[napi]
pub fn api_version() -> u32 {
    kesher_remote_capture::API_VERSION
}

/// What this machine can do: `{ ok, capture?, encoder?, reason? }` as JSON text. On Windows: ok when a monitor can
/// be duplicated and a hardware H.264 encoder exists (only enumerates; no device, no capture). With no backend for
/// the platform, or no hardware encoder, it answers "not ok" with the reason (so the app keeps JPEG); a fake build
/// answers ok.
#[napi]
pub fn probe() -> String {
    #[cfg(feature = "fake")]
    {
        r#"{"ok":true,"capture":"Fake","encoder":"Fake"}"#.to_string()
    }
    #[cfg(all(windows, not(feature = "fake")))]
    {
        // The encoder name is already reduced to plain characters (win.rs `friendly_name`), safe inside JSON.
        match win::probe() {
            Ok(name) => format!(r#"{{"ok":true,"capture":"Dxgi","encoder":"MediaFoundation ({name})"}}"#),
            Err(reason) => format!(r#"{{"ok":false,"reason":"{reason}"}}"#),
        }
    }
    #[cfg(all(not(windows), not(feature = "fake")))]
    {
        let m = Machine { platform: std::env::consts::OS.replace("windows", "win32").replace("macos", "darwin"), ..Default::default() };
        match choose(&m) {
            Choice::Native { .. } => r#"{"ok":false,"reason":"the native backend for this platform is not built yet"}"#.to_string(),
            Choice::None { reason } => format!(r#"{{"ok":false,"reason":"{reason}"}}"#),
        }
    }
}

/// The monitors the capture API sees now.
#[napi]
pub fn outputs() -> Result<Vec<NativeOutput>> {
    with_session(|s| s.outputs()).map(|v| v.into_iter().map(|o| NativeOutput { id: o.id, x: o.x, y: o.y, width: o.width, height: o.height, primary: o.primary }).collect())
}

/// Starts capturing a monitor, or switches to it (the next frame is a keyframe).
#[napi]
pub fn open(output_id: String) -> Result<()> {
    with_session(|s| s.open(&output_id))
}

/// The next encoded picture, or null when the screen did not change within `timeout_ms` (at most 1000).
#[napi]
pub fn next_frame(timeout_ms: u32) -> Result<Option<NativeFrame>> {
    with_session(|s| s.next_frame(timeout_ms)).map(|f| f.map(|f| NativeFrame { data: Buffer::from(f.data), key: f.key, codec: f.codec, width: f.width, height: f.height }))
}

/// Makes the next frame a keyframe.
#[napi]
pub fn keyframe() -> Result<()> {
    with_session(|s| s.force_keyframe())
}

/// Sets the target bitrate in kbps (kept between 300 and 20000).
#[napi]
pub fn set_bitrate(kbps: u32) -> Result<()> {
    with_session(|s| {
        s.set_bitrate(kbps);
        Ok(())
    })
}

/// Stops capturing and frees the GPU (safe to call twice).
#[napi]
pub fn close() -> Result<()> {
    with_session(|s| {
        s.close();
        Ok(())
    })
}
