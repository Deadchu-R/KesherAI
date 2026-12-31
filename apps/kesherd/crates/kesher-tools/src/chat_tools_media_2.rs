//! ComfyUI chat tools and media helpers. External work is supplied by the caller.

/// Read the dimensions from a PNG header or a JPEG frame segment.
pub fn picture_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let be = |offset, count| {
        (offset..offset + count).fold(0, |value, i| {
            value * 256 + u32::from(bytes.get(i).copied().unwrap_or(0))
        })
    };
    if bytes.starts_with(b"\x89PNG") {
        return Some((be(16, 4), be(20, 4)));
    }
    if bytes.starts_with(b"\xff\xd8") {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                return None;
            }
            let marker = bytes[i + 1];
            if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
                return Some((be(i + 7, 2), be(i + 5, 2)));
            }
            i += 2 + be(i + 2, 2) as usize;
        }
    }
    None
}

/// Prefer XL, then 1.5, or the original ACE-Step if only it is ready.
pub fn pick_music_flow(mut ready: impl FnMut(&str) -> bool) -> &'static str {
    if ready("music-ace-step-15-xl") {
        return "music-ace-step-15-xl";
    }
    if !ready("music-ace-step-15") && ready("music-ace-step") {
        return "music-ace-step";
    }
    "music-ace-step-15"
}
