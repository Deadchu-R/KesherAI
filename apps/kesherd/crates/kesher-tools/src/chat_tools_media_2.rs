//! ComfyUI chat tools and media helpers.

/// Read the dimensions from a PNG or JPEG header without decoding the image.
pub fn picture_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let be = |offset, count| {
        (0..count).fold(0u32, |value, index| {
            value * 256 + u32::from(bytes.get(offset + index).copied().unwrap_or(0))
        })
    };
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        return Some((be(16, 4), be(20, 4)));
    }
    if bytes.starts_with(&[0xff, 0xd8]) {
        let mut offset = 2;
        while offset + 9 < bytes.len() {
            if bytes[offset] != 0xff {
                return None;
            }
            let marker = bytes[offset + 1];
            if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
                return Some((be(offset + 7, 2), be(offset + 5, 2)));
            }
            offset += 2 + be(offset + 2, 2) as usize;
        }
    }
    None
}

/// Prefer XL, falling back to the older model only when it is already ready.
pub fn pick_music_flow(mut ready: impl FnMut(&str) -> bool) -> &'static str {
    if ready("music-ace-step-15-xl") {
        return "music-ace-step-15-xl";
    }
    if !ready("music-ace-step-15") && ready("music-ace-step") {
        return "music-ace-step";
    }
    "music-ace-step-15"
}
