//! One request to a tileable PBR material, ported from `packages/core/src/pbr-flow.ts` (R216): the ComfyUI graphs for
//! the albedo and the seam fix, the seam check, and the normal, roughness, AO and height maps worked out from the
//! albedo. A library nothing calls yet.
//!
//! One difference from the TypeScript: Node's `deflateSync` is not available here, so [`encode_png`] writes the pixels
//! in stored (uncompressed) deflate blocks. The picture it holds is the same; the file bytes are not.

use grep_matcher::Matcher;
use kesher_base::js;
use kesher_base::json::Value;

/// ComfyUI's own nodes the albedo graph needs.
pub const CORE_NODES: [&str; 6] = ["CheckpointLoaderSimple", "CLIPTextEncode", "EmptyLatentImage", "KSampler", "VAEDecode", "SaveImage"];
/// spinagon/ComfyUI-seamless-tiling: a model and a VAE that pad circularly.
pub const TILING_NODES: [&str; 2] = ["SeamlessTile", "CircularVAEDecode"];
/// ComfyUI's own nodes the seam fix (offset + inpaint) needs.
pub const FIX_NODES: [&str; 7] = ["LoadImage", "ImageCrop", "ImageCompositeMasked", "SolidMask", "MaskComposite", "VAEEncodeForInpaint", "GrowMask"];

/// Checkpoints that are not picture models (music, sound, video, 3D) or not checkpoints at all.
const NOT_PICTURE: &str = r"ace[_-]?step|stable[_-]?audio|audio|music|wan2|hunyuan|trellis|ltx|cosmos|svd|video|(^|[\\/])(3d|chat|embedding|speech|music|video)[\\/]|vae|clip|t5|umt5|lora";

