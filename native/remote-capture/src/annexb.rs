//! H.264 Annex-B parsing: the byte stream hardware encoders write (`00 00 01` / `00 00 00 01` start codes).
//!
//! Used to cut the encoder's output into access units, mark keyframes (an IDR slice) so a phone that joins late or
//! fell behind waits for one, and build the WebCodecs codec string (`avc1.PPCCLL`) from the SPS.

/// NAL unit types used here (ITU-T H.264 table 7-1).
pub const NAL_IDR: u8 = 5;
pub const NAL_SPS: u8 = 7;
pub const NAL_PPS: u8 = 8;
pub const NAL_AUD: u8 = 9;

/// Splits an Annex-B buffer into NAL units (without their start codes). Bytes before the first start code are
/// ignored; empty units (two start codes in a row) are skipped.
pub fn split(buf: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= buf.len() {
        if buf[i] == 0 && buf[i + 1] == 0 && buf[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut out = Vec::with_capacity(starts.len());
    for (k, &s) in starts.iter().enumerate() {
        let mut end = if k + 1 < starts.len() { starts[k + 1] - 3 } else { buf.len() };
        // A 4-byte start code leaves one extra zero before the next unit.
        while end > s && k + 1 < starts.len() && buf[end - 1] == 0 {
            end -= 1;
        }
        if end > s {
            out.push(&buf[s..end]);
        }
    }
    out
}

/// The type of a NAL unit (its low 5 bits), or None for an empty one.
pub fn nal_type(nal: &[u8]) -> Option<u8> {
    nal.first().map(|b| b & 0x1f)
}

/// Whether an access unit holds an IDR slice (the phone can start decoding there).
pub fn is_keyframe(au: &[u8]) -> bool {
    split(au).iter().any(|n| nal_type(n) == Some(NAL_IDR))
}

/// The WebCodecs codec string from the SPS in an access unit, e.g. `avc1.42e01f`
/// (profile_idc, constraint flags, level_idc: the three bytes after the SPS header).
pub fn codec_string(au: &[u8]) -> Option<String> {
    let sps = split(au).into_iter().find(|n| nal_type(n) == Some(NAL_SPS))?;
    if sps.len() < 4 {
        return None;
    }
    Some(format!("avc1.{:02x}{:02x}{:02x}", sps[1], sps[2], sps[3]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const AU: &[u8] = &[
        0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 0xaa, // SPS, Constrained Baseline 3.1
        0, 0, 0, 1, 0x68, 0xce, // PPS
        0, 0, 1, 0x65, 0x88, 0x84, // IDR slice
    ];

    #[test]
    fn splits_both_start_code_lengths() {
        let units = split(AU);
        assert_eq!(units.len(), 3);
        assert_eq!(units.iter().map(|n| nal_type(n).unwrap()).collect::<Vec<_>>(), vec![NAL_SPS, NAL_PPS, NAL_IDR]);
        assert_eq!(units[1], &[0x68, 0xce]);
    }

    #[test]
    fn keyframes_and_codec() {
        assert!(is_keyframe(AU));
        assert!(!is_keyframe(&[0, 0, 1, 0x41, 0x9a]), "a P slice is not a keyframe");
        assert_eq!(codec_string(AU).as_deref(), Some("avc1.42e01f"));
        assert_eq!(codec_string(&[0, 0, 1, 0x41, 0x9a]), None);
    }

    #[test]
    fn junk_and_empty() {
        assert!(split(&[]).is_empty());
        assert!(split(&[1, 2, 3]).is_empty(), "no start code: nothing");
        assert_eq!(split(&[9, 0, 0, 1, 0, 0, 1, 0x41]).len(), 1, "empty unit skipped");
    }
}
