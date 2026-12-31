//! Just enough PNG reading to tell whether two design-doc shots really differ. Chromium does not draw some things
//! (gradient icons, anti-aliased lines) to exactly the same pixels every time, so the render compares pictures with a
//! tolerance instead of by their bytes: a real change (text, a button, a layout move) changes pixels a lot.
//! Reads 8-bit, non-interlaced grey/RGB/RGBA PNGs, which is what Playwright writes.
//!
//! The port of `packages/core/src/design-png.ts`. The zlib stream is inflated with `kesher_core::gzip::inflate`
//! (the same DEFLATE reader the other ports use), skipping the two zlib header bytes and the four check bytes,
//! which the TypeScript's `inflateSync` also ignores. The pixel unfiltering is the TypeScript's, byte for byte.

/// A decoded picture: width, height, channels per pixel and the raw pixel bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pixels {
    pub w: u32,
    pub h: u32,
    pub ch: u32,
    pub data: Vec<u8>,
}

/// The most a picture may unpack to; far above any screenshot.
const MAX_RAW_BYTES: usize = 512 << 20;

fn be32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// Decodes a PNG.
///
/// # Errors
/// For PNGs this reader does not handle (palette, 16-bit, interlaced) or broken ones.
pub fn decode_png(png: &[u8]) -> Result<Pixels, String> {
    if png.len() < 4 {
        return Err("Attempt to access memory outside buffer bounds".into());
    }
    if be32(png, 0) != Some(0x8950_4e47) {
        return Err("not a PNG".into());
    }
    let (mut off, mut w, mut h, mut ch) = (8usize, 0u32, 0u32, 0u32);
    let mut idat: Vec<u8> = Vec::new();
    while off < png.len() {
        let len = be32(png, off).ok_or("Attempt to access memory outside buffer bounds")? as usize;
        // Node's subarray clamps to the buffer end instead of throwing.
        let rest = png.get(off + 4..).unwrap_or(&[]);
        let kind = &rest[..rest.len().min(4)];
        let rest = png.get(off + 8..).unwrap_or(&[]);
        let body = &rest[..rest.len().min(len)];
        if kind == b"IHDR" {
            w = be32(body, 0).ok_or("Attempt to access memory outside buffer bounds")?;
            h = be32(body, 4).ok_or("Attempt to access memory outside buffer bounds")?;
            let depth = *body.get(8).ok_or("PNG kind not supported")?;
            let color = *body.get(9).ok_or("PNG kind not supported")?;
            let interlace = body.get(12).copied().unwrap_or(0);
            ch = match color {
                0 => 1,
                2 => 3,
                4 => 2,
                6 => 4,
                _ => 0,
            };
            if depth != 8 || ch == 0 || interlace != 0 {
                return Err("PNG kind not supported".into());
            }
        } else if kind == b"IDAT" {
            idat.extend_from_slice(body);
        } else if kind == b"IEND" {
            break;
        }
        off += 12 + len;
    }
    let raw = kesher_core::gzip::inflate(idat.get(2..).ok_or("unexpected end of file")?, MAX_RAW_BYTES)
        .ok_or("unexpected end of file")?
        .0;
    let stride = (w as usize).checked_mul(ch as usize).ok_or("Attempt to access memory outside buffer bounds")?;
    // Checked before the buffer is made: a header may claim any size, and every row needs its bytes anyway.
    let need = stride.checked_add(1).and_then(|row| row.checked_mul(h as usize));
    if need.is_none_or(|need| need > raw.len()) {
        return Err("Attempt to access memory outside buffer bounds".into());
    }
    let mut data = vec![0u8; stride * h as usize];
    for y in 0..h as usize {
        let f = *raw.get(y * (stride + 1)).ok_or("Attempt to access memory outside buffer bounds")?;
        let src = y * (stride + 1) + 1;
        let row = y * stride;
        for x in 0..stride {
            let a = if x >= ch as usize { i32::from(data[row + x - ch as usize]) } else { 0 };
            let b = if y > 0 { i32::from(data[row - stride + x]) } else { 0 };
            let c = if x >= ch as usize && y > 0 { i32::from(data[row - stride + x - ch as usize]) } else { 0 };
            let v = *raw.get(src + x).ok_or("Attempt to access memory outside buffer bounds")?;
            let p = match f {
                0 => 0,
                1 => a,
                2 => b,
                3 => (a + b) >> 1,
                _ => {
                    let e = a + b - c;
                    let (pa, pb, pc) = ((e - a).abs(), (e - b).abs(), (e - c).abs());
                    if pa <= pb && pa <= pc {
                        a
                    } else if pb <= pc {
                        b
                    } else {
                        c
                    }
                }
            };
            data[row + x] = (i32::from(v) + p) as u8;
        }
    }
    Ok(Pixels { w, h, ch, data })
}

/// Whether two shots look different: another size, or any pixel off by more than the tolerance in a channel.
///
/// `tolerance` is how far a channel may be off (0-255) and still count as the same; 48 by default.
/// Returns true when they differ (also when either cannot be read).
pub fn shots_differ(a: &[u8], b: &[u8], tolerance: u32) -> bool {
    if a == b {
        return false;
    }
    let (p, q) = match (decode_png(a), decode_png(b)) {
        (Ok(p), Ok(q)) => (p, q),
        _ => return true,
    };
    if p.w != q.w || p.h != q.h || p.ch != q.ch {
        return true;
    }
    p.data.iter().zip(&q.data).any(|(x, y)| x.abs_diff(*y) as u32 > tolerance)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_header_claiming_a_huge_picture_is_an_error() {
        let mut png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
        png.extend([0xff; 8]);
        png.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
        png.extend(b"\x00\x00\x00\x02IDAT\x78\x9c\x00\x00\x00\x00");
        assert!(decode_png(&png).is_err());
    }
}
