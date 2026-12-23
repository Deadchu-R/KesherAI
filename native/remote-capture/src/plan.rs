//! Small pure decisions the Windows backend (node/src/win.rs) makes, kept here so `cargo test` checks them on any
//! machine: the encoded picture size, the monitor id format, the rotation fix for portrait monitors, and putting the
//! SPS/PPS in front of a keyframe that came without them.

use crate::annexb;

/// The largest side a hardware H.264 encoder takes (NVENC, AMF and Quick Sync all stop at 4096).
pub const MAX_SIDE: u32 = 4096;

/// The size to encode a `width` x `height` monitor at: scaled down (keeping its shape) until both sides fit in
/// `max_side`, then rounded down to even numbers (NV12 and H.264 need even sizes). Never below 2 x 2.
pub fn encode_size(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let (w, h) = (width.max(2) as u64, height.max(2) as u64);
    let longest = w.max(h);
    let (w, h) = if longest > max_side as u64 { (w * max_side as u64 / longest, h * max_side as u64 / longest) } else { (w, h) };
    (((w as u32) & !1).max(2), ((h as u32) & !1).max(2))
}

/// The backend's id for a monitor: adapter index and output index, e.g. `0.1`.
pub fn output_id(adapter: u32, output: u32) -> String {
    format!("{adapter}.{output}")
}

/// Reads an id made by [`output_id`]; None for anything else (ids come from JS, so they are checked).
pub fn parse_output_id(id: &str) -> Option<(u32, u32)> {
    let (a, o) = id.split_once('.')?;
    if a.is_empty() || o.is_empty() || a.len() > 3 || o.len() > 3 {
        return None;
    }
    Some((a.parse().ok()?, o.parse().ok()?))
}

/// How a monitor is turned in Windows' display settings (DXGI_MODE_ROTATION without the "unspecified" value).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    None,
    Quarter,
    Half,
    ThreeQuarters,
}

impl Turn {
    /// From DXGI_MODE_ROTATION's number (1 identity, 2 = 90, 3 = 180, 4 = 270; 0 "unspecified" counts as none).
    pub fn from_dxgi(v: i32) -> Turn {
        match v {
            2 => Turn::Quarter,
            3 => Turn::Half,
            4 => Turn::ThreeQuarters,
            _ => Turn::None,
        }
    }

    /// The D3D11 video processor rotation (D3D11_VIDEO_PROCESSOR_ROTATION: 0 identity, 1 = 90, 2 = 180, 3 = 270)
    /// that turns the duplicated picture, which DXGI always gives unrotated, upright again.
    pub fn processor_rotation(self) -> i32 {
        match self {
            Turn::None => 0,
            Turn::Quarter => 1,
            Turn::Half => 2,
            Turn::ThreeQuarters => 3,
        }
    }

    /// Whether width and height swap between the duplicated texture and the desktop.
    pub fn swaps_sides(self) -> bool {
        matches!(self, Turn::Quarter | Turn::ThreeQuarters)
    }
}

/// A keyframe as the phone needs it: when the encoder's IDR access unit has no SPS (some Media Foundation encoders
/// keep it only in the media type's sequence header), the saved `header` (SPS + PPS in Annex-B) goes in front, or
/// right after the access-unit delimiter, which must stay first (H.264 7.4.1.2.3). Other units come back unchanged.
pub fn with_parameter_sets(au: Vec<u8>, header: &[u8]) -> Vec<u8> {
    if header.is_empty() || !annexb::is_keyframe(&au) || annexb::split(&au).iter().any(|n| annexb::nal_type(n) == Some(annexb::NAL_SPS)) {
        return au;
    }
    let delimiter_end = match annexb::split(&au).first() {
        Some(n) if annexb::nal_type(n) == Some(annexb::NAL_AUD) => n.as_ptr() as usize - au.as_ptr() as usize + n.len(),
        _ => 0,
    };
    let mut out = Vec::with_capacity(header.len() + au.len());
    out.extend_from_slice(&au[..delimiter_end]);
    out.extend_from_slice(header);
    out.extend_from_slice(&au[delimiter_end..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_size_is_even_and_fits_the_encoder() {
        assert_eq!(encode_size(1920, 1080, MAX_SIDE), (1920, 1080));
        assert_eq!(encode_size(1366, 767, MAX_SIDE), (1366, 766));
        assert_eq!(encode_size(5120, 1440, MAX_SIDE), (4096, 1152));
        assert_eq!(encode_size(1440, 2560, 2048), (1152, 2048));
        assert_eq!(encode_size(0, 1, MAX_SIDE), (2, 2));
    }

    #[test]
    fn output_ids_round_trip_and_bad_ones_are_refused() {
        assert_eq!(parse_output_id(&output_id(0, 1)), Some((0, 1)));
        assert_eq!(parse_output_id("12.3"), Some((12, 3)));
        for bad in ["", "0", "0.", ".1", "a.b", "1.2.3", "-1.0", "1000.0", "0.1 "] {
            assert_eq!(parse_output_id(bad), None, "{bad}");
        }
    }

    #[test]
    fn rotation_turns_portrait_monitors_upright() {
        assert_eq!(Turn::from_dxgi(1), Turn::None);
        assert_eq!(Turn::from_dxgi(0), Turn::None);
        assert_eq!(Turn::from_dxgi(2).processor_rotation(), 1);
        assert_eq!(Turn::from_dxgi(4).processor_rotation(), 3);
        assert!(Turn::from_dxgi(2).swaps_sides() && !Turn::from_dxgi(3).swaps_sides());
    }

    #[test]
    fn a_keyframe_without_sps_gets_the_saved_header() {
        let header = [0, 0, 0, 1, 0x67, 0x4d, 0x40, 0x28, 0, 0, 0, 1, 0x68, 0xee];
        let idr = vec![0, 0, 0, 1, 0x65, 0x88];
        let fixed = with_parameter_sets(idr.clone(), &header);
        assert_eq!(fixed.len(), header.len() + idr.len());
        assert_eq!(annexb::codec_string(&fixed).as_deref(), Some("avc1.4d4028"));
        // Already has an SPS, a P frame, or nothing saved: unchanged.
        assert_eq!(with_parameter_sets(fixed.clone(), &header), fixed);
        let p = vec![0, 0, 0, 1, 0x41, 0x9a];
        assert_eq!(with_parameter_sets(p.clone(), &header), p);
        assert_eq!(with_parameter_sets(idr.clone(), &[]), idr);
    }

    #[test]
    fn the_saved_header_goes_after_the_access_unit_delimiter() {
        let header = [0, 0, 0, 1, 0x67, 0x4d, 0x40, 0x28, 0, 0, 0, 1, 0x68, 0xee];
        let au = vec![0, 0, 0, 1, 0x09, 0x10, 0, 0, 1, 0x65, 0x88];
        let fixed = with_parameter_sets(au, &header);
        let types: Vec<u8> = annexb::split(&fixed).iter().filter_map(|n| annexb::nal_type(n)).collect();
        assert_eq!(types, [9, annexb::NAL_SPS, annexb::NAL_PPS, annexb::NAL_IDR]);
    }
}
