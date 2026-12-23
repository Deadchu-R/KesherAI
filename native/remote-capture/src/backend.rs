//! The capture backend seam: what a platform backend (Windows DXGI + Media Foundation first) must do, the session
//! rules around it (one monitor at a time, a forced keyframe on every switch, closed means closed), and a fake
//! backend that makes synthetic H.264 so the whole path is tested on any machine, with no GPU and no screen.
//!
//! The real backends are not here: they need the platform's APIs and are checked on the real PC
//! (docs/REMOTE_CAPTURE.md, "What is measured").

use crate::annexb;

/// One monitor as the capture API sees it, in desktop pixels. The JS side matches it to Electron's monitor by
/// `x`, `y`, `width` and `height` (apps/desktop and packages/core `native-live.ts`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Output {
    /// The backend's own id for the monitor (for DXGI: adapter index and output index, e.g. `0.1`).
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

/// One encoded picture: an Annex-B access unit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub data: Vec<u8>,
    /// It holds an IDR slice (a decoder can start here).
    pub key: bool,
    /// The WebCodecs codec string when the unit carries the SPS.
    pub codec: Option<String>,
    pub width: u32,
    pub height: u32,
}

/// Why a call failed (shown in the app's log, never to the phone as is).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BackendError {
    /// This platform's backend is not built yet or the machine has no working capture/encoder.
    Unsupported(&'static str),
    /// No monitor with that id (it was unplugged or switched off).
    NoSuchOutput,
    /// Used before `open` or after `close`.
    Closed,
    /// The capture API failed (device lost, access lost); the caller falls back to JPEG.
    Failed(String),
}

/// A platform's capture + encode. All calls are blocking and short (`next_frame` waits at most `timeout_ms`).
pub trait Backend: Send {
    /// The monitors now.
    fn outputs(&mut self) -> Result<Vec<Output>, BackendError>;
    /// Starts capturing and encoding one monitor.
    fn start(&mut self, output_id: &str) -> Result<(), BackendError>;
    /// The next encoded picture; `Ok(None)` when the screen did not change within `timeout_ms`.
    fn next_frame(&mut self, timeout_ms: u32) -> Result<Option<Frame>, BackendError>;
    /// Makes the next frame an IDR picture.
    fn force_keyframe(&mut self);
    /// Sets the target bitrate (kbps).
    fn set_bitrate(&mut self, kbps: u32);
    /// Stops capturing and frees the GPU resources.
    fn stop(&mut self);
}

impl Backend for Box<dyn Backend> {
    fn outputs(&mut self) -> Result<Vec<Output>, BackendError> {
        (**self).outputs()
    }
    fn start(&mut self, id: &str) -> Result<(), BackendError> {
        (**self).start(id)
    }
    fn next_frame(&mut self, t: u32) -> Result<Option<Frame>, BackendError> {
        (**self).next_frame(t)
    }
    fn force_keyframe(&mut self) {
        (**self).force_keyframe()
    }
    fn set_bitrate(&mut self, k: u32) {
        (**self).set_bitrate(k)
    }
    fn stop(&mut self) {
        (**self).stop()
    }
}

/// The rules every backend gets for free: switching monitors restarts the capture and the first frame after it is a
/// keyframe, and nothing works after `close`.
pub struct Session<B: Backend> {
    backend: B,
    current: Option<String>,
}

impl<B: Backend> Session<B> {
    pub fn new(backend: B) -> Self {
        Session { backend, current: None }
    }

    /// The monitors now.
    pub fn outputs(&mut self) -> Result<Vec<Output>, BackendError> {
        self.backend.outputs()
    }

    /// Starts on a monitor, or switches to another one (the first frame after a switch is a keyframe, so the phone
    /// shows the new monitor at once). Switching to the monitor already shown only asks for a keyframe.
    pub fn open(&mut self, output_id: &str) -> Result<(), BackendError> {
        if self.current.as_deref() == Some(output_id) {
            self.backend.force_keyframe();
            return Ok(());
        }
        if !self.backend.outputs()?.iter().any(|o| o.id == output_id) {
            return Err(BackendError::NoSuchOutput);
        }
        if self.current.take().is_some() {
            self.backend.stop();
        }
        self.backend.start(output_id)?;
        self.backend.force_keyframe();
        self.current = Some(output_id.to_string());
        Ok(())
    }

