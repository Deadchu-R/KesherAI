//! The tileable PBR material flow (port of `packages/core/src/pbr-flow.ts`): the ComfyUI graphs for an albedo and its seam
//! fix, the checkpoint choice, the seam check, and the normal, roughness, AO and height maps worked out from the albedo.
//!
//! Differences from the TypeScript, on purpose: [`encode_png`] writes the pixels in stored (uncompressed) zlib blocks, so
//! its file is larger and not the same bytes as Node's zlib makes (every PNG reader takes it); Rust's case-insensitive
//! patterns are ASCII only here, as JavaScript's are without the `u` flag.

use std::collections::HashSet;

use grep_matcher::Matcher;
use kesher_base::js;
use kesher_core::gzip::inflate;
use kesher_core::json::Value;

/// ComfyUI's own nodes the albedo graph needs.
pub const CORE_NODES: [&str; 6] = ["CheckpointLoaderSimple", "CLIPTextEncode", "EmptyLatentImage", "KSampler", "VAEDecode", "SaveImage"];
/// spinagon/ComfyUI-seamless-tiling: a model and a VAE that pad circularly.
pub const TILING_NODES: [&str; 2] = ["SeamlessTile", "CircularVAEDecode"];
/// ComfyUI's own nodes the seam fix (offset + inpaint) needs.
pub const FIX_NODES: [&str; 7] = ["LoadImage", "ImageCrop", "ImageCompositeMasked", "SolidMask", "MaskComposite", "VAEEncodeForInpaint", "GrowMask"];

/// Words added to every texture prompt: a flat, evenly lit, top-down surface (what a material needs).
pub const TEXTURE_WORDS: &str = "seamless tileable texture, flat top-down orthographic view, evenly lit, no shadows, no perspective, highly detailed surface";
/// Words the texture must not have.
pub const TEXTURE_NEGATIVE: &str = "perspective, horizon, vignette, border, frame, text, watermark, logo, shadows, objects, people, blurry, low quality";
/// Seam scores above this show a seam.
pub const SEAM_LIMIT: f64 = 1.6;

/// Checkpoints that are not picture models (music, sound, video, 3D) or not checkpoints at all.
const NOT_PICTURE: &str = r"(?-u)ace[_-]?step|stable[_-]?audio|audio|music|wan2|hunyuan|trellis|ltx|cosmos|svd|video|(^|[\\/])(3d|chat|embedding|speech|music|video)[\\/]|vae|clip|t5|umt5|lora";

fn is_match(source: &str, text: &str) -> bool {
    js::pattern(source, true).is_match(text.as_bytes()).unwrap_or(false)
}

/// The checkpoint to make the texture with: the active image model when ComfyUI has it, else the first picture
/// checkpoint, preferring SDXL-sized ones.
pub fn pick_checkpoint(list: &[&str], active: Option<&str>) -> Option<String> {
    let pictures: Vec<&str> = list.iter().copied().filter(|f| !is_match(NOT_PICTURE, f)).collect();
    if let Some(a) = active.filter(|a| !a.is_empty() && pictures.contains(a)) {
        return Some(a.to_string());
    }
    pictures.iter().find(|f| is_match("(?-u)xl|flux|sd3", f)).or(pictures.first()).map(|f| (*f).to_string())
}

/// Sampler settings and size for one checkpoint family.
#[derive(Debug, Clone, PartialEq)]
pub struct SamplerSettings {
    pub size: u32,
    pub steps: u32,
    pub cfg: f64,
    pub sampler: &'static str,
    pub scheduler: &'static str,
}

impl SamplerSettings {
    /// The settings as the TypeScript's object, in its key order.
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("size", num(f64::from(self.size))),
            ("steps", num(f64::from(self.steps))),
            ("cfg", num(self.cfg)),
            ("sampler", Value::text(self.sampler)),
            ("scheduler", Value::text(self.scheduler)),
        ])
    }
}

