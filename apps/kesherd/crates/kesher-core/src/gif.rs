//! Decode Chromium-style PNG frames and encode an endlessly looping GIF.

use crate::gzip::inflate;
use std::collections::HashMap;

/// Row-major pixels with four bytes (RGBA) per pixel.
#[derive(Clone)]
pub struct Rgba {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

/// A frame can borrow decoded pixels or load them on demand.
pub enum FrameImage<'a> {
    Pixels(&'a Rgba),
    Lazy(&'a dyn Fn() -> Rgba),
}

/// An image and its display time in milliseconds.
pub struct Frame<'a> {
    pub image: FrameImage<'a>,
    pub delay_ms: f64,
}

impl FrameImage<'_> {
    fn load(&self) -> std::borrow::Cow<'_, Rgba> {
        match self {
            Self::Pixels(image) => std::borrow::Cow::Borrowed(*image),
            Self::Lazy(load) => std::borrow::Cow::Owned(load()),
        }
    }
}

fn be32(bytes: &[u8]) -> usize {
    u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize
}

fn unzlib(data: &[u8]) -> Result<Vec<u8>, &'static str> {
    let [cmf, flg, ..] = *data else {
        return Err("invalid zlib data");
    };
    if cmf & 15 != 8 || cmf >> 4 > 7 || u16::from_be_bytes([cmf, flg]) % 31 != 0 {
        return Err("invalid zlib data");
    }
    if flg & 32 != 0 {
        return Err("invalid zlib data: need dictionary");
    }
    // Like the TypeScript decoder, skip the Adler-32 trailer without validating it.
    let payload = data.get(2..data.len().saturating_sub(4)).unwrap_or_default();
    if payload.is_empty() {
        return Ok(Vec::new());
    }
    if payload[0] & 6 == 6 {
        return Err("invalid block type");
    }
    // A DEFLATE symbol emits at most 258 bytes and consumes at least one bit.
    inflate(payload, payload.len().saturating_mul(8 * 258))
        .map(|(raw, _)| raw)
        .ok_or("unexpected EOF")
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = i32::from(a) + i32::from(b) - i32::from(c);
    let (pa, pb, pc) = (p.abs_diff(a.into()), p.abs_diff(b.into()), p.abs_diff(c.into()));
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Read an 8-bit RGB or RGBA PNG without interlacing.
pub fn decode_png(png: &[u8]) -> Result<Rgba, &'static str> {
    if png.len() < 33 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Not a PNG.");
    }
    let (mut width, mut height, mut bpp) = (0, 0, 3);
    let mut compressed = Vec::new();
    let mut at = 8;
    while png.len() - at >= 8 {
        let len = be32(&png[at..]);
        let start = at + 8;
        let end = start.saturating_add(len);
        let body = &png[start..end.min(png.len())];
        match &png[at + 4..start] {
            b"IHDR" => {
                let dimensions = png.get(start..start.saturating_add(8)).ok_or("Offset is outside the bounds of the DataView")?;
                width = be32(dimensions);
                height = be32(&dimensions[4..]);
                bpp = match body.get(8..13) {
                    Some([8, 2, _, _, 0]) => 3,
                    Some([8, 6, _, _, 0]) => 4,
                    _ => return Err("Only 8-bit RGB or RGBA PNGs without interlacing."),
                };
            }
            b"IDAT" => compressed.extend_from_slice(body),
            b"IEND" => break,
            _ => {}
        }
        at = end.saturating_add(4).min(png.len());
    }
    if width == 0 || height == 0 {
        return Err("The PNG has no size.");
    }

    let raw = unzlib(&compressed)?;
    let stride = width.saturating_mul(bpp);
    let row_bytes = stride.saturating_add(1);
    if raw.len() / row_bytes < height {
        return Err("The PNG is cut short.");
    }
    let mut pixels = vec![0; height * stride];
    for (y, input) in raw.chunks_exact(row_bytes).take(height).enumerate() {
        let row = y * stride;
        for x in 0..stride {
            let a = if x >= bpp { pixels[row + x - bpp] } else { 0 };
            let b = if y > 0 { pixels[row - stride + x] } else { 0 };
            let c = if y > 0 && x >= bpp { pixels[row - stride + x - bpp] } else { 0 };
            let predictor = match input[0] {
                1 => a,
                2 => b,
                3 => ((u16::from(a) + u16::from(b)) / 2) as u8,
                4 => paeth(a, b, c),
                _ => 0,
            };
            pixels[row + x] = input[x + 1].wrapping_add(predictor);
        }
    }
    if bpp == 3 {
        pixels = pixels.as_chunks::<3>().0.iter().flat_map(|&[r, g, b]| [r, g, b, 255]).collect();
    }
    Ok(Rgba { width, height, data: pixels })
}

const BAYER: [u8; 16] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const LR: u8 = 6;
const LG: u8 = 7;
const LB: u8 = 6;

fn palette_index(rgb: &[u8], x: usize, y: usize) -> u8 {
    let d = (f64::from(BAYER[(y & 3) * 4 + (x & 3)]) - 7.5) / 16.0;
    let q = |v: u8, levels: u8| {
        ((f64::from(v) / 255.0) * f64::from(levels - 1) + d).round().clamp(0.0, f64::from(levels - 1)) as u8
    };
    q(rgb[0], LR) * LG * LB + q(rgb[1], LG) * LB + q(rgb[2], LB)
}