    /// The next picture of the open monitor. A failure stops the capture, so the next `open` (also of the same
    /// monitor) starts it from scratch instead of reusing a lost device or a stuck encoder.
    pub fn next_frame(&mut self, timeout_ms: u32) -> Result<Option<Frame>, BackendError> {
        if self.current.is_none() {
            return Err(BackendError::Closed);
        }
        let frame = self.backend.next_frame(timeout_ms.min(1000));
        if frame.is_err() {
            self.close();
        }
        frame
    }

    /// The next frame is a keyframe.
    pub fn force_keyframe(&mut self) -> Result<(), BackendError> {
        if self.current.is_none() {
            return Err(BackendError::Closed);
        }
        self.backend.force_keyframe();
        Ok(())
    }

    /// Target bitrate, kept inside 300..=20000 kbps.
    pub fn set_bitrate(&mut self, kbps: u32) {
        self.backend.set_bitrate(kbps.clamp(300, 20_000));
    }

    /// Stops capturing (safe to call twice).
    pub fn close(&mut self) {
        if self.current.take().is_some() {
            self.backend.stop();
        }
    }

    /// The open monitor's id.
    pub fn current(&self) -> Option<&str> {
        self.current.as_deref()
    }
}

/// A backend that needs no hardware: fixed monitors and synthetic access units (SPS + PPS + IDR for the first and
/// every forced frame, then P slices). Used by the tests and by `cargo build --features fake` for the JS side.
pub struct FakeBackend {
    pub monitors: Vec<Output>,
    active: Option<usize>,
    key_next: bool,
    count: u64,
    pub bitrate: u32,
}

impl FakeBackend {
    pub fn new(monitors: Vec<Output>) -> Self {
        FakeBackend { monitors, active: None, key_next: true, count: 0, bitrate: 3000 }
    }

    /// Two monitors: 1920x1080 primary at 0,0 and 1280x1024 to its left (negative x), as on a typical desk.
    pub fn two_monitors() -> Self {
        Self::new(vec![
            Output { id: "0.0".into(), x: 0, y: 0, width: 1920, height: 1080, primary: true },
            Output { id: "0.1".into(), x: -1280, y: 0, width: 1280, height: 1024, primary: false },
        ])
    }
}

impl Backend for FakeBackend {
    fn outputs(&mut self) -> Result<Vec<Output>, BackendError> {
        Ok(self.monitors.clone())
    }
    fn start(&mut self, output_id: &str) -> Result<(), BackendError> {
        self.active = Some(self.monitors.iter().position(|o| o.id == output_id).ok_or(BackendError::NoSuchOutput)?);
        self.key_next = true;
        Ok(())
    }
    fn next_frame(&mut self, _timeout_ms: u32) -> Result<Option<Frame>, BackendError> {
        let o = self.monitors.get(self.active.ok_or(BackendError::Closed)?).ok_or(BackendError::NoSuchOutput)?;
        let key = std::mem::take(&mut self.key_next);
        self.count += 1;
        // Access-unit delimiter, then (SPS, PPS, IDR) or one P slice whose last byte tells the frame number.
        let mut data = vec![0, 0, 0, 1, 0x09, 0xf0];
        if key {
            data.extend_from_slice(&[0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 0xda]); // SPS: baseline, level 3.1
            data.extend_from_slice(&[0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80]); // PPS
            data.extend_from_slice(&[0, 0, 0, 1, 0x65, 0x88, 0x84, (self.count & 0xff) as u8]); // IDR slice
        } else {
            data.extend_from_slice(&[0, 0, 0, 1, 0x41, 0x9a, (self.count & 0xff) as u8]);
        }
        let codec = if key { annexb::codec_string(&data) } else { None };
        Ok(Some(Frame { data, key, codec, width: o.width, height: o.height }))
    }
    fn force_keyframe(&mut self) {
        self.key_next = true;
    }
    fn set_bitrate(&mut self, kbps: u32) {
        self.bitrate = kbps;
    }
    fn stop(&mut self) {
        self.active = None;
    }
}

/// The Windows backend's place: DXGI Desktop Duplication of one output and a Media Foundation / NVENC / AMF H.264
/// encoder. Not written yet: it needs the `windows` crate (not approved) and a real PC with a GPU to check, so for now
/// it answers "unsupported" and the app keeps JPEG (docs/REMOTE_CAPTURE.md, next step 2).
pub struct UnsupportedBackend;