fn found(source: &str, any_case: bool, text: &str) -> bool {
    js::pattern(source, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

/// The checkpoint to make the texture with: the active image model when it is a picture checkpoint, else the first
/// SDXL-sized one, else the first picture checkpoint.
pub fn pick_checkpoint(list: &[&str], active: Option<&str>) -> Option<String> {
    let pictures: Vec<&str> = list.iter().copied().filter(|f| !found(NOT_PICTURE, true, f)).collect();
    if let Some(a) = active {
        if !a.is_empty() && pictures.contains(&a) {
            return Some(a.to_string());
        }
    }
    pictures.iter().find(|f| found("xl|flux|sd3", true, f)).or(pictures.first()).map(|f| f.to_string())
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

/// Sampler settings by the checkpoint's name.
pub fn sampler_for(ckpt: &str) -> SamplerSettings {
    if found("flux", true, ckpt) {
        let steps = if found("schnell", true, ckpt) { 4 } else { 20 };
        return SamplerSettings { size: 1024, steps, cfg: 1.0, sampler: "euler", scheduler: "simple" };
    }
    let size = if found("xl|sd3|pony|illustrious", true, ckpt) { 1024 } else { 512 };
    if found("turbo|lightning|hyper|lcm", true, ckpt) {
        return SamplerSettings { size, steps: 8, cfg: 2.0, sampler: "euler", scheduler: "sgm_uniform" };
    }
    SamplerSettings { size, steps: 25, cfg: 6.0, sampler: "dpmpp_2m", scheduler: "karras" }
}

/// Words added to every texture prompt.
pub const TEXTURE_WORDS: &str = "seamless tileable texture, flat top-down orthographic view, evenly lit, no shadows, no perspective, highly detailed surface";
/// Words the texture must not have.
pub const TEXTURE_NEGATIVE: &str = "perspective, horizon, vignette, border, frame, text, watermark, logo, shadows, objects, people, blurry, low quality";

fn num(x: f64) -> Value {
    Value::number(x)
}
fn txt(s: &str) -> Value {
    Value::text(s)
}
fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}
/// `["node", slot]`.
fn link(node: &str, slot: u32) -> Value {
    Value::Arr(vec![txt(node), num(f64::from(slot))])
}
fn plain(class: &str, inputs: Vec<(&str, Value)>) -> Value {
    obj(vec![("class_type", txt(class)), ("inputs", obj(inputs))])
}
fn titled(class: &str, inputs: Vec<(&str, Value)>, title: &str) -> Value {
    obj(vec![("class_type", txt(class)), ("inputs", obj(inputs)), ("_meta", obj(vec![("title", txt(title))]))])
}

fn sampler_inputs<'a>(model: Value, latent: Value, positive: &str, negative: &str, seed: f64, s: &SamplerSettings) -> Vec<(&'a str, Value)> {
    vec![
        ("model", model),
        ("positive", link(positive, 0)),
        ("negative", link(negative, 0)),
        ("latent_image", latent),
        ("seed", num(seed)),
        ("steps", num(f64::from(s.steps))),
        ("cfg", num(s.cfg)),
        ("sampler_name", txt(s.sampler)),
        ("scheduler", txt(s.scheduler)),
        ("denoise", num(1.0)),
    ]
}

/// `Math.round` (halves go up).
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// The albedo graph: checkpoint → (SeamlessTile) → KSampler → (CircularVAEDecode | VAEDecode) → SaveImage. Keys are in
/// the order JavaScript lists them (whole numbers, ascending).
pub fn albedo_graph(ckpt: &str, prompt: &str, count: f64, tiling: bool, seed: f64) -> Value {
    let s = sampler_for(ckpt);
    let mut g: Vec<(&str, Value)> = vec![("1", titled("CheckpointLoaderSimple", vec![("ckpt_name", txt(ckpt))], "Checkpoint"))];
    if tiling {
        g.push(("2", titled("SeamlessTile", vec![("model", link("1", 0)), ("tiling", txt("enable")), ("copy_model", txt("Make a copy"))], "Tile while sampling")));
    }
    let text = format!("{}, {TEXTURE_WORDS}", js::head(prompt, 1000));
    g.push(("3", titled("CLIPTextEncode", vec![("text", txt(&text)), ("clip", link("1", 1))], "Texture")));
    g.push(("4", plain("CLIPTextEncode", vec![("text", txt(TEXTURE_NEGATIVE)), ("clip", link("1", 1))])));
    let batch = js_round(count).max(1.0).min(4.0);
    let size = f64::from(s.size);
    g.push(("5", plain("EmptyLatentImage", vec![("width", num(size)), ("height", num(size)), ("batch_size", num(batch))])));
    let model = if tiling { link("2", 0) } else { link("1", 0) };
    g.push(("6", plain("KSampler", sampler_inputs(model, link("5", 0), "3", "4", seed, &s))));
    g.push((
        "7",
        if tiling {
            plain("CircularVAEDecode", vec![("samples", link("6", 0)), ("vae", link("1", 2)), ("tiling", txt("enable"))])
        } else {
            plain("VAEDecode", vec![("samples", link("6", 0)), ("vae", link("1", 2))])
        },
    ));
    g.push(("8", plain("SaveImage", vec![("images", link("7", 0)), ("filename_prefix", txt("KesherAI/pbr"))])));
    obj(g)
}

/// The seam fix graph (core nodes only): the picture moved by half its size, the cross painted over.
pub fn seam_fix_graph(image: &str, w: u32, h: u32, ckpt: &str, prompt: &str, seed: f64) -> Value {
    let s = sampler_for(ckpt);
    let (hw, hh) = (w / 2, h / 2);
    let band = 32.0_f64.max(js_round(f64::from(w.min(h)) / 16.0) * 2.0);
    let (wf, hf, hwf, hhf) = (f64::from(w), f64::from(h), f64::from(hw), f64::from(hh));
    let crop = |x: u32, y: u32| plain("ImageCrop", vec![("image", link("10", 0)), ("width", num(hwf)), ("height", num(hhf)), ("x", num(f64::from(x))), ("y", num(f64::from(y)))]);
    let put = |dest: &str, src: &str, x: u32, y: u32| {
        plain("ImageCompositeMasked", vec![("destination", link(dest, 0)), ("source", link(src, 0)), ("x", num(f64::from(x))), ("y", num(f64::from(y))), ("resize_source", Value::Bool(false))])
    };
    let text = format!("{}, {TEXTURE_WORDS}", js::head(prompt, 1000));
    let solid = |value: f64, width: f64, height: f64| plain("SolidMask", vec![("value", num(value)), ("width", num(width)), ("height", num(height))]);
    let add = |dest: &str, src: &str, x: f64, y: f64| {
        plain("MaskComposite", vec![("destination", link(dest, 0)), ("source", link(src, 0)), ("x", num(x)), ("y", num(y)), ("operation", txt("add"))])
    };
    let encode = plain("VAEEncodeForInpaint", vec![("pixels", link("18", 0)), ("vae", link("1", 2)), ("mask", link("24", 0)), ("grow_mask_by", num(16.0))]);
    let finish = plain(
        "ImageCompositeMasked",
        vec![("destination", link("18", 0)), ("source", link("27", 0)), ("x", num(0.0)), ("y", num(0.0)), ("resize_source", Value::Bool(false)), ("mask", link("28", 0))],
    );
    obj(vec![
        ("1", plain("CheckpointLoaderSimple", vec![("ckpt_name", txt(ckpt))])),
        ("2", plain("CLIPTextEncode", vec![("text", txt(&text)), ("clip", link("1", 1))])),
        ("3", plain("CLIPTextEncode", vec![("text", txt(TEXTURE_NEGATIVE)), ("clip", link("1", 1))])),
        ("10", titled("LoadImage", vec![("image", txt(image))], "Albedo")),
        ("11", crop(hw, hh)),
        ("12", crop(0, hh)),
        ("13", crop(hw, 0)),
        ("14", crop(0, 0)),
        ("15", put("10", "11", 0, 0)),
        ("16", put("15", "12", hw, 0)),
        ("17", put("16", "13", 0, hh)),
        ("18", put("17", "14", hw, hh)),
        ("20", solid(0.0, wf, hf)),
        ("21", solid(1.0, band, hf)),
        ("22", solid(1.0, wf, band)),
        ("23", add("20", "21", hwf - band / 2.0, 0.0)),
        ("24", add("23", "22", 0.0, hhf - band / 2.0)),
        ("25", encode),
        ("26", plain("KSampler", sampler_inputs(link("1", 0), link("25", 0), "2", "3", seed, &s))),
        ("27", plain("VAEDecode", vec![("samples", link("26", 0)), ("vae", link("1", 2))])),
        ("28", plain("GrowMask", vec![("mask", link("24", 0)), ("expand", num(8.0)), ("tapered_corners", Value::Bool(true))])),
        ("29", finish),
        ("30", plain("SaveImage", vec![("images", link("29", 0)), ("filename_prefix", txt("KesherAI/pbr-fixed"))])),
    ])
}

/// Node classes a set needs that ComfyUI does not have.
pub fn missing_nodes(have: &[&str], need: &[&str]) -> Vec<String> {
    need.iter().filter(|n| !have.contains(n)).map(|n| n.to_string()).collect()
}

/// A picture as one byte per channel: grey (1), RGB (3) or RGBA (4).
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub w: usize,
    pub h: usize,
    pub ch: usize,
    pub data: Vec<u8>,
}

