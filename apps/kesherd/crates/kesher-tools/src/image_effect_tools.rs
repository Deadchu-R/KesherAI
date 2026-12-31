//! Whole-picture effects on RGBA pixels, with loading and saving supplied by the caller.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

use crate::{pictures::{self, Format, Picture}, registry};

/// The note shown when the tool is offered.
pub const EFFECT_IMAGE_NOTE: &str = "effect_image sharpens (unsharp), adds a vignette, film grain, a lens blur or a tilt-shift (miniature) look to a whole picture and saves a new version; the user can do the same, live and with a mask, as effect layers in the picture editor's Layers tab.";

/// Most effects one call applies.
pub const MAX_EFFECTS: usize = 6;
const MAX_FILE_BYTES: usize = 40 * 1024 * 1024;
const MAX_PIXELS: u64 = 4096 * 4096;
const KINDS: [&str; 6] = ["unsharp", "vignette", "grain", "lensblur", "tiltshift", "blur"];

/// The loaded image and the optional asset it will be versioned from.
pub struct SourcePicture {
    pub data: Vec<u8>,
    pub parent: Option<ParentAsset>,
    pub too_big: bool,
}

/// An existing image asset and its metadata.
pub struct ParentAsset {
    pub id: String,
    pub meta: Value,
}

/// The caller's asset store and workspace-scoped picture loading.
pub trait ImageIo {
    /// Looks up an asset ID or reads a file within the supplied workspace.
    fn load(&self, reference: &str, workspace: Option<&str>) -> Result<Option<SourcePicture>, String>;
    /// Writes a new picture and returns its asset ID.
    fn save(&self, bytes: &[u8], mime: &str, meta: Value) -> Result<String, String>;
}

/// Decodes RGBA and encodes PNG. An absent result means the codec is unavailable.
pub trait PixelCodec {
    fn decode(&self, bytes: &[u8]) -> Result<Option<Picture>, String>;
    fn encode(&self, picture: &Picture) -> Result<Option<Vec<u8>>, String>;
}

struct SharedCodec;

impl PixelCodec for SharedCodec {
    fn decode(&self, bytes: &[u8]) -> Result<Option<Picture>, String> {
        pictures::decode(bytes).map(Some).map_err(String::from)
    }

    fn encode(&self, picture: &Picture) -> Result<Option<Vec<u8>>, String> {
        picture.encode(Format::Png).map(Some).map_err(String::from)
    }
}

/// A callable tool that uses the existing effect_image spec.
pub struct EffectImageTool<'a> {
    pub definition: registry::Tool,
    io: &'a dyn ImageIo,
    codec: &'a dyn PixelCodec,
}

/// Builds the tool with the shared picture codec by default.
pub fn effect_image_tool<'a>(io: &'a dyn ImageIo, codec: Option<&'a dyn PixelCodec>) -> EffectImageTool<'a> {
    EffectImageTool {
        definition: registry::own("effect_image").expect("effect_image is in the registry"),
        io,
        codec: codec.unwrap_or(&SharedCodec),
    }
}

impl EffectImageTool<'_> {
    /// Applies the requested effects and saves a new picture.
    pub fn run(&self, input: &Value, workspace: Option<&str>) -> Result<Value, String> {
        effect_image(input, self.io, self.codec, workspace)
    }
}

fn answer(text: impl Into<String>) -> Value {
    Value::Obj(vec![("output".into(), Value::text(text))])
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|item| match item {
            Value::Null => String::new(),
            item => js_string(item),
        }).collect::<Vec<_>>().join(","),
        Value::Num(_) => match Value::number(value.as_f64().unwrap_or(f64::NAN)) {
            Value::Num(number) => number,
            _ => if value.as_f64().is_some_and(|number| number < 0.0) { "-Infinity" } else { "Infinity" }.into(),
        },
        value => value.write(),
    }
}