fn write_lzw(out: &mut Vec<u8>, indexes: &[u8]) {
    const CLEAR: u32 = 256;
    const END: u32 = 257;
    let mut packed = Vec::new();
    let (mut cur, mut bits) = (0u32, 0);
    let mut put = |code, size| {
        cur |= code << bits;
        bits += size;
        while bits >= 8 {
            packed.push(cur as u8);
            cur >>= 8;
            bits -= 8;
        }
    };
    let mut dict = HashMap::new();
    let (mut size, mut next) = (9, END + 1);
    put(CLEAR, size);
    let mut prefix = u32::from(*indexes.first().unwrap_or(&0));
    for &index in indexes.iter().skip(1) {
        let key = (prefix << 8) | u32::from(index);
        if let Some(&hit) = dict.get(&key) {
            prefix = hit;
            continue;
        }
        put(prefix, size);
        if next < 4096 {
            dict.insert(key, next);
            next += 1;
            // The decoder widens one code later than the encoder adds it.
            if next > 1 << size && size < 12 {
                size += 1;
            }
        } else {
            put(CLEAR, size);
            dict.clear();
            (size, next) = (9, END + 1);
        }
        prefix = u32::from(index);
    }
    put(prefix, size);
    put(END, size);
    if bits > 0 {
        packed.push(cur as u8);
    }
    out.push(8);
    for block in packed.chunks(255) {
        out.push(block.len() as u8);
        out.extend_from_slice(block);
    }
    out.push(0);
}

fn map_frame(indexes: &mut [u8], width: usize, height: usize, image: &Rgba) {
    let fit = (width as f64 / image.width as f64).min(height as f64 / image.height as f64);
    if width == 0 || height == 0 || (image.width == 0 && image.height == 0) {
        indexes.fill(0);
        return;
    }
    let fw = ((image.width as f64 * fit).round() as usize).clamp(1, width);
    let fh = ((image.height as f64 * fit).round() as usize).clamp(1, height);
    let ox = (width - fw) / 2;
    let oy = (height - fh) / 2;
    indexes.fill(palette_index(&[255; 3], 0, 0));
    for fy in 0..fh {
        let y = oy + fy;
        let sy = (fy as f64 * image.height as f64 / fh as f64) as usize;
        for fx in 0..fw {
            let x = ox + fx;
            let sx = (fx as f64 * image.width as f64 / fw as f64) as usize;
            let p = (sy * image.width + sx) * 4;
            indexes[y * width + x] = image.data.get(p..p + 3).map_or(0, |rgb| palette_index(rgb, x, y));
        }
    }
}

fn write_u16(out: &mut Vec<u8>, number: usize) {
    out.extend_from_slice(&(number as u16).to_le_bytes());
}

/// Encode frames on a canvas sized from the last image, with a default maximum width of 640.
pub fn encode_gif(frames: &[Frame<'_>], max_width: Option<f64>) -> Result<Vec<u8>, &'static str> {
    let (last, earlier) = frames.split_last().ok_or("No frames to make a GIF from.")?;
    let shape = last.image.load();
    let scale = max_width.unwrap_or(640.0) / shape.width as f64;
    let k = if scale > 1.0 { 1.0 } else { scale };
    let dimension = |n: usize| {
        let rounded = (n as f64 * k).round();
        if rounded < 1.0 { 1 } else { rounded as usize }
    };
    let (width, height) = (dimension(shape.width), dimension(shape.height));
    let area = width.checked_mul(height).ok_or("Invalid typed array length")?;
    let mut indexes = Vec::new();
    indexes.try_reserve_exact(area).map_err(|_| "Invalid typed array length")?;
    indexes.resize(area, 0);

    let mut out = b"GIF89a".to_vec();
    write_u16(&mut out, width);
    write_u16(&mut out, height);
    out.extend_from_slice(&[0xf7, 0, 0]);
    for r in 0..LR {
        for g in 0..LG {
            for b in 0..LB {
                let channel = |v: u8, levels: u8| (f64::from(v) * 255.0 / f64::from(levels - 1)).round() as u8;
                out.extend_from_slice(&[channel(r, LR), channel(g, LG), channel(b, LB)]);
            }
        }
    }
    out.extend_from_slice(&[0; 12]);
    out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01\0\0\0");
    let mut write_frame = |image: &Rgba, delay_ms: f64| {
        map_frame(&mut indexes, width, height, image);
        let delay = (delay_ms / 10.0).round().clamp(2.0, 65535.0) as usize;
        out.extend_from_slice(&[0x21, 0xf9, 4, 0]);
        write_u16(&mut out, delay);
        out.extend_from_slice(&[0, 0, 0x2c, 0, 0, 0, 0]);
        write_u16(&mut out, width);
        write_u16(&mut out, height);
        out.push(0);
        write_lzw(&mut out, &indexes);
    };
    for frame in earlier {
        write_frame(&frame.image.load(), frame.delay_ms);
    }
    write_frame(&shape, last.delay_ms);
    out.push(0x3b);
    Ok(out)
}