impl Backend for UnsupportedBackend {
    fn outputs(&mut self) -> Result<Vec<Output>, BackendError> {
        Err(BackendError::Unsupported("the native backend for this platform is not built yet"))
    }
    fn start(&mut self, _: &str) -> Result<(), BackendError> {
        Err(BackendError::Unsupported("the native backend for this platform is not built yet"))
    }
    fn next_frame(&mut self, _: u32) -> Result<Option<Frame>, BackendError> {
        Err(BackendError::Closed)
    }
    fn force_keyframe(&mut self) {}
    fn set_bitrate(&mut self, _: u32) {}
    fn stop(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_frame_after_open_and_after_a_switch_is_a_keyframe_with_a_codec() {
        let mut s = Session::new(FakeBackend::two_monitors());
        s.open("0.0").unwrap();
        let f = s.next_frame(10).unwrap().unwrap();
        assert!(f.key && annexb::is_keyframe(&f.data));
        assert_eq!(f.codec.as_deref(), Some("avc1.42e01f"));
        assert_eq!((f.width, f.height), (1920, 1080));
        let p = s.next_frame(10).unwrap().unwrap();
        assert!(!p.key && p.codec.is_none() && !annexb::is_keyframe(&p.data));
        s.open("0.1").unwrap();
        let k = s.next_frame(10).unwrap().unwrap();
        assert!(k.key);
        assert_eq!((k.width, k.height), (1280, 1024));
        assert_eq!(s.current(), Some("0.1"));
    }

    #[test]
    fn opening_the_shown_monitor_only_forces_a_keyframe() {
        let mut s = Session::new(FakeBackend::two_monitors());
        s.open("0.0").unwrap();
        s.next_frame(10).unwrap();
        s.open("0.0").unwrap();
        assert!(s.next_frame(10).unwrap().unwrap().key);
    }

    #[test]
    fn a_gone_monitor_and_use_after_close_are_errors() {
        let mut s = Session::new(FakeBackend::two_monitors());
        assert_eq!(s.next_frame(10), Err(BackendError::Closed));
        assert_eq!(s.open("9.9"), Err(BackendError::NoSuchOutput));
        s.open("0.1").unwrap();
        s.close();
        s.close();
        assert_eq!(s.next_frame(10), Err(BackendError::Closed));
        assert_eq!(s.force_keyframe(), Err(BackendError::Closed));
    }

    #[test]
    fn bitrate_is_kept_in_range() {
        let mut s = Session::new(FakeBackend::two_monitors());
        s.set_bitrate(5);
        assert_eq!(s.backend.bitrate, 300);
        s.set_bitrate(10_000_000);
        assert_eq!(s.backend.bitrate, 20_000);
    }

    #[test]
    fn the_unsupported_backend_says_so() {
        let mut s = Session::new(UnsupportedBackend);
        assert!(matches!(s.outputs(), Err(BackendError::Unsupported(_))));
        assert!(matches!(s.open("0.0"), Err(BackendError::Unsupported(_))));
    }

    /// A backend whose capture breaks once (device removed, encoder stalled) until it is started again.
    struct Breaks {
        inner: FakeBackend,
        broken: bool,
        starts: u32,
    }

    impl Backend for Breaks {
        fn outputs(&mut self) -> Result<Vec<Output>, BackendError> {
            self.inner.outputs()
        }
        fn start(&mut self, id: &str) -> Result<(), BackendError> {
            self.starts += 1;
            self.broken = self.starts == 1;
            self.inner.start(id)
        }
        fn next_frame(&mut self, t: u32) -> Result<Option<Frame>, BackendError> {
            if self.broken {
                return Err(BackendError::Failed("device removed".into()));
            }
            self.inner.next_frame(t)
        }
        fn force_keyframe(&mut self) {
            self.inner.force_keyframe()
        }
        fn set_bitrate(&mut self, k: u32) {
            self.inner.set_bitrate(k)
        }
        fn stop(&mut self) {
            self.inner.stop()
        }
    }

    #[test]
    fn a_failed_capture_is_started_again_by_the_next_open() {
        let mut s = Session::new(Breaks { inner: FakeBackend::two_monitors(), broken: false, starts: 0 });
        s.open("0.0").unwrap();
        assert!(matches!(s.next_frame(10), Err(BackendError::Failed(_))));
        // native-live.ts opens the same monitor again after an error.
        s.open("0.0").unwrap();
        assert!(s.next_frame(10).unwrap().unwrap().key);
    }
}
