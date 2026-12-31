//! Small pictures of the design proposals for the Designs canvas (`design-thumbs.ts`): the top of the rendered PNG in
//! the artboard frame's shape, kept beside the PNG and remade when the PNG is newer. The WebP is lossless here, so
//! the quality number only records what the app asks of `sharp`. Nothing calls it yet.

use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::pictures::{Format, decode};

/// WebP quality of the thumbnails in the app.
pub const THUMB_QUALITY: u8 = 70;
/// The largest rendered PNG read into memory.
const MAX_PNG_BYTES: u64 = 64 * 1024 * 1024;

/// Which frame a thumbnail fills.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Frame {
    /// The desktop artboard.
    Desktop,
    /// The phone artboard.
    Phone,
}

impl Frame {
    /// `CANVAS_THUMB` of shared `design-canvas.ts`: width and height.
    pub fn size(self) -> (u32, u32) {
        match self {
            Frame::Desktop => (480, 300),
            Frame::Phone => (240, 492),
        }
    }
}

/// Covers the frame with the picture, keeping its top and the middle of its width.
pub fn make_design_thumb(png: &[u8], frame: Frame) -> Result<Vec<u8>, &'static str> {
    let picture = decode(png)?;
    let (width, height) = frame.size();
    let scale = (f64::from(width) / f64::from(picture.width)).max(f64::from(height) / f64::from(picture.height));
    // Cut first, then scale: the whole picture scaled up could be far larger than the thumbnail.
    let side = |target: u32, of: u32| ((f64::from(target) / scale).round() as u32).clamp(1, of);
    let (cut_w, cut_h) = (side(width, picture.width), side(height, picture.height));
    picture.crop((picture.width - cut_w).div_ceil(2), 0, cut_w, cut_h)?.resize(width, height)?.encode(Format::Webp)
}

fn read_capped(path: &Path) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(MAX_PNG_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_PNG_BYTES).then_some(bytes)
}

/// Writes through a temporary file, so a reader never sees half a picture.
fn write_atomic(file: &Path, data: &[u8]) -> std::io::Result<()> {
    static TURN: AtomicU64 = AtomicU64::new(0);
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(format!(".{}-{}.tmp", std::process::id(), TURN.fetch_add(1, Ordering::Relaxed)));
    let written = fs::write(&tmp, data).and_then(|()| fs::rename(&tmp, file));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// The thumbnail of `png`, kept at `thumb`: read when it is as new as the PNG, else made and saved. `None` when there
/// is no PNG or it cannot be read as a picture.
pub fn cached_design_thumb(png: &Path, thumb: &Path, frame: Frame) -> Option<Vec<u8>> {
    let changed = |path: &Path| fs::metadata(path).and_then(|m| m.modified()).ok();
    let source = changed(png)?;
    let kept = changed(thumb).filter(|&kept| kept >= source).and_then(|_| read_capped(thumb));
    if let Some(bytes) = kept.filter(|b| !b.is_empty()) {
        return Some(bytes);
    }
    let made = make_design_thumb(&read_capped(png)?, frame).ok()?;
    // Keeping it is a nicety: a failed write still answers with the picture just made.
    let _ = write_atomic(thumb, &made);
    Some(made)
}
