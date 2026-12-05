//! Which capture and encoder to use on this machine. Hardware first; when nothing fits, the JS side keeps the
//! JPEG pictures from Electron's capture (always there), so this never has to succeed.

/// A capture API.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Capture {
    /// Windows 8+: DXGI Desktop Duplication, one output per monitor.
    Dxgi,
    /// macOS 12.3+: ScreenCaptureKit, one SCDisplay per monitor.
    ScreenCaptureKit,
    /// Linux Wayland/X11 through xdg-desktop-portal + PipeWire (needs the user's one-time portal consent).
    PipeWire,
}

/// A hardware H.264 encoder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoder {
    Nvenc,
    Amf,
    QuickSync,
    /// Windows' Media Foundation H.264 MFT (hardware where the driver offers it).
    MediaFoundation,
    VideoToolbox,
    VaApi,
}

/// What the machine has, as the platform probe found it.
#[derive(Clone, Debug, Default)]
pub struct Machine {
    /// `win32`, `darwin` or `linux` (Node's `process.platform`).
    pub platform: String,
    /// GPU vendor ids found (0x10de NVIDIA, 0x1002 AMD, 0x8086 Intel, 0x106b Apple).
    pub gpu_vendors: Vec<u16>,
    /// Encoders the probe opened successfully (a vendor without a working driver is not enough).
    pub encoders_ok: Vec<Encoder>,
    /// Linux: a Wayland session with the screencast portal.
    pub has_portal: bool,
}

/// The choice, or why there is none (shown to the owner as the reason JPEG is used).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Choice {
    Native { capture: Capture, encoder: Encoder },
    None { reason: &'static str },
}

/// Picks the capture API and encoder: the platform's capture, then the first working encoder in the order that is
/// lowest latency on that platform (NVENC and AMF before Quick Sync; Media Foundation last on Windows).
pub fn choose(m: &Machine) -> Choice {
    let (capture, order): (Capture, &[Encoder]) = match m.platform.as_str() {
        "win32" => (Capture::Dxgi, &[Encoder::Nvenc, Encoder::Amf, Encoder::QuickSync, Encoder::MediaFoundation]),
        "darwin" => (Capture::ScreenCaptureKit, &[Encoder::VideoToolbox]),
        "linux" => {
            if !m.has_portal {
                return Choice::None { reason: "no screencast portal (X11 without PipeWire)" };
            }
            (Capture::PipeWire, &[Encoder::Nvenc, Encoder::VaApi])
        }
        _ => return Choice::None { reason: "platform not supported" },
    };
    match order.iter().find(|e| m.encoders_ok.contains(e)) {
        Some(&encoder) => Choice::Native { capture, encoder },
        None => Choice::None { reason: "no working hardware H.264 encoder" },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine(p: &str, ok: &[Encoder], portal: bool) -> Machine {
        Machine { platform: p.into(), gpu_vendors: vec![], encoders_ok: ok.to_vec(), has_portal: portal }
    }

    #[test]
    fn windows_prefers_nvenc_then_falls_back() {
        assert_eq!(choose(&machine("win32", &[Encoder::MediaFoundation, Encoder::Nvenc], false)), Choice::Native { capture: Capture::Dxgi, encoder: Encoder::Nvenc });
        assert_eq!(choose(&machine("win32", &[Encoder::MediaFoundation], false)), Choice::Native { capture: Capture::Dxgi, encoder: Encoder::MediaFoundation });
        assert!(matches!(choose(&machine("win32", &[], false)), Choice::None { .. }));
    }

    #[test]
    fn mac_and_linux() {
        assert_eq!(choose(&machine("darwin", &[Encoder::VideoToolbox], false)), Choice::Native { capture: Capture::ScreenCaptureKit, encoder: Encoder::VideoToolbox });
        assert_eq!(choose(&machine("linux", &[Encoder::VaApi], false)), Choice::None { reason: "no screencast portal (X11 without PipeWire)" });
        assert_eq!(choose(&machine("linux", &[Encoder::VaApi], true)), Choice::Native { capture: Capture::PipeWire, encoder: Encoder::VaApi });
        assert!(matches!(choose(&machine("freebsd", &[], true)), Choice::None { .. }));
    }
}
