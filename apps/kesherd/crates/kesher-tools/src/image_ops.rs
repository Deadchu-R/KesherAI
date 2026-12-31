//! Basic picture operations (`image-ops.ts`): resize, header size, version metadata, the rectangle check, crop,
//! quarter turns and the inpainting mask, over [`crate::pictures`]. GIF is not decoded here. Nothing calls it yet.

use kesher_base::json::Value;

use crate::pictures::{self, Format, Picture, decode, encode_grey_png};

/// The longest side a resize may make.
pub const MAX_SIDE: u32 = 8192;

fn whole(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0
}

/// Written back in the format it was read in (JPEG at `sharp`'s default quality).
fn write_as(original: &[u8], picture: &Picture) -> Result<Vec<u8>, String> {
    let format = match original {
        [0xff, 0xd8, ..] => Format::Jpeg(80),
        [b'R', b'I', b'F', b'F', ..] => Format::Webp,
        _ => Format::Png,
    };
    Ok(picture.encode(format)?)
}

/// Resizes a picture. One side keeps the proportions; both stretch to that size unless `keep`.
pub fn resize_image(data: &[u8], width: Option<f64>, height: Option<f64>, keep: bool) -> Result<Vec<u8>, String> {
    let ok = |n: Option<f64>| n.is_none_or(|n| whole(n) && n >= 1.0 && n <= f64::from(MAX_SIDE));
    if !ok(width) || !ok(height) || (width.is_none() && height.is_none()) {
        return Err(format!("Give a width and/or height of 1 to {MAX_SIDE}."));
    }
    let picture = decode(data)?;
    let (w, h) = (f64::from(picture.width), f64::from(picture.height));
    let (width, height) = match (width, height) {
        (Some(width), Some(height)) if !keep => (width, height),
        _ => {
            let scale = width.map_or(f64::INFINITY, |n| n / w).min(height.map_or(f64::INFINITY, |n| n / h));
            ((w * scale).round().max(1.0), (h * scale).round().max(1.0))
        }
    };
    // `as` saturates: a side the proportions made huge is refused by the size limit.
    write_as(data, &picture.resize(width as u32, height as u32)?)
}

/// The pixel size of a PNG, GIF or JPEG read from its header (no decoding).
pub fn image_size(b: &[u8]) -> Option<(u32, u32)> {
    let be16 = |i: usize| Some(u32::from(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?)));
    if b.len() > 24 && b.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        let be32 = |i: usize| Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?));
        return Some((be32(16)?, be32(20)?));
    }
    if b.len() > 10 && b.starts_with(b"GIF") {
        let le16 = |i: usize| u32::from(u16::from_le_bytes([b[i], b[i + 1]]));
        return Some((le16(6), le16(8)));
    }
    if b.len() > 4 && b[0] == 0xff && b[1] == 0xd8 {
        // Walk the segments to a start-of-frame marker.
        let mut i = 2;
        while i + 9 < b.len() {
            if b[i] != 0xff {
                return None;
            }
            let m = b[i + 1];
            if (0xc0..=0xcf).contains(&m) && ![0xc4, 0xc8, 0xcc].contains(&m) {
                return Some((be16(i + 7)?, be16(i + 5)?));
            }
            i += 2 + be16(i + 2)? as usize;
        }
    }
    None
}

/// The metadata a saved new version carries.
pub fn version_meta(parent_id: &str, meta: Option<&Value>, op: &str) -> Value {
    let n = match meta.and_then(|m| m.get("version")) {
        Some(v @ Value::Num(_)) => v.as_f64().unwrap_or(1.0),
        _ => 1.0,
    };
    let prompt = meta.and_then(|m| m.get("prompt")).and_then(Value::as_str).map(|p| ("prompt".to_string(), Value::text(p)));
    let mut fields: Vec<(String, Value)> = prompt.into_iter().collect();
    fields.push(("parent".into(), Value::text(parent_id)));
    fields.push(("version".into(), Value::number(n + 1.0)));
    fields.push(("op".into(), Value::text(op)));
    Value::Obj(fields)
}

/// A rectangle in pixels of the picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PixelRect {
    /// Left.
    pub x: f64,
    /// Top.
    pub y: f64,
    /// At least 1.
    pub width: f64,
    /// At least 1.
    pub height: f64,
}

/// Checks a rectangle the model sent: whole numbers, at least 1 px, inside the picture when its size is known.
pub fn check_rect(r: &Value, size: Option<(u32, u32)>) -> Result<PixelRect, String> {
    let n = |key: &str| match r.get(key) {
        Some(v @ Value::Num(_)) => v.as_f64().filter(|&n| whole(n)).unwrap_or(f64::NAN),
        _ => f64::NAN,
    };
    let out = PixelRect { x: n("x"), y: n("y"), width: n("width"), height: n("height") };
    if !(out.x >= 0.0 && out.y >= 0.0 && out.width >= 1.0 && out.height >= 1.0) {
        return Err("Give x, y (from 0) and width, height (at least 1) as whole pixel numbers.".into());
    }
    let outside = |&(w, h): &(u32, u32)| out.x + out.width > f64::from(w) || out.y + out.height > f64::from(h);
    if let Some((w, h)) = size.filter(outside) {
        return Err(format!("The area goes outside the picture ({w} x {h})."));
    }
    Ok(out)
}

/// Crops a picture to a checked rectangle.
pub fn crop_image(data: &[u8], r: PixelRect) -> Result<Vec<u8>, String> {
    let cut = decode(data)?.crop(r.x as u32, r.y as u32, r.width as u32, r.height as u32)?;
    write_as(data, &cut)
}

/// Rotates a picture clockwise by 90, 180, 270 or -90 degrees.
pub fn rotate_image(data: &[u8], degrees: f64) -> Result<Vec<u8>, String> {
    if ![90.0, 180.0, 270.0, -90.0].contains(&degrees) {
        return Err("Rotate by 90, 180, 270 or -90 degrees.".into());
    }
    let quarters = ((degrees + 360.0) % 360.0 / 90.0) as u32;
    write_as(data, &decode(data)?.rotate(quarters)?)
}

/// A black picture with a white rectangle, as the inpainting mask: an 8-bit grey PNG.
pub fn rect_mask_png(width: u32, height: u32, r: PixelRect) -> Result<Vec<u8>, String> {
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || width > pictures::MAX_SIDE || height > pictures::MAX_SIDE || pixels > pictures::MAX_PIXELS {
        return Err("The picture is too big.".into());
    }
    let (w, h) = (width as usize, height as usize);
    let mut grey = vec![0u8; w * h];
    let (left, right) = ((r.x as usize).min(w), ((r.x + r.width) as usize).min(w));
    let (top, bottom) = ((r.y as usize).min(h), ((r.y + r.height) as usize).min(h));
    for row in grey.chunks_exact_mut(w).take(bottom).skip(top) {
        row[left..right.max(left)].fill(255);
    }
    Ok(encode_grey_png(width, height, &grey)?)
}
