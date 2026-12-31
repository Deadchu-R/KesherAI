//! The picture work the design and image tools share, in place of `sharp`: decode, encode and downscale, over `image`
//! and `fast_image_resize`. No other module names those two. Pictures are 8-bit RGBA in memory. A picture from
//! outside is refused by its header before any pixel is decoded. WebP is written lossless only.

use std::io::Cursor;

use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{PixelType, Resizer};
use image::codecs::{jpeg::JpegEncoder, png::PngEncoder, webp::WebPEncoder};
use image::{ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, Limits};

/// The longest side read or made, and the most pixels (an 8192 × 8192 texture).
pub const MAX_SIDE: u32 = 16_384;
pub const MAX_PIXELS: u64 = 8192 * 8192;

const UNREADABLE: &str = "This is not a PNG, JPEG or WebP picture that can be read.";
const TOO_BIG: &str = "The picture is too big.";
const UNWRITABLE: &str = "The picture could not be written.";
const OUTSIDE: &str = "The area goes outside the picture.";

/// The formats written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Png,
    /// With a quality of 1 to 100. Transparency is laid over black.
    Jpeg(u8),
    /// Lossless.
    Webp,
}

/// An 8-bit grey PNG of `width × height` bytes, row by row.
pub fn encode_grey_png(width: u32, height: u32, grey: &[u8]) -> Result<Vec<u8>, &'static str> {
    if room(width, height)? / 4 != grey.len() {
        return Err(UNWRITABLE);
    }
    let mut out = Vec::new();
    PngEncoder::new(&mut out).write_image(grey, width, height, ExtendedColorType::L8).map_err(|_| UNWRITABLE)?;
    Ok(out)
}

/// A decoded picture: `rgba` holds `width × height × 4` bytes, row by row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// The bytes of a `width × height` RGBA picture, when it is within the limits.
fn room(width: u32, height: u32) -> Result<usize, &'static str> {
    let pixels = u64::from(width) * u64::from(height);
    if width == 0 || height == 0 {
        return Err("The picture has no size.");
    }
    if width > MAX_SIDE || height > MAX_SIDE || pixels > MAX_PIXELS {
        return Err(TOO_BIG);
    }
    Ok(pixels as usize * 4)
}

fn reader(bytes: &[u8]) -> Result<ImageReader<Cursor<&[u8]>>, &'static str> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| UNREADABLE)?;
    match reader.format() {
        Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP) => Ok(reader),
        _ => Err(UNREADABLE),
    }
}

/// A picture's width and height, from its header alone.
pub fn size(bytes: &[u8]) -> Result<(u32, u32), &'static str> {
    reader(bytes)?.into_dimensions().map_err(|_| UNREADABLE)
}

/// Reads a PNG, JPEG or WebP (its first frame).
pub fn decode(bytes: &[u8]) -> Result<Picture, &'static str> {
    let (width, height) = size(bytes)?;
    room(width, height)?;
    let mut reader = reader(bytes)?;
    let mut limits = Limits::default();
    (limits.max_image_width, limits.max_image_height) = (Some(width), Some(height));
    reader.limits(limits);
    let rgba = reader.decode().map_err(|_| UNREADABLE)?.into_rgba8().into_raw();
    Ok(Picture { width, height, rgba })
}