/// Sampler settings by the checkpoint's name: FLUX, turbo/lightning/LCM, SDXL-sized (1024 px) and SD 1.5 (512 px).
pub fn sampler_for(ckpt: &str) -> SamplerSettings {
    if is_match("(?-u)flux", ckpt) {
        return SamplerSettings { size: 1024, steps: if is_match("(?-u)schnell", ckpt) { 4 } else { 20 }, cfg: 1.0, sampler: "euler", scheduler: "simple" };
    }
    let size = if is_match("(?-u)xl|sd3|pony|illustrious", ckpt) { 1024 } else { 512 };
    if is_match("(?-u)turbo|lightning|hyper|lcm", ckpt) {
        return SamplerSettings { size, steps: 8, cfg: 2.0, sampler: "euler", scheduler: "sgm_uniform" };
    }
    SamplerSettings { size, steps: 25, cfg: 6.0, sampler: "dpmpp_2m", scheduler: "karras" }
}

fn num(x: f64) -> Value {
    Value::number(x)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A link to another node's output.
fn link(node: &str, slot: u32) -> Value {
    Value::Arr(vec![Value::text(node), num(f64::from(slot))])
}

fn node(class: &str, inputs: Vec<(&str, Value)>, title: Option<&str>) -> Value {
    let mut members = vec![("class_type", Value::text(class)), ("inputs", obj(inputs))];
    if let Some(t) = title {
        members.push(("_meta", obj(vec![("title", Value::text(t))])));
    }
    obj(members)
}

/// JavaScript's `Math.round`.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

fn sampler_node(s: &SamplerSettings, model: Value, positive: Value, negative: Value, latent: Value, seed: f64) -> Value {
    node(
        "KSampler",
        vec![
            ("model", model),
            ("positive", positive),
            ("negative", negative),
            ("latent_image", latent),
            ("seed", num(seed)),
            ("steps", num(f64::from(s.steps))),
            ("cfg", num(s.cfg)),
            ("sampler_name", Value::text(s.sampler)),
            ("scheduler", Value::text(s.scheduler)),
            ("denoise", num(1.0)),
        ],
        None,
    )
}

/// The albedo graph: checkpoint → (SeamlessTile) → KSampler → (CircularVAEDecode | VAEDecode) → SaveImage. The nodes
/// are in the order `JSON.stringify` gives integer keys (ascending). `count` is the pictures in one batch (1-4).
pub fn albedo_graph(ckpt: &str, prompt: &str, count: f64, tiling: bool, seed: f64) -> Value {
    let s = sampler_for(ckpt);
    let batch = if count.is_nan() { Value::Null } else { num(4f64.min(1f64.max(js_round(count)))) };
    let mut nodes: Vec<(&str, Value)> = vec![("1", node("CheckpointLoaderSimple", vec![("ckpt_name", Value::text(ckpt))], Some("Checkpoint")))];
    if tiling {
        nodes.push(("2", node("SeamlessTile", vec![("model", link("1", 0)), ("tiling", Value::text("enable")), ("copy_model", Value::text("Make a copy"))], Some("Tile while sampling"))));
    }
    nodes.push(("3", node("CLIPTextEncode", vec![("text", Value::text(format!("{}, {TEXTURE_WORDS}", js::head(prompt, 1000)))), ("clip", link("1", 1))], Some("Texture"))));
    nodes.push(("4", node("CLIPTextEncode", vec![("text", Value::text(TEXTURE_NEGATIVE)), ("clip", link("1", 1))], None)));
    nodes.push(("5", node("EmptyLatentImage", vec![("width", num(f64::from(s.size))), ("height", num(f64::from(s.size))), ("batch_size", batch)], None)));
    let model = if tiling { link("2", 0) } else { link("1", 0) };
    nodes.push(("6", sampler_node(&s, model, link("3", 0), link("4", 0), link("5", 0), seed)));
    nodes.push((
        "7",
        if tiling {
            node("CircularVAEDecode", vec![("samples", link("6", 0)), ("vae", link("1", 2)), ("tiling", Value::text("enable"))], None)
        } else {
            node("VAEDecode", vec![("samples", link("6", 0)), ("vae", link("1", 2))], None)
        },
    ));
    nodes.push(("8", node("SaveImage", vec![("images", link("7", 0)), ("filename_prefix", Value::text("KesherAI/pbr"))], None)));
    obj(nodes)
}

/// The seam fix graph (core nodes only): the picture moved by half its size, the cross where the old edges meet painted
/// over and put back with a slightly grown mask. `w` and `h` are the picture's size (even).
pub fn seam_fix_graph(image: &str, w: i64, h: i64, ckpt: &str, prompt: &str, seed: f64) -> Value {
    let s = sampler_for(ckpt);
    let (hw, hh) = (w.div_euclid(2), h.div_euclid(2));
    let band = 32.max(js_round(w.min(h) as f64 / 16.0) as i64 * 2);
    let i = |v: i64| num(v as f64);
    let crop = |x: i64, y: i64| node("ImageCrop", vec![("image", link("10", 0)), ("width", i(hw)), ("height", i(hh)), ("x", i(x)), ("y", i(y))], None);
    let put = |dest: &str, src: &str, x: i64, y: i64| {
        node("ImageCompositeMasked", vec![("destination", link(dest, 0)), ("source", link(src, 0)), ("x", i(x)), ("y", i(y)), ("resize_source", Value::Bool(false))], None)
    };
    let text = format!("{}, {TEXTURE_WORDS}", js::head(prompt, 1000));
    let solid = |value: i64, width: i64, height: i64| node("SolidMask", vec![("value", i(value)), ("width", i(width)), ("height", i(height))], None);
    let add = |dest: &str, src: &str, x: i64, y: i64| {
        node("MaskComposite", vec![("destination", link(dest, 0)), ("source", link(src, 0)), ("x", i(x)), ("y", i(y)), ("operation", Value::text("add"))], None)
    };
    obj(vec![
        ("1", node("CheckpointLoaderSimple", vec![("ckpt_name", Value::text(ckpt))], None)),
        ("2", node("CLIPTextEncode", vec![("text", Value::text(text)), ("clip", link("1", 1))], None)),
        ("3", node("CLIPTextEncode", vec![("text", Value::text(TEXTURE_NEGATIVE)), ("clip", link("1", 1))], None)),
        ("10", node("LoadImage", vec![("image", Value::text(image))], Some("Albedo"))),
        ("11", crop(hw, hh)),
        ("12", crop(0, hh)),
        ("13", crop(hw, 0)),
        ("14", crop(0, 0)),
        ("15", put("10", "11", 0, 0)),
        ("16", put("15", "12", hw, 0)),
        ("17", put("16", "13", 0, hh)),
        ("18", put("17", "14", hw, hh)),
        ("20", solid(0, w, h)),
        ("21", solid(1, band, h)),
        ("22", solid(1, w, band)),
        ("23", add("20", "21", hw - band / 2, 0)),
        ("24", add("23", "22", 0, hh - band / 2)),
        (
            "25",
            node("VAEEncodeForInpaint", vec![("pixels", link("18", 0)), ("vae", link("1", 2)), ("mask", link("24", 0)), ("grow_mask_by", num(16.0))], None),
        ),
        ("26", sampler_node(&s, link("1", 0), link("2", 0), link("3", 0), link("25", 0), seed)),
        ("27", node("VAEDecode", vec![("samples", link("26", 0)), ("vae", link("1", 2))], None)),
        ("28", node("GrowMask", vec![("mask", link("24", 0)), ("expand", num(8.0)), ("tapered_corners", Value::Bool(true))], None)),
        (
            "29",
            node(
                "ImageCompositeMasked",
                vec![("destination", link("18", 0)), ("source", link("27", 0)), ("x", num(0.0)), ("y", num(0.0)), ("resize_source", Value::Bool(false)), ("mask", link("28", 0))],
                None,
            ),
        ),
        ("30", node("SaveImage", vec![("images", link("29", 0)), ("filename_prefix", Value::text("KesherAI/pbr-fixed"))], None)),
    ])
}

/// Node classes a set needs that ComfyUI does not have.
pub fn missing_nodes(have: &HashSet<String>, need: &[&str]) -> Vec<String> {
    need.iter().filter(|n| !have.contains(**n)).map(|n| (*n).to_string()).collect()
}

/// A picture as one byte per channel: grey (1), RGB (3) or RGBA (4).
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub w: usize,
    pub h: usize,
    pub ch: usize,
    pub data: Vec<u8>,
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &x in data {
        a = (a + u32::from(x)) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

/// The content of a zlib stream (header, deflate, checksum); `None` when it is broken.
fn unzlib(data: &[u8], max: usize) -> Option<Vec<u8>> {
    let (cmf, flg) = (*data.first()?, *data.get(1)?);
    if cmf & 0x0f != 8 || (u32::from(cmf) * 256 + u32::from(flg)) % 31 != 0 || flg & 0x20 != 0 {
        return None;
    }
    let (out, used) = inflate(&data[2..], max)?;
    (be32(data, 2 + used)? == adler32(&out)).then_some(out)
}

/// Reads a PNG ComfyUI saved (8-bit grey, RGB or RGBA); `None` for a PNG this reader does not handle.
pub fn read_picture(png: &[u8]) -> Option<Picture> {
    if be32(png, 0)? != 0x8950_4e47 {
        return None;
    }
    let mut off = 8usize;
    let (mut w, mut h, mut ch) = (0usize, 0usize, 0usize);
    let mut idat: Vec<u8> = Vec::new();
    while off < png.len() {
        let len = be32(png, off)? as usize;
        let kind = png.get(off + 4..off + 8)?;
        let start = (off + 8).min(png.len());
        let body = &png[start..(off + 8).saturating_add(len).min(png.len())];
        match kind {
            b"IHDR" => {
                w = be32(body, 0)? as usize;
                h = be32(body, 4)? as usize;
                let (depth, color, interlace) = (*body.get(8)?, *body.get(9)?, body.get(12).copied().unwrap_or(0));
                ch = match color {
                    0 => 1,
                    2 => 3,
                    4 => 2,
                    6 => 4,
                    _ => 0,
                };
                if depth != 8 || ch == 0 || interlace != 0 {
                    return None;
                }
            }
            b"IDAT" => idat.extend_from_slice(body),
            b"IEND" => break,
            _ => {}
        }
        off = off.checked_add(12)?.checked_add(len)?;
    }
    let stride = w.checked_mul(ch)?;
    let total = stride.checked_mul(h)?;
    if total > 1 << 28 {
        return None;
    }
    let raw = unzlib(&idat, (1 << 28) + h)?;
    let mut data = vec![0u8; total];
    for y in 0..h {
        let f = raw.get(y * (stride + 1)).copied();
        let src = y * (stride + 1) + 1;
        let row = y * stride;
        for x in 0..stride {
            let a = if x >= ch { i32::from(data[row + x - ch]) } else { 0 };
            let b = if y > 0 { i32::from(data[row - stride + x]) } else { 0 };
            let c = if x >= ch && y > 0 { i32::from(data[row - stride + x - ch]) } else { 0 };
            let Some(&v) = raw.get(src + x) else { continue };
            let p = match f {
                Some(0) => 0,
                Some(1) => a,
                Some(2) => b,
                Some(3) => (a + b) >> 1,
                _ => {
                    let e = a + b - c;
                    let (pa, pb, pc) = ((e - a).abs(), (e - b).abs(), (e - c).abs());
                    if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c }
                }
            };
            data[row + x] = ((i32::from(v) + p) & 0xff) as u8;
        }
    }
    Some(Picture { w, h, ch, data })
}

/// Each pixel's lightness (Rec. 601 weights), 0-255, stored as 32-bit floats.
pub fn luminance(p: &Picture) -> Vec<f32> {
    let px = |i: usize| f64::from(p.data.get(i).copied().unwrap_or(0));
    (0..p.w * p.h)
        .map(|i| {
            let o = i * p.ch;
            (if p.ch >= 3 { 0.299 * px(o) + 0.587 * px(o + 1) + 0.114 * px(o + 2) } else { px(o) }) as f32
        })
        .collect()
}

/// How visible the seam is where the picture meets itself when tiled: the mean colour step across the wrap-around edges
/// divided by the mean step between neighbouring pixels inside (1 for a picture too small to judge).
pub fn seam_score(p: &Picture) -> f64 {
    let lum = luminance(p);
    let (w, h) = (p.w, p.h);
    if w < 4 || h < 4 {
        return 1.0;
    }
    let at = |x: usize, y: usize| f64::from(lum[y * w + x]);
    let (mut seam, mut inner, mut inner_n) = (0.0f64, 0.0f64, 0usize);
    for y in 0..h {
        seam += (at(w - 1, y) - at(0, y)).abs();
    }
    for x in 0..w {
        seam += (at(x, h - 1) - at(x, 0)).abs();
    }
    seam /= (w + h) as f64;
    for y in (0..h).step_by(4) {
        for x in 0..w - 1 {
            inner += (at(x + 1, y) - at(x, y)).abs();
            inner_n += 1;
        }
    }
    for x in (0..w).step_by(4) {
        for y in 0..h - 1 {
            inner += (at(x, y + 1) - at(x, y)).abs();
            inner_n += 1;
        }
    }
    inner /= inner_n.max(1) as f64;
    (seam + 2.0) / (inner + 2.0)
}

/// A box blur that wraps around the edges (two passes of a running sum), so a tiling input stays tiling.
pub fn wrap_blur(src: &[f32], w: usize, h: usize, r: i64) -> Vec<f32> {
    if r < 1 {
        return src.to_vec();
    }
    if w == 0 || h == 0 {
        return Vec::new();
    }
    let mut tmp = vec![0f32; w * h];
    let mut out = vec![0f32; w * h];
    let n = (2 * r + 1) as f64;
    let m = |v: i64, len: usize| v.rem_euclid(len as i64) as usize;
    for y in 0..h {
        let mut sum = 0f64;
        for k in -r..=r {
            sum += f64::from(src[y * w + m(k, w)]);
        }
        for x in 0..w as i64 {
            tmp[y * w + x as usize] = (sum / n) as f32;
            sum += f64::from(src[y * w + m(x + r + 1, w)]) - f64::from(src[y * w + m(x - r, w)]);
        }
    }
    for x in 0..w {
        let mut sum = 0f64;
        for k in -r..=r {
            sum += f64::from(tmp[m(k, h) * w + x]);
        }
        for y in 0..h as i64 {
            out[y as usize * w + x] = (sum / n) as f32;
            sum += f64::from(tmp[m(y + r + 1, h) * w + x]) - f64::from(tmp[m(y - r, h) * w + x]);
        }
    }
    out
}

/// The maps worked out from an albedo, as PNG files.
#[derive(Debug, Clone, PartialEq)]
pub struct DerivedMaps {
    pub normal: Vec<u8>,
    pub roughness: Vec<u8>,
    pub ao: Vec<u8>,
    pub height: Vec<u8>,
}

fn clamp8(v: f64) -> u8 {
    if v < 0.0 {
        0
    } else if v > 255.0 {
        255
    } else {
        js_round(v) as u8
    }
}

/// V8's `Math.hypot` for three numbers (scaled by the largest, with a compensated sum), so the rounding is the same.
fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    let v = [a.abs(), b.abs(), c.abs()];
    let max = v.iter().copied().fold(0.0, f64::max);
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for x in v {
        let n = x / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// The normal, roughness, AO and height maps of an albedo (every filter wraps, so they tile with it). `strength` is how
/// steep the normals are (the TypeScript's default is 2).
pub fn derive_maps(p: &Picture, strength: f64) -> DerivedMaps {
    let (w, h) = (p.w, p.h);
    let soft = wrap_blur(&luminance(p), w, h, 1i64.max(js_round(w as f64 / 512.0) as i64));
    let (mut lo, mut hi) = (255f64, 0f64);
    for &v in &soft {
        let v = f64::from(v);
        if v < lo {
            lo = v;
        }
        if v > hi {
            hi = v;
        }
    }
    let span = 1f64.max(hi - lo);
    let height: Vec<f32> = soft.iter().map(|&v| (((f64::from(v) - lo) / span) * 255.0) as f32).collect();
    let at = |x: i64, y: i64| f64::from(height[((y + h as i64) % h as i64) as usize * w + ((x + w as i64) % w as i64) as usize]) / 255.0;
    let mut normal = vec![0u8; w * h * 3];
    let mut rough = vec![0u8; w * h];
    let mut height_px = vec![0u8; w * h];
    for y in 0..h as i64 {
        for x in 0..w as i64 {
            let dx = at(x + 1, y - 1) + 2.0 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x - 1, y) - at(x - 1, y + 1);
            let dy = at(x - 1, y + 1) + 2.0 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x, y - 1) - at(x + 1, y - 1);
            // Image rows go down and texture V goes up: a height rising down the picture tilts the normal up (+green).
            let nx = -dx * strength;
            let ny = dy * strength;
            let len = hypot3(nx, ny, 1.0);
            let i = y as usize * w + x as usize;
            normal[i * 3] = clamp8((nx / len) * 127.5 + 127.5);
            normal[i * 3 + 1] = clamp8((ny / len) * 127.5 + 127.5);
            normal[i * 3 + 2] = clamp8((1.0 / len) * 127.5 + 127.5);
            rough[i] = clamp8(0.6 * 255.0 + 0.35 * (128.0 - f64::from(height[i])));
            height_px[i] = clamp8(f64::from(height[i]));
        }
    }
    let around = wrap_blur(&height, w, h, 4i64.max(js_round(w as f64 / 64.0) as i64));
    let ao: Vec<u8> = (0..w * h).map(|i| clamp8(255.0 - 2.5 * 0f64.max(f64::from(around[i]) - f64::from(height[i])))).collect();
    DerivedMaps { normal: encode_png(w, h, 3, &normal), roughness: encode_png(w, h, 1, &rough), ao: encode_png(w, h, 1, &ao), height: encode_png(w, h, 1, &height_px) }
}