fn reference(input: &Value) -> String {
    static PATTERNS: OnceLock<(RegexMatcher, RegexMatcher)> = OnceLock::new();
    let (prefix, suffix) = PATTERNS.get_or_init(|| (
        js::pattern(r"^\[?Attached:{S}*", true),
        js::pattern(r"\]$", false),
    ));
    let raw = match input.get("image") {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    };
    let raw = prefix.find(raw.as_bytes()).expect("fixed pattern")
        .map_or(raw.as_str(), |m| &raw[m.end()..]);
    let raw = suffix.find(raw.as_bytes()).expect("fixed pattern").map_or(raw, |m| &raw[..m.start()]);
    js::trim(raw).into()
}

fn version_meta(parent: Option<ParentAsset>, kinds: &[&str]) -> Value {
    let mut fields = Vec::new();
    let mut version = 1.0;
    if let Some(parent) = parent {
        if let Some(prompt) = parent.meta.get("prompt").and_then(Value::as_str) {
            fields.push(("prompt".into(), Value::text(prompt)));
        }
        version = parent.meta.get("version").and_then(Value::as_f64).unwrap_or(1.0) + 1.0;
        fields.push(("parent".into(), Value::text(parent.id)));
    }
    fields.extend([
        ("version".into(), Value::number(version)),
        ("op".into(), Value::text("effect")),
        ("effects".into(), Value::Arr(kinds.iter().map(|kind| Value::text(*kind)).collect())),
    ]);
    Value::Obj(fields)
}

fn too_many_pixels(width: u32, height: u32) -> bool {
    u64::from(width) * u64::from(height) > MAX_PIXELS
}

/// Applies a validated list of effects in order and returns the tool's text and any new asset ID.
pub fn effect_image(
    input: &Value, io: &dyn ImageIo, codec: &dyn PixelCodec, workspace: Option<&str>,
) -> Result<Value, String> {
    let kinds = KINDS.join(", ");
    let Some(Value::Arr(list)) = input.get("effects").filter(|v| matches!(v, Value::Arr(list) if !list.is_empty())) else {
        return Ok(answer(format!("Give effects: a list of {{kind, ...settings}}, kind one of {kinds}.")));
    };
    if list.len() > MAX_EFFECTS {
        return Ok(answer(format!("At most {MAX_EFFECTS} effects per call.")));
    }
    let mut effects = Vec::new();
    for raw in list {
        let Some(effect) = Effect::clean(raw) else {
            return Ok(answer(format!("Unknown effect. Each needs a kind: {kinds}.")));
        };
        if effect.params[0] != 0.0 {
            effects.push(effect);
        }
    }
    if effects.is_empty() {
        return Ok(answer("Nothing to do: every effect was at zero strength."));
    }
    let reference = reference(input);
    let source = if reference.is_empty() { None } else { io.load(&reference, workspace)? };
    let Some(source) = source else {
        return Ok(answer(format!("No picture at \"{reference}\". Give the id of a picture shown in the chat, or a file in this chat's folder.")));
    };
    if source.too_big || source.data.len() > MAX_FILE_BYTES {
        return Ok(answer("The picture is too big for effects (over 40 MB)."));
    }
    if let Some((width, height)) = pictures::size(&source.data).ok().filter(|&(w, h)| too_many_pixels(w, h)) {
        return Ok(answer(format!("The picture is too big ({width} x {height}); the most is about 4096 x 4096.")));
    }
    let mut picture = match codec.decode(&source.data) {
        Ok(Some(picture)) => picture,
        Ok(None) => return Ok(answer("No effect applied: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's effect layers still work.")),
        Err(error) => return Ok(answer(format!("No effect applied: {error}"))),
    };
    if too_many_pixels(picture.width, picture.height) {
        return Ok(answer("The picture is too big; the most is about 4096 x 4096."));
    }
    if picture.width == 0 || picture.height == 0
        || picture.rgba.len() != picture.width as usize * picture.height as usize * 4
    {
        return Ok(answer("No effect applied: invalid RGBA picture."));
    }
    for effect in &effects {
        effect.apply(&mut picture);
    }
    let png = match codec.encode(&picture) {
        Ok(Some(png)) => png,
        Ok(None) => return Ok(answer("No effect applied: the picture engine (sharp) is not available on this computer.")),
        Err(error) => return Ok(answer(format!("No effect applied: {error}"))),
    };
    let kinds: Vec<_> = effects.iter().map(|effect| KINDS[effect.kind]).collect();
    let id = io.save(&png, "image/png", version_meta(source.parent, &kinds))?;
    Ok(Value::Obj(vec![
        ("output".into(), Value::text(format!(
            "Applied {} as a new version; the original is kept. The user can see it (id: {id}).", kinds.join(", ")
        ))),
        ("assetIds".into(), Value::Arr(vec![Value::text(id)])),
    ]))
}

