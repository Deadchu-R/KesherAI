//! Material textures (`texture-tools.ts`): the `texture_denoise` tool, the seamless tile, the Sobel normal map and ORM
//! packing. The denoising maths stays the picture editor's module, behind [`TextureApi`]. Nothing calls it yet.

use std::path::Path;

use kesher_base::json::Value;
use kesher_core::{chat_schedule::js_string, sheets::js_number};

use crate::image_ops::{image_size, version_meta};
use crate::image_tools::{Edited, ImageToolIo, MAX_BYTES, reference_of};
use crate::pictures::{Format, Picture, decode};
use crate::registry::{Tool, own};

/// The one line the model gets when the tool is offered.
pub const TEXTURE_DENOISE_NOTE: &str = "texture_denoise cleans noise from a material texture (map = albedo, normal, roughness, height, ao or packed), seam-safe so the tile still repeats, and saves a new picture; the user can do the same in the picture editor's denoise panel (Texture mode).";
/// Most pixels one call works (about 4096 x 4096).
pub const MAX_TEXTURE_PIXELS: u64 = 4096 * 4096;

/// The part of the editor's texture module the tool uses.
pub trait TextureApi {
    /// The map types.
    fn maps(&self) -> Vec<String>;
    /// The denoised rows `y0..y1` of the whole picture, as RGBA bytes.
    fn band(&mut self, source: &Picture, amount: f64, y0: u32, y1: u32, map: &str, tileable: bool) -> Result<Vec<u8>, String>;
}

fn pixels(width: u32, height: u32) -> u64 {
    u64::from(width) * u64::from(height)
}

fn denoised(data: &[u8], api: &mut dyn TextureApi, amount: f64, map: &str, tileable: bool) -> Result<Vec<u8>, String> {
    let source = decode(data)?;
    if pixels(source.width, source.height) > MAX_TEXTURE_PIXELS {
        return Err(String::new());
    }
    let mut out = vec![0; source.rgba.len()];
    let rows = (250_000 / source.width).max(8);
    for y0 in (0..source.height).step_by(rows as usize) {
        let y1 = source.height.min(y0 + rows);
        let band = api.band(&source, amount, y0, y1, map, tileable)?;
        let at = y0 as usize * source.width as usize * 4;
        let target = out.get_mut(at..at + band.len()).ok_or("offset is out of bounds")?;
        target.copy_from_slice(&band);
    }
    Ok(Picture { width: source.width, height: source.height, rgba: out }.encode(Format::Png)?)
}

/// Runs one texture denoise on the model's input (untrusted). `Err` is a failure to save.
pub fn texture_denoise(input: &Value, io: &mut dyn ImageToolIo, api: &mut dyn TextureApi, workspace: Option<&Path>) -> Result<Edited, String> {
    let answer = |output: String| Ok(Edited { output, asset: None });
    let present = |key: &str| input.get(key).filter(|v| !matches!(v, Value::Null));
    let map = present("map").map_or_else(|| "albedo".to_string(), |v| js_string(Some(v)));
    let maps = api.maps();
    if !maps.contains(&map) {
        return answer(format!("Unknown map. Use one of: {}.", maps.join(", ")));
    }
    let amount = input.get("amount").map_or(100.0, js_number);
    if !amount.is_finite() || !(0.0..=200.0).contains(&amount) {
        return answer("amount is a number from 0 to 200 (100 = full, default).".into());
    }
    let tileable = !matches!(input.get("tileable"), Some(Value::Bool(false)));
    let said = present("image").map(|v| js_string(Some(v))).unwrap_or_default();
    let reference = reference_of(&said);
    let src = if reference.is_empty() { None } else { io.load(reference, workspace) };
    let Some(src) = src else {
        return answer(format!("No picture at \"{reference}\". Give the id of a picture shown in the chat, or a file in this chat's folder."));
    };
    if src.too_big || src.data.len() > MAX_BYTES {
        return answer("The picture is too big to denoise (over 40 MB).".into());
    }
    if let Some((w, h)) = image_size(&src.data).filter(|&(w, h)| pixels(w, h) > MAX_TEXTURE_PIXELS) {
        return answer(format!("The picture is too big ({w} x {h}); the most is about 4096 x 4096."));
    }
    let png = match denoised(&src.data, api, amount, &map, tileable) {
        Ok(png) => png,
        // The empty error is the size limit, found only after decoding (a WebP has no size in `image_size`).
        Err(e) if e.is_empty() => return answer("The picture is too big; the most is about 4096 x 4096.".into()),
        Err(e) => return answer(format!("Not denoised: {e}")),
    };
    let mut meta = match &src.parent {
        Some((id, meta)) => version_meta(id, meta.as_ref(), "texture-denoise"),
        None => Value::Obj(vec![("version".into(), Value::number(1.0)), ("op".into(), Value::text("texture-denoise"))]),
    };
    if let Value::Obj(fields) = &mut meta {
        fields.push(("map".into(), Value::text(&map)));
        fields.push(("tileable".into(), Value::Bool(tileable)));
    }
    let id = io.save(&png, "image/png", meta, None)?;
    let seam = if tileable { " (seam-safe)" } else { "" };
    let output = format!("Denoised the {map} map{seam} as a new version; the original is kept. The user can see it (id: {id}).");
    Ok(Edited { output, asset: Some(id) })
}