impl Picture {
    /// The picture scaled to exactly `width × height` (Lanczos, with transparency weighed in).
    pub fn resize(&self, width: u32, height: u32) -> Result<Picture, &'static str> {
        let bytes = room(width, height)?;
        let source = ImageRef::new(self.width, self.height, &self.rgba, PixelType::U8x4).map_err(|_| UNREADABLE)?;
        let mut target = Image::from_vec_u8(width, height, vec![0; bytes], PixelType::U8x4).map_err(|_| TOO_BIG)?;
        Resizer::new().resize(&source, &mut target, None).map_err(|_| UNREADABLE)?;
        Ok(Picture { width, height, rgba: target.into_vec() })
    }

    /// The `width × height` part whose top left corner is at `x, y`; refused when it leaves the picture.
    pub fn crop(&self, x: u32, y: u32, width: u32, height: u32) -> Result<Picture, &'static str> {
        let inside = |at: u32, side: u32, of: u32| at.checked_add(side).is_some_and(|end| end <= of);
        if !inside(x, width, self.width) || !inside(y, height, self.height) || room(self.width, self.height)? != self.rgba.len() {
            return Err(OUTSIDE);
        }
        room(width, height)?;
        let rows = self.rgba.chunks_exact(self.width as usize * 4).skip(y as usize).take(height as usize);
        let rgba = rows.flat_map(|row| &row[x as usize * 4..(x + width) as usize * 4]).copied().collect();
        Ok(Picture { width, height, rgba })
    }

    /// The picture turned clockwise by `quarters` quarter turns.
    pub fn rotate(&self, quarters: u32) -> Result<Picture, &'static str> {
        if room(self.width, self.height)? != self.rgba.len() {
            return Err(UNWRITABLE);
        }
        let (w, h) = (self.width as usize, self.height as usize);
        let turns = quarters % 4;
        let (width, height) = if turns % 2 == 1 { (self.height, self.width) } else { (self.width, self.height) };
        let mut rgba = Vec::with_capacity(self.rgba.len());
        for y in 0..height as usize {
            for x in 0..width as usize {
                let (from_x, from_y) = match turns {
                    1 => (y, h - 1 - x),
                    2 => (w - 1 - x, h - 1 - y),
                    3 => (w - 1 - y, x),
                    _ => (x, y),
                };
                let at = (from_y * w + from_x) * 4;
                rgba.extend_from_slice(&self.rgba[at..at + 4]);
            }
        }
        Ok(Picture { width, height, rgba })
    }

    /// The picture as a file of the format.
    pub fn encode(&self, format: Format) -> Result<Vec<u8>, &'static str> {
        if room(self.width, self.height)? != self.rgba.len() {
            return Err(UNWRITABLE);
        }
        let (mut out, width, height, rgba) = (Vec::new(), self.width, self.height, ExtendedColorType::Rgba8);
        match format {
            Format::Png => PngEncoder::new(&mut out).write_image(&self.rgba, width, height, rgba),
            Format::Webp => WebPEncoder::new_lossless(&mut out).write_image(&self.rgba, width, height, rgba),
            Format::Jpeg(quality) => {
                let over_black = |c: u8, alpha: u8| ((u16::from(c) * u16::from(alpha) + 127) / 255) as u8;
                let rgb: Vec<u8> = self.rgba.as_chunks::<4>().0.iter().flat_map(|p| [over_black(p[0], p[3]), over_black(p[1], p[3]), over_black(p[2], p[3])]).collect();
                JpegEncoder::new_with_quality(&mut out, quality.clamp(1, 100)).write_image(&rgb, width, height, ExtendedColorType::Rgb8)
            }
        }
        .map_err(|_| UNWRITABLE)?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: u32, height: u32, pixel: [u8; 4]) -> Picture {
        Picture { width, height, rgba: pixel.repeat((width * height) as usize) }
    }

    #[test]
    fn writes_and_reads_each_format() {
        let picture = solid(5, 3, [200, 100, 50, 255]);
        for format in [Format::Png, Format::Webp, Format::Jpeg(95)] {
            let bytes = picture.encode(format).unwrap();
            assert_eq!(size(&bytes), Ok((5, 3)), "{format:?}");
            let back = decode(&bytes).unwrap();
            assert!(back.rgba.iter().zip(&picture.rgba).all(|(a, b)| a.abs_diff(*b) <= 3), "{format:?}");
        }
        let clear = solid(8, 8, [255, 255, 255, 0]).encode(Format::Jpeg(90)).unwrap();
        assert!(decode(&clear).unwrap().rgba[0] < 8, "transparency over black");
    }

    #[test]
    fn scales_and_keeps_colour_and_transparency() {
        let small = solid(64, 32, [10, 20, 30, 128]).resize(8, 4).unwrap();
        assert_eq!((small.width, small.height, small.rgba.len()), (8, 4, 128));
        assert!(small.rgba.as_chunks::<4>().0.iter().all(|p| p[3] == 128 && p[0].abs_diff(10) <= 2 && p[2].abs_diff(30) <= 2), "{:?}", &small.rgba[..4]);
    }

    #[test]
    fn refuses_what_is_damaged_unknown_or_too_big() {
        assert_eq!(decode(b"not a picture"), Err(UNREADABLE));
        assert_eq!(decode(b"GIF89a\x01\x00\x01\x00\x00\x00\x00"), Err(UNREADABLE));
        let good = solid(4, 4, [1, 2, 3, 255]).encode(Format::Png).unwrap();
        assert_eq!(decode(&good[..good.len() / 2]), Err(UNREADABLE));
        // A PNG header that claims 100000 × 100000 pixels, its CRC made right.
        let mut huge = good.clone();
        huge[16..24].copy_from_slice(&[0, 1, 0x86, 0xa0, 0, 1, 0x86, 0xa0]);
        let crc = !huge[12..29].iter().fold(!0u32, |crc, &b| (0..8).fold(crc ^ u32::from(b), |c, _| c >> 1 ^ (0xedb8_8320 & (c & 1).wrapping_neg())));
        huge[29..33].copy_from_slice(&crc.to_be_bytes());
        assert_eq!(decode(&huge), Err(TOO_BIG));
        assert!(solid(2, 2, [0; 4]).resize(0, 1).is_err());
        assert_eq!(solid(2, 2, [0; 4]).resize(MAX_SIDE + 1, 1), Err(TOO_BIG));
        assert!(Picture { width: 2, height: 2, rgba: vec![0; 3] }.encode(Format::Png).is_err());
    }
}