struct Slider(&'static str, f64, f64, f64, f64);

const SLIDERS: [&[Slider]; 6] = [
    &[Slider("amount", 0., 500., 1., 100.), Slider("radius", 0.1, 20., 0.1, 1.5), Slider("threshold", 0., 100., 1., 0.)],
    &[Slider("amount", -100., 100., 1., 50.), Slider("size", 0., 100., 1., 50.), Slider("feather", 0., 100., 1., 60.), Slider("roundness", 0., 100., 1., 0.)],
    &[Slider("amount", 0., 100., 1., 25.), Slider("size", 1., 10., 0.5, 1.5), Slider("colour", 0., 100., 1., 0.), Slider("seed", 1., 999., 1., 1.)],
    &[Slider("radius", 0., 60., 1., 12.)],
    &[Slider("radius", 0., 60., 1., 14.), Slider("center", 0., 100., 1., 50.), Slider("band", 0., 100., 1., 25.), Slider("feather", 0., 100., 1., 50.), Slider("angle", -90., 90., 1., 0.)],
    &[Slider("radius", 0., 60., 0.5, 4.)],
];

fn number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(value) => f64::from(u8::from(*value)),
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        Value::Str(_) | Value::Arr(_) => {
            let text = js_string(value);
            let text = js::trim(&text);
            if text.is_empty() {
                return 0.0;
            }
            for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
                if text.get(..2).is_some_and(|start| start.eq_ignore_ascii_case(prefix)) {
                    let digits = &text[2..];
                    if digits.is_empty() {
                        return f64::NAN;
                    }
                    return digits.chars().try_fold(0.0, |n, c| c.to_digit(radix).map(|digit| {
                        n * f64::from(radix) + f64::from(digit)
                    })).unwrap_or(f64::NAN);
                }
            }
            text.parse().unwrap_or(f64::NAN)
        }
        Value::Obj(_) => f64::NAN,
    }
}

struct Effect {
    kind: usize,
    params: [f64; 5],
}

impl Effect {
    fn clean(raw: &Value) -> Option<Self> {
        let kind = raw.get("kind")?.as_str()?;
        let kind = KINDS.iter().position(|name| *name == kind)?;
        let mut params = [0.0; 5];
        for (param, &Slider(key, min, max, step, default)) in params.iter_mut().zip(SLIDERS[kind]) {
            let v = raw.get(key).map_or(f64::NAN, number);
            *param = if v.is_finite() {
                let snapped = ((v.clamp(min, max) - min) / step).round() * step + min;
                ((snapped * 1000.0).round() / 1000.0).clamp(min, max)
            } else {
                default
            };
        }
        Some(Self { kind, params })
    }

    fn apply(&self, picture: &mut Picture) {
        let [a, b, c, d, e] = self.params;
        match KINDS[self.kind] {
            "unsharp" => unsharp(picture, a, b, c),
            "vignette" => vignette(picture, a, b, c, d),
            "grain" => grain(picture, a, b, c, d as u32),
            // With no mask the lens blur selects its full-radius level for every pixel.
            "lensblur" | "blur" => blur(picture, a, None),
            "tiltshift" => {
                let map = tilt_map(picture, b, c, d, e);
                blur(picture, a, Some(&map));
            }
            _ => unreachable!(),
        }
    }
}

fn byte(value: f64) -> u8 {
    value.clamp(0.0, 255.0).round_ties_even() as u8
}