/// The `texture_denoise` tool as a chat is offered it.
pub fn texture_denoise_tool() -> Option<Tool> {
    own("texture_denoise")
}

fn whole(picture: &Picture) -> Option<(usize, usize)> {
    let (w, h) = (picture.width as usize, picture.height as usize);
    (w.checked_mul(h)?.checked_mul(4)? == picture.rgba.len()).then_some((w, h))
}

/// A tile without a seam: the picture shifted by half, blended back with a smooth gradient from the middle. `None`
/// when the bytes do not fit the size.
pub fn make_seamless_tile(source: &Picture) -> Option<Picture> {
    let (w, h) = whole(source)?;
    let mut out = source.clone();
    if w < 2 || h < 2 {
        return Some(out);
    }
    let (hw, hh) = (w / 2, h / 2);
    for y in 0..h {
        for x in 0..w {
            let si = ((y + hh) % h * w + (x + hw) % w) * 4;
            let (dx, dy) = ((x as f64 - hw as f64) / hw as f64, (y as f64 - hh as f64) / hh as f64);
            let d = (dx * dx + dy * dy).sqrt();
            let t = if d >= 1.0 { 1.0 } else { d * d * (3.0 - 2.0 * d) };
            let oi = (y * w + x) * 4;
            for c in 0..4 {
                let mixed = f64::from(source.rgba[si + c]) * (1.0 - t) + f64::from(source.rgba[oi + c]) * t;
                out.rgba[oi + c] = (mixed + 0.5).floor() as u8;
            }
        }
    }
    Some(out)
}

/// `Math.hypot` as V8 computes it (scaled, with a compensated sum), so the last bit agrees.
fn hypot(values: [f64; 3]) -> f64 {
    let max = values.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
    if max == 0.0 || !max.is_finite() {
        return max;
    }
    let (mut sum, mut lost) = (0.0_f64, 0.0_f64);
    for v in values {
        let n = v.abs() / max;
        let summand = n * n - lost;
        let next = sum + summand;
        lost = (next - sum) - summand;
        sum = next;
    }
    sum.sqrt() * max
}

/// A tangent-space normal map from a height picture (its red channel), wrapping at the edges.
pub fn sobel_normal_map(source: &Picture, strength: f64) -> Option<Picture> {
    let (w, h) = whole(source)?;
    let mut out = Picture { width: source.width, height: source.height, rgba: vec![0; source.rgba.len()] };
    for y in 0..h {
        for x in 0..w {
            // `dx`, `dy` are 0, 1 or 2 for the neighbour before, at and after.
            let px = |dx: usize, dy: usize| f64::from(source.rgba[((y + h + dy - 1) % h * w + (x + w + dx - 1) % w) * 4]) / 255.0;
            let gx = -px(0, 0) + px(2, 0) + -2.0 * px(0, 1) + 2.0 * px(2, 1) + -px(0, 2) + px(2, 2);
            let gy = -px(0, 0) - 2.0 * px(1, 0) - px(2, 0) + px(0, 2) + 2.0 * px(1, 2) + px(2, 2);
            let (nx, ny, nz) = (-gx * strength, -gy * strength, 1.0);
            let len = hypot([nx, ny, nz]);
            let i = (y * w + x) * 4;
            for (c, n) in [nx, ny, nz].into_iter().enumerate() {
                out.rgba[i + c] = ((n / len * 0.5 + 0.5) * 255.0 + 0.5).floor() as u8;
            }
            out.rgba[i + 3] = 255;
        }
    }
    Some(out)
}

/// Occlusion, roughness and metallic (each one's red channel; white when missing) in R, G and B. `None` when a map is
/// not `width × height` or the size is over the limit.
pub fn pack_orm(occlusion: Option<&Picture>, roughness: Option<&Picture>, metallic: Option<&Picture>, width: u32, height: u32) -> Option<Picture> {
    let maps = [occlusion, roughness, metallic];
    let fits = |m: &&Picture| m.width == width && m.height == height && whole(m).is_some();
    if pixels(width, height) > MAX_TEXTURE_PIXELS || !maps.iter().flatten().all(fits) {
        return None;
    }
    let count = pixels(width, height) as usize;
    let mut rgba = vec![255; count * 4];
    for (c, map) in maps.iter().enumerate() {
        if let Some(map) = map {
            for i in 0..count {
                rgba[i * 4 + c] = map.rgba[i * 4];
            }
        }
    }
    Some(Picture { width, height, rgba })
}