fn crc32(data: &[u8]) -> u32 {
    let table: [u32; 256] = std::array::from_fn(|n| (0..8).fold(n as u32, |c, _| if c & 1 == 1 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 }));
    !data.iter().fold(!0u32, |c, &b| table[usize::from((c as u8) ^ b)] ^ (c >> 8))
}

fn chunk(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + body.len());
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    let crc = crc32(&out[4..]);
    out.extend_from_slice(&crc.to_be_bytes());
    out
}

/// Writes an 8-bit PNG with no filter per row. `ch` is 1 (grey), 3 (RGB) or 4 (RGBA); `data` the pixels row by row.
/// The pixels go into stored zlib blocks (see the module's note).
pub fn encode_png(w: usize, h: usize, ch: usize, data: &[u8]) -> Vec<u8> {
    let row = w * ch;
    let mut raw = vec![0u8; (row + 1) * h];
    for y in 0..h {
        let from = (y * row).min(data.len());
        let part = &data[from..((y + 1) * row).min(data.len())];
        raw[y * (row + 1) + 1..y * (row + 1) + 1 + part.len()].copy_from_slice(part);
    }
    let mut z = vec![0x78, 0x01];
    let mut blocks = raw.chunks(65535).peekable();
    if blocks.peek().is_none() {
        z.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
    }
    while let Some(b) = blocks.next() {
        z.push(u8::from(blocks.peek().is_none()));
        z.extend_from_slice(&(b.len() as u16).to_le_bytes());
        z.extend_from_slice(&(!(b.len() as u16)).to_le_bytes());
        z.extend_from_slice(b);
    }
    z.extend_from_slice(&adler32(&raw).to_be_bytes());
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&(w as u32).to_be_bytes());
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, match ch { 1 => 0, 3 => 2, _ => 6 }, 0, 0, 0]);
    let mut png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    png.extend(chunk(b"IHDR", &ihdr));
    png.extend(chunk(b"IDAT", &z));
    png.extend(chunk(b"IEND", &[]));
    png
}