fn smooth(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

fn vignette(picture: &mut Picture, amount: f64, size: f64, feather: f64, roundness: f64) {
    let width = picture.width as usize;
    let cx = f64::from(picture.width) / 2.0;
    let cy = f64::from(picture.height) / 2.0;
    let half = cx.hypot(cy);
    let roundness = roundness / 100.0;
    let rx = cx + (half - cx) * roundness;
    let ry = cy + (half - cy) * roundness;
    let corner = (cx / rx).hypot(cy / ry);
    let start = size / 100.0;
    let ramp = (feather / 100.0).max(0.02);
    let amount = amount / 100.0;
    for (i, pixel) in picture.rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let dx = ((i % width) as f64 + 0.5 - cx) / rx;
        let dy = ((i / width) as f64 + 0.5 - cy) / ry;
        let distance = dx.hypot(dy) / corner;
        let t = smooth(((distance - start) / ramp).clamp(0.0, 1.0));
        for channel in &mut pixel[..3] {
            let v = f64::from(*channel);
            *channel = byte(if amount > 0.0 { v * (1.0 - amount * t) } else { v + (255.0 - v) * (-amount * t) });
        }
    }
}

fn hash(x: u32, y: u32, seed: u32) -> f64 {
    let h = x.wrapping_mul(374761393)
        .wrapping_add(y.wrapping_mul(668265263))
        .wrapping_add(seed.wrapping_mul(2147483647));
    let h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    f64::from(h ^ (h >> 16)) / 4294967296.0
}

fn grain(picture: &mut Picture, amount: f64, size: f64, colour: f64, seed: u32) {
    let amp = amount * 0.6;
    let colour = colour / 100.0;
    let width = picture.width as usize;
    for (i, pixel) in picture.rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = ((i % width) as f64 / size, (i / width) as f64 / size);
        let (gx, gy) = (x as u32, y as u32);
        let (tx, ty) = (x - f64::from(gx), y - f64::from(gy));
        let noise = |channel| {
            let seed = seed * 3 + channel;
            let at = |x, y| ((hash(x, y, seed) + hash(x, y, seed + 7919) + hash(x, y, seed + 104729)) - 1.5) * 2.0;
            if size <= 1.01 {
                return at(gx, gy);
            }
            let top = at(gx, gy) * (1.0 - tx) + at(gx + 1, gy) * tx;
            let bottom = at(gx, gy + 1) * (1.0 - tx) + at(gx + 1, gy + 1) * tx;
            top * (1.0 - ty) + bottom * ty
        };
        let lum = (0.299 * f64::from(pixel[0]) + 0.587 * f64::from(pixel[1]) + 0.114 * f64::from(pixel[2])) / 255.0;
        let weight = 1.0 - 0.7 * (2.0 * lum - 1.0).powi(2);
        let mono = noise(0) * (1.0 - colour);
        for (c, channel) in pixel[..3].iter_mut().enumerate() {
            let coloured = if colour == 0.0 { 0.0 } else { noise(c as u32 + 1) };
            *channel = byte(f64::from(*channel) + (amp * weight) * (mono + coloured * colour));
        }
    }
}

fn box_line(plane: &mut [f32], start: usize, step: usize, radius: usize, tmp: &mut [f32]) {
    let size = (2 * radius + 1) as f64;
    let mut sum: f64 = (0..(radius + 1).min(tmp.len())).map(|i| f64::from(plane[start + i * step])).sum();
    for i in 0..tmp.len() {
        tmp[i] = (sum / size) as f32;
        if i >= radius {
            sum -= f64::from(plane[start + (i - radius) * step]);
        }
        let incoming = i + radius + 1;
        if incoming < tmp.len() {
            sum += f64::from(plane[start + incoming * step]);
        }
    }
    for (i, value) in tmp.iter().enumerate() {
        plane[start + i * step] = *value;
    }
}