fn be32(b: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// Reads a PNG ComfyUI saved (8-bit grey, RGB or RGBA, not interlaced); `None` for any other.
pub fn read_picture(png: &[u8]) -> Option<Picture> {
    if be32(png, 0)? != 0x8950_4e47 {
        return None;
    }
    let (mut off, mut w, mut h, mut ch) = (8, 0, 0, 0);
    let mut idat: Vec<u8> = Vec::new();
    while off < png.len() {
        let len = be32(png, off)?;
        let kind = png.get(off + 4..off + 8)?;
        let body = png.get(off + 8..off + 8 + len)?;
        if kind == b"IHDR" {
            w = be32(body, 0)?;
            h = be32(body, 4)?;
            ch = match body.get(9)? {
                0 => 1,
                2 => 3,
                6 => 4,
                _ => 0,
            };
            if *body.get(8)? != 8 || ch == 0 || *body.get(12)? != 0 {
                return None;
            }
        } else if kind == b"IDAT" {
            idat.extend_from_slice(body);
        } else if kind == b"IEND" {
            break;
        }
        off += 12 + len;
    }
    let stride = w.checked_mul(ch)?;
    let size = (stride + 1).checked_mul(h)?;
    // zlib: two header bytes, the deflate stream, four check bytes.
    let (raw, _) = kesher_core::gzip::inflate(idat.get(2..)?, size)?;
    if raw.len() < size {
        return None;
    }
    let mut data = vec![0u8; stride * h];
    for y in 0..h {
        let f = raw[y * (stride + 1)];
        let src = y * (stride + 1) + 1;
        let row = y * stride;
        for x in 0..stride {
            let a = if x >= ch { i32::from(data[row + x - ch]) } else { 0 };
            let b = if y > 0 { i32::from(data[row - stride + x]) } else { 0 };
            let c = if x >= ch && y > 0 { i32::from(data[row - stride + x - ch]) } else { 0 };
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
            data[row + x] = (i32::from(raw[src + x]) + p) as u8;
        }
    }
    Some(Picture { w, h, ch, data })
}

/// Each pixel's lightness (Rec. 601 weights), 0-255, as 32-bit floats.
pub fn luminance(p: &Picture) -> Vec<f32> {
    (0..p.w * p.h)
        .map(|i| {
            let o = i * p.ch;
            let d = &p.data;
            if p.ch >= 3 {
                (0.299 * f64::from(d[o]) + 0.587 * f64::from(d[o + 1]) + 0.114 * f64::from(d[o + 2])) as f32
            } else {
                f32::from(d[o])
            }
        })
        .collect()
}

/// How visible the seam is where the picture meets itself when tiled (1 for a picture too small to judge).
pub fn seam_score(p: &Picture) -> f64 {
    let lum = luminance(p);
    let (w, h) = (p.w, p.h);
    if w < 4 || h < 4 {
        return 1.0;
    }
    let at = |x: usize, y: usize| f64::from(lum[y * w + x]);
    let (mut seam, mut inner, mut inner_n) = (0.0_f64, 0.0_f64, 0usize);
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

/// Seam scores above this show a seam.
pub const SEAM_LIMIT: f64 = 1.6;

/// A box blur that wraps around the edges (two passes of a running sum).
pub fn wrap_blur(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    if r < 1 {
        return src.to_vec();
    }
    let mut tmp = vec![0f32; w * h];
    let mut out = vec![0f32; w * h];
    let n = (2 * r + 1) as f64;
    let (wi, hi, ri) = (w as i64, h as i64, r as i64);
    let modulo = |v: i64, m: i64| (((v % m) + m) % m) as usize;
    for y in 0..h {
        let mut sum = 0.0_f64;
        for k in -ri..=ri {
            sum += f64::from(src[y * w + modulo(k, wi)]);
        }
        for x in 0..w {
            tmp[y * w + x] = (sum / n) as f32;
            sum += f64::from(src[y * w + modulo(x as i64 + ri + 1, wi)]) - f64::from(src[y * w + modulo(x as i64 - ri, wi)]);
        }
    }
    for x in 0..w {
        let mut sum = 0.0_f64;
        for k in -ri..=ri {
            sum += f64::from(tmp[modulo(k, hi) * w + x]);
        }
        for y in 0..h {
            out[y * w + x] = (sum / n) as f32;
            sum += f64::from(tmp[modulo(y as i64 + ri + 1, hi) * w + x]) - f64::from(tmp[modulo(y as i64 - ri, hi) * w + x]);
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
    if v.is_nan() || v < 0.0 {
        0
    } else if v > 255.0 {
        255
    } else {
        js_round(v) as u8
    }
}

/// `Math.hypot(a, b, c)` as V8 works it out (scaled by the largest, with a compensated sum).
fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    let values = [a.abs(), b.abs(), c.abs()];
    let max = values.iter().copied().fold(0.0, f64::max);
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0_f64, 0.0_f64);
    for v in values {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// The normal, roughness, AO and height maps of an albedo (every filter wraps, so they tile with it).
pub fn derive_maps(p: &Picture, strength: f64) -> DerivedMaps {
    let (w, h) = (p.w, p.h);
    let soft = wrap_blur(&luminance(p), w, h, 1.max(js_round(w as f64 / 512.0) as usize));
    let (mut lo, mut hi) = (255.0_f64, 0.0_f64);
    for &v in &soft {
        let v = f64::from(v);
        if v < lo {
            lo = v;
        }
        if v > hi {
            hi = v;
        }
    }
    let span = 1.0_f64.max(hi - lo);
    let height: Vec<f32> = soft.iter().map(|&s| (((f64::from(s) - lo) / span) * 255.0) as f32).collect();
    let (wi, hn) = (w as i64, h as i64);
    let at = |x: i64, y: i64| f64::from(height[(((y + hn) % hn) * wi + ((x + wi) % wi)) as usize]) / 255.0;
    let mut normal = vec![0u8; w * h * 3];
    let mut rough = vec![0u8; w * h];
    let mut height_px = vec![0u8; w * h];
    for y in 0..hn {
        for x in 0..wi {
            let dx = at(x + 1, y - 1) + 2.0 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x - 1, y) - at(x - 1, y + 1);
            let dy = at(x - 1, y + 1) + 2.0 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x, y - 1) - at(x + 1, y - 1);
            let nx = -dx * strength;
            let ny = dy * strength;
            let len = hypot3(nx, ny, 1.0);
            let i = (y * wi + x) as usize;
            normal[i * 3] = clamp8((nx / len) * 127.5 + 127.5);
            normal[i * 3 + 1] = clamp8((ny / len) * 127.5 + 127.5);
            normal[i * 3 + 2] = clamp8((1.0 / len) * 127.5 + 127.5);
            rough[i] = clamp8(0.6 * 255.0 + 0.35 * (128.0 - f64::from(height[i])));
            height_px[i] = clamp8(f64::from(height[i]));
        }
    }
    let around = wrap_blur(&height, w, h, 4.max(js_round(w as f64 / 64.0) as usize));
    let ao: Vec<u8> = (0..w * h).map(|i| clamp8(255.0 - 2.5 * 0.0_f64.max(f64::from(around[i]) - f64::from(height[i])))).collect();
    DerivedMaps { normal: encode_png(w, h, 3, &normal), roughness: encode_png(w, h, 1, &rough), ao: encode_png(w, h, 1, &ao), height: encode_png(w, h, 1, &height_px) }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for &b in bytes {
        c ^= u32::from(b);
        for _ in 0..8 {
            c = if c & 1 == 1 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
        }
    }
    c ^ 0xffff_ffff
}

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &x in bytes {
        a = (a + u32::from(x)) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

/// Writes an 8-bit PNG (no filter per row; the zlib stream holds stored blocks).
///
/// `ch` is 1 (grey), 3 (RGB) or 4 (RGBA); `data` the pixels, row by row.
pub fn encode_png(w: usize, h: usize, ch: usize, data: &[u8]) -> Vec<u8> {
    let row = w * ch;
    let mut raw = vec![0u8; (row + 1) * h];
    for y in 0..h {
        raw[y * (row + 1) + 1..(y + 1) * (row + 1)].copy_from_slice(&data[y * row..(y + 1) * row]);
    }
    let mut z = vec![0x78, 0x01];
    let blocks: Vec<&[u8]> = if raw.is_empty() { vec![&raw[..]] } else { raw.chunks(65535).collect() };
    let last = blocks.len() - 1;
    for (i, block) in blocks.iter().enumerate() {
        z.push(u8::from(i == last));
        z.extend_from_slice(&(block.len() as u16).to_le_bytes());
        z.extend_from_slice(&(!(block.len() as u16)).to_le_bytes());
        z.extend_from_slice(block);
    }
    z.extend_from_slice(&adler32(&raw).to_be_bytes());
    let chunk = |kind: &[u8; 4], body: &[u8]| {
        let mut out = (body.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        let crc = crc32(&out[4..]);
        out.extend_from_slice(&crc.to_be_bytes());
        out
    };
    let mut ihdr = (w as u32).to_be_bytes().to_vec();
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, if ch == 1 { 0 } else if ch == 3 { 2 } else { 6 }, 0, 0, 0]);
    let mut out = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    out.extend(chunk(b"IHDR", &ihdr));
    out.extend(chunk(b"IDAT", &z));
    out.extend(chunk(b"IEND", &[]));
    out
}

/// A material's name from the request's first words: at most three, letters and digits only; "Texture" for none.
pub fn material_name(prompt: &str) -> String {
    // `[^\p{L}\p{N} ]+` becomes one space.
    let mut spaced = String::new();
    let mut gap = false;
    for c in prompt.chars() {
        if c == ' ' || found(r"^[\p{L}\p{N}]$", false, c.encode_utf8(&mut [0u8; 4])) {
            spaced.push(c);
            gap = false;
        } else {
            if !gap {
                spaced.push(' ');
            }
            gap = true;
        }
    }
    let words: Vec<&str> =
        spaced.split(js::js_space).filter(|x| js::len(x) > 1 && !found("^(a|an|the|of|with|and|seamless|tileable|texture|pbr|material)$", true, x)).collect();
    let name: Vec<String> = words
        .iter()
        .take(3)
        .map(|x| {
            let mut cs = x.chars();
            let first = cs.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
            first + &cs.as_str().to_lowercase()
        })
        .collect();
    if name.is_empty() {
        "Texture".to_string()
    } else {
        name.join(" ")
    }
}