/// A material's name from the request's first words ("weathered red brick wall" → "Weathered Red Brick"): at most three
/// words, letters and digits only; "Texture" when there are none.
pub fn material_name(prompt: &str) -> String {
    let matcher = js::pattern(r"[^\p{L}\p{N} ]+", false);
    let bytes = prompt.as_bytes();
    let mut cleaned = String::new();
    let mut last = 0;
    let _ = matcher.find_iter(bytes, |m| {
        cleaned.push_str(&prompt[last..m.start()]);
        cleaned.push(' ');
        last = m.end();
        true
    });
    cleaned.push_str(&prompt[last..]);
    const STOP: [&str; 9] = ["a", "an", "the", "of", "with", "and", "seamless", "tileable", "texture"];
    let words: Vec<String> = cleaned
        .split(' ')
        .filter(|x| js::len(x) > 1 && !STOP.iter().any(|s| x.eq_ignore_ascii_case(s)) && !["pbr", "material"].iter().any(|s| x.eq_ignore_ascii_case(s)))
        .take(3)
        .map(|x| {
            let mut chars = x.chars();
            let first: String = chars.next().map(|c| c.to_uppercase().collect()).unwrap_or_default();
            first + &chars.as_str().to_lowercase()
        })
        .collect();
    if words.is_empty() { "Texture".to_string() } else { words.join(" ") }
}