fn blur_edge(plane: &[f32], width: usize, height: usize, sigma: f64) -> Vec<f32> {
    let radius = sigma.round() as usize;
    if radius == 0 {
        return plane.to_vec();
    }
    let pad = 3 * radius + 2;
    let (pw, ph) = (width + 2 * pad, height + 2 * pad);
    let mut padded = vec![0.0; pw * ph];
    for (y, row) in padded.chunks_exact_mut(pw).enumerate() {
        let sy = y.saturating_sub(pad).min(height - 1) * width;
        for (x, value) in row.iter_mut().enumerate() {
            *value = plane[sy + x.saturating_sub(pad).min(width - 1)];
        }
    }
    let mut tmp = vec![0.0; pw.max(ph)];
    for _ in 0..3 {
        for y in 0..ph {
            box_line(&mut padded, y * pw, 1, radius, &mut tmp[..pw]);
        }
        for x in 0..pw {
            box_line(&mut padded, x, pw, radius, &mut tmp[..ph]);
        }
    }
    let mut result = Vec::with_capacity(plane.len());
    for y in pad..pad + height {
        result.extend_from_slice(&padded[y * pw + pad..y * pw + pad + width]);
    }
    result
}

fn unsharp(picture: &mut Picture, amount: f64, radius: f64, threshold: f64) {
    let strength = amount / 100.0;
    let (pixels, _) = picture.rgba.as_chunks_mut::<4>();
    for c in 0..3 {
        let plane: Vec<_> = pixels.iter().map(|pixel| f32::from(pixel[c])).collect();
        let blurred = blur_edge(&plane, picture.width as usize, picture.height as usize, radius);
        for ((pixel, original), blurred) in pixels.iter_mut().zip(plane).zip(blurred) {
            let delta = f64::from(original) - f64::from(blurred);
            if delta.abs() >= threshold {
                pixel[c] = byte(f64::from(original) + delta * strength);
            }
        }
    }
}

fn tilt_map(picture: &Picture, center: f64, band: f64, feather: f64, angle: f64) -> Vec<f32> {
    let width = picture.width as usize;
    let height = f64::from(picture.height);
    let angle = angle * std::f64::consts::PI / 180.0;
    let (nx, ny) = (-angle.sin(), angle.cos());
    let (cx, cy) = (width as f64 / 2.0, (center / 100.0) * height);
    let half = (band / 100.0) * height * 0.5;
    let ramp = ((feather / 100.0) * height).max(1.0);
    (0..picture.rgba.len() / 4).map(|i| {
        let distance = (((i % width) as f64 - cx) * nx + ((i / width) as f64 - cy) * ny).abs();
        smooth(((distance - half) / ramp).clamp(0.0, 1.0)) as f32
    }).collect()
}

fn blur(picture: &mut Picture, radius: f64, map: Option<&[f32]>) {
    if radius < 0.5 {
        return;
    }
    let (width, height) = (picture.width as usize, picture.height as usize);
    let (pixels, _) = picture.rgba.as_chunks_mut::<4>();
    let mut planes: [Vec<f32>; 4] = std::array::from_fn(|_| Vec::with_capacity(width * height));
    for pixel in pixels.iter() {
        let alpha = f64::from(pixel[3]) / 255.0;
        for c in 0..3 {
            planes[c].push((f64::from(pixel[c]) * alpha) as f32);
        }
        planes[3].push(alpha as f32);
    }
    let level = |sigma| planes.each_ref().map(|plane| blur_edge(plane, width, height, sigma));
    let full = level(radius);
    if let Some(map) = map {
        let first = level(radius / 3.0);
        let second = level(radius * 2.0 / 3.0);
        let levels = [planes, first, second, full];
        for (i, pixel) in pixels.iter_mut().enumerate() {
            let t = f64::from(map[i]).clamp(0.0, 1.0) * 3.0;
            let k = (t.floor() as usize).min(2);
            let f = t - k as f64;
            write_pixel(pixel, |c| f64::from(levels[k][c][i]) * (1.0 - f) + f64::from(levels[k + 1][c][i]) * f);
        }
    } else {
        for (i, pixel) in pixels.iter_mut().enumerate() {
            write_pixel(pixel, |c| f64::from(full[c][i]));
        }
    }
}

fn write_pixel(pixel: &mut [u8], channel: impl Fn(usize) -> f64) {
    let alpha = channel(3);
    if alpha <= 1e-4 {
        pixel[3] = 0;
        return;
    }
    for (c, value) in pixel[..3].iter_mut().enumerate() {
        *value = byte(channel(c) / alpha);
    }
    pixel[3] = byte(alpha * 255.0);
}
