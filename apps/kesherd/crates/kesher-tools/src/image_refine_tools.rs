//! Refine a cut-out picture's edge and save it as a new version.

use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

use crate::pictures::{self, Format, Picture};

pub const MAX_BRUSH_POINTS: usize = 2000;
pub const MAX_REFINE_PIXELS: u64 = 12_000_000;
pub const MAX_RADIUS: u32 = 64;
pub const REFINE_EDGE_NOTE: &str = "refine_edge cleans the soft or jagged edge of a cut-out picture with transparency (radius, detail, shift, contrast, decontaminate; optionally only where a brush stroke passed) and saves a new picture; the user can do the same in the picture editor (Layer > Refine edge).";

const ASSET_FILE_MAX: usize = 40 * 1024 * 1024;

fn string(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|v| if *v == Value::Null { String::new() } else { string(v) }).collect::<Vec<_>>().join(","),
        Value::Num(_) => value.as_f64().map(Value::number).unwrap_or(Value::Null).write(),
        _ => value.write(),
    }
}

fn number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => u8::from(*b).into(),
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        _ => {
            let text = string(value);
            let text = js::trim(&text);
            if text.is_empty() {
                return 0.0;
            }
            for (lower, upper, radix) in [("0x", "0X", 16), ("0o", "0O", 8), ("0b", "0B", 2)] {
                if let Some(digits) = text.strip_prefix(lower).or_else(|| text.strip_prefix(upper)) {
                    if digits.is_empty() {
                        return f64::NAN;
                    }
                    return digits.chars().try_fold(0.0, |n, c| {
                        c.to_digit(radix).map(|digit| n * f64::from(radix) + f64::from(digit))
                    }).unwrap_or(f64::NAN);
                }
            }
            text.parse().unwrap_or(f64::NAN)
        }
    }
}

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

#[derive(Clone, Copy, Debug)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug)]
pub struct Brush {
    pub points: Vec<Point>,
    pub size: f64,
    pub hardness: f64,
}

impl Brush {
    /// The parsed stroke in the same member order as the TypeScript tool.
    pub fn to_value(&self) -> Value {
        let points = self.points.iter().map(|p| object([
            ("x", Value::number(p.x)), ("y", Value::number(p.y)),
        ])).collect();
        object([("points", Value::Arr(points)), ("size", Value::number(self.size)), ("hardness", Value::number(self.hardness))])
    }
}

/// Reads a stroke from the untrusted tool input.
pub fn parse_brush(value: &Value) -> Result<Brush, String> {
    if !matches!(value, Value::Obj(_) | Value::Arr(_)) {
        return Err("brush is an object: { points: [[x, y], ...], size, hardness }.".into());
    }
    let Some(Value::Arr(points)) = value.get("points").filter(|points| {
        matches!(points, Value::Arr(points) if (1..=MAX_BRUSH_POINTS).contains(&points.len()))
    }) else {
        return Err(format!("brush.points is a list of 1 to {MAX_BRUSH_POINTS} [x, y] points in pixels."));
    };
    const BAD_POINT: &str = "Every brush point is [x, y] in pixels.";
    let points = points.iter().map(|point| {
        let Value::Arr(point) = point else { return Err(BAD_POINT) };
        let [x, y, ..] = point.as_slice() else { return Err(BAD_POINT) };
        let (x, y) = (number(x), number(y));
        if x.is_finite() && y.is_finite() { Ok(Point { x, y }) } else { Err(BAD_POINT) }
    }).collect::<Result<Vec<_>, _>>()?;
    let size = value.get("size").map_or(40.0, number);
    let hardness = value.get("hardness").map_or(0.5, number);
    if !(2.0..=800.0).contains(&size) {
        return Err("brush.size is a number from 2 to 800 pixels.".into());
    }
    if !(0.0..=1.0).contains(&hardness) {
        return Err("brush.hardness is a number from 0 to 1.".into());
    }
    Ok(Brush { points, size, hardness })
}

pub struct Parent {
    pub id: String,
    pub meta: Option<Value>,
}

pub struct Source {
    pub data: Vec<u8>,
    pub parent: Option<Parent>,
    pub too_big: bool,
}

/// Asset and workspace I/O supplied by the caller. File references are confined to the chat's workspace.
pub trait RefineIo {
    fn load(&self, reference: &str, workspace: Option<&str>) -> Result<Option<Source>, String>;
    fn save(&self, data: Vec<u8>, mime: &str, meta: Value) -> Result<String, String>;
}

/// Header, decode, and encode operations. A missing engine returns `Ok(None)`.
pub trait PixelCodec {
    fn size(&self, bytes: &[u8]) -> Option<(u32, u32)> {
        pictures::size(bytes).ok()
    }
    fn decode(&self, bytes: &[u8]) -> Result<Option<Picture>, String>;
    fn encode_png(&self, picture: &Picture) -> Result<Option<Vec<u8>>, String>;
}

pub struct PictureCodec;

impl PixelCodec for PictureCodec {
    fn decode(&self, bytes: &[u8]) -> Result<Option<Picture>, String> {
        pictures::decode(bytes).map(Some).map_err(String::from)
    }

    fn encode_png(&self, picture: &Picture) -> Result<Option<Vec<u8>>, String> {
        picture.encode(Format::Png).map(Some).map_err(String::from)
    }
}

/// The loaded editor's capabilities.
pub struct RefineApi {
    pub max_radius: u32,
    pub brush_available: bool,
}

impl Default for RefineApi {
    fn default() -> Self {
        Self { max_radius: MAX_RADIUS, brush_available: true }
    }
}

struct Options {
    radius: usize,
    detail: f64,
    shift: f64,
    contrast: f64,
    decontaminate: bool,
}

fn options(input: &Value, api: &RefineApi) -> Result<Options, String> {
    let mut values = [6.0, 0.7, 0.0, 0.3];
    let ranges = [("radius", 1, api.max_radius as i64), ("detail", 0, 1), ("shift", -1, 1), ("contrast", 0, 1)];
    for ((key, lo, hi), option) in ranges.into_iter().zip(&mut values) {
        if let Some(value) = input.get(key) {
            *option = number(value);
            if !(lo as f64..=hi as f64).contains(option) {
                return Err(format!("{key} is a number from {lo} to {hi}."));
            }
        }
    }
    let [radius, detail, shift, contrast] = values;
    Ok(Options {
        radius: radius.min(f64::from(MAX_RADIUS)).round() as usize,
        detail, shift, contrast, decontaminate: input.get("decontaminate") != Some(&Value::Bool(false)),
    })
}

fn reference(input: &Value) -> String {
    static PREFIX: LazyLock<RegexMatcher> = LazyLock::new(|| {
        // JavaScript's non-Unicode case folding and exact whitespace class.
        js::pattern(r"(?-u:^\[?Attached:)[\t\x0B\x0C\r\n\x20\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]*", true)
    });
    static SUFFIX: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\]$", false));
    let text = input.get("image").filter(|v| **v != Value::Null).map(string).unwrap_or_default();
    let start = PREFIX.find(text.as_bytes()).expect("fixed pattern").map_or(0, |m| m.end());
    let text = &text[start..];
    let end = SUFFIX.find(text.as_bytes()).expect("fixed pattern").map_or(text.len(), |m| m.start());
    js::trim(&text[..end]).into()
}

fn metadata(parent: Option<Parent>, changed: usize) -> Value {
    let mut fields = Vec::new();
    let mut version = 1.0;
    if let Some(parent) = parent {
        if let Some(meta) = parent.meta {
            if let Some(prompt) = meta.get("prompt").and_then(Value::as_str) {
                fields.push(("prompt".into(), Value::text(prompt)));
            }
            version = meta.get("version").and_then(Value::as_f64).unwrap_or(1.0);
        }
        version += 1.0;
        fields.push(("parent".into(), Value::text(parent.id)));
    }
    fields.extend([("version".into(), Value::number(version)), ("op".into(), Value::text("refine")),
        ("pixels".into(), Value::number(changed as f64))]);
    Value::Obj(fields)
}

fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

fn too_many_pixels(width: u32, height: u32) -> bool {
    u64::from(width) * u64::from(height) > MAX_REFINE_PIXELS
}

/// Runs the tool using the loaded editor, without changing the source asset.
pub fn refine_edge(input: &Value, io: &dyn RefineIo, api: &RefineApi, codec: &dyn PixelCodec, workspace: Option<&str>) -> Result<Value, String> {
    let opts = match options(input, api) {
        Ok(opts) => opts,
        Err(error) => return Ok(output(error)),
    };
    let brush = match input.get("brush").map(parse_brush).transpose() {
        Ok(brush) => brush,
        Err(error) => return Ok(output(error)),
    };
    if brush.is_some() && !api.brush_available {
        return Ok(output("The refine brush is not available in this version of the picture editor."));
    }
    let reference = reference(input);
    let source = if reference.is_empty() { None } else { io.load(&reference, workspace)? };
    let Some(source) = source else {
        return Ok(output(format!("No picture at \"{reference}\". Give the id of a picture shown in the chat, or a file in this chat's folder.")));
    };
    if source.too_big || source.data.len() > ASSET_FILE_MAX {
        return Ok(output("The picture is too big to refine (over 40 MB)."));
    }
    if let Some((width, height)) = codec.size(&source.data).filter(|&(w, h)| too_many_pixels(w, h)) {
        return Ok(output(format!("The picture is too big ({width} x {height}); the most is about 12 megapixels.")));
    }
    let mut picture = match codec.decode(&source.data) {
        Ok(Some(picture)) => picture,
        Ok(None) => return Ok(output("Not refined: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's Refine edge still works.")),
        Err(error) => return Ok(output(format!("Not refined: {error}"))),
    };
    if too_many_pixels(picture.width, picture.height) {
        return Ok(output("The picture is too big; the most is about 12 megapixels."));
    }
    let (w, h) = (picture.width as usize, picture.height as usize);
    if picture.rgba.len() != w * h * 4 {
        return Ok(output("Not refined: The decoded picture has invalid RGBA data."));
    }
    let changed = if let Some(brush) = brush {
        let Some(changed) = refine_brush(&mut picture.rgba, w, h, &brush, &opts) else {
            return Ok(output("The brush stroke is outside the picture."));
        };
        changed
    } else {
        refine_pixels(&mut picture.rgba, w, h, &opts)
    };
    if changed == 0 {
        return Ok(output("Nothing changed: the picture has no soft edge to refine (it needs transparency, for example a cut-out)."));
    }
    let png = match codec.encode_png(&picture) {
        Ok(Some(png)) => png,
        Ok(None) => return Ok(output("Not refined: the picture engine (sharp) is not available on this computer.")),
        Err(error) => return Ok(output(format!("Not refined: {error}"))),
    };
    let id = io.save(png, "image/png", metadata(source.parent, changed))?;
    Ok(object([
        ("output", Value::text(format!("Refined the edge ({changed} pixels changed) as a new version; the original is kept. The user can see it (id: {id})."))),
        ("assetIds", Value::Arr(vec![Value::text(id)])),
    ]))
}

/// A library-only tool with a lazy editor loader and an optional codec override.
pub struct RefineEdgeTool<'a> {
    io: &'a dyn RefineIo,
    load: &'a dyn Fn() -> Result<RefineApi, String>,
    codec: &'a dyn PixelCodec,
}

pub fn refine_edge_tool<'a>(
    io: &'a dyn RefineIo,
    load: &'a dyn Fn() -> Result<RefineApi, String>,
    codec: Option<&'a dyn PixelCodec>,
) -> RefineEdgeTool<'a> {
    RefineEdgeTool { io, load, codec: codec.unwrap_or(&PictureCodec) }
}

impl RefineEdgeTool<'_> {
    /// The safe tool definition, with the editor's input schema.
    pub fn definition(&self) -> Value {
        Value::parse(r#"{
          "risk": "safe",
          "spec": {
            "name": "refine_edge",
            "description": "Clean the edge of a cut-out picture (one with transparency, such as the result of remove_background): snaps the soft or jagged edge to the real edge, optionally moves it in or out or makes it harder, and removes old background colour from the rim. Saves a NEW picture; the original is kept.",
            "inputSchema": {
              "type": "object",
              "properties": {
                "image": {"type": "string", "description": "The picture: the id of a picture shown in the chat, or a file in this chat's folder."},
                "radius": {"type": "number", "description": "How far from the edge to look, 1-64 pixels (default 6)."},
                "detail": {"type": "number", "description": "0-1: 1 follows every edge of the picture, 0 is smoother (default 0.7)."},
                "shift": {"type": "number", "description": "-1 to 1: negative takes the edge in (removes a fringe), positive lets it out (default 0)."},
                "contrast": {"type": "number", "description": "0-1: a harder edge (default 0.3)."},
                "decontaminate": {"type": "boolean", "description": "Replace the rim's colour by the nearby solid colour (default true)."},
                "brush": {
                  "type": "object",
                  "description": "Refine only where a brush stroke passed (the picture editor's Refine brush): points are [x, y] in picture pixels (a tap is one point), size is the brush diameter in pixels (2-800, default 40), hardness 0-1 (default 0.5). Leave out to refine the whole edge.",
                  "properties": {"points": {"type": "array", "items": {"type": "array", "items": {"type": "number"}}}, "size": {"type": "number"}, "hardness": {"type": "number"}},
                  "required": ["points"]
                }
              },
              "required": ["image"]
            }
          }
        }"#).expect("fixed refine_edge definition")
    }

    pub fn run(&self, input: &Value, workspace: Option<&str>) -> Result<Value, String> {
        refine_edge(input, self.io, &(self.load)()?, self.codec, workspace)
    }
}

// The editor uses Float32Array storage and double-precision arithmetic between stores.
fn box_mean(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    fn pass(src: &[f32], dst: &mut [f32], start: usize, len: usize, step: usize, r: usize) {
        let at = |i| f64::from(src[start + i * step]);
        let mut sum = (0..len.min(r + 1)).map(at).sum::<f64>();
        for i in 0..len {
            let lo = i.saturating_sub(r);
            let hi = (i + r).min(len - 1);
            dst[start + i * step] = (sum / (hi - lo + 1) as f64) as f32;
            if i + r + 1 < len {
                sum += at(i + r + 1);
            }
            if i >= r {
                sum -= at(i - r);
            }
        }
    }

    let mut tmp = vec![0.0; w * h];
    let mut out = vec![0.0; w * h];
    for y in 0..h {
        pass(src, &mut tmp, y * w, w, 1, r);
    }
    for x in 0..w {
        pass(&tmp, &mut out, x, h, w, r);
    }
    out
}

fn guided_filter(guide: &[f32], alpha: &[f32], w: usize, h: usize, r: usize, eps: f64) -> Vec<f32> {
    let mean = |src| box_mean(src, w, h, r);
    let mean_i = mean(guide);
    let mean_p = mean(alpha);
    let ii: Vec<_> = guide.iter().map(|&i| (f64::from(i) * f64::from(i)) as f32).collect();
    let ip: Vec<_> = guide.iter().zip(alpha).map(|(&i, &p)| (f64::from(i) * f64::from(p)) as f32).collect();
    let mean_ii = mean(&ii);
    let mean_ip = mean(&ip);
    let (a, b): (Vec<_>, Vec<_>) = (0..guide.len()).map(|i| {
        let (mi, mp) = (f64::from(mean_i[i]), f64::from(mean_p[i]));
        let var = f64::from(mean_ii[i]) - mi * mi;
        let cov = f64::from(mean_ip[i]) - mi * mp;
        let a = (cov / (var + eps)) as f32;
        (a, (mp - f64::from(a) * mi) as f32)
    }).unzip();
    let mean_a = mean(&a);
    let mean_b = mean(&b);
    (0..guide.len()).map(|i| {
        (f64::from(mean_a[i]) * f64::from(guide[i]) + f64::from(mean_b[i])).clamp(0.0, 1.0) as f32
    }).collect()
}

fn decontaminate(data: &mut [u8], w: usize, h: usize, alpha: &[f32], r: usize) -> usize {
    let solid = |i: usize| f64::from(alpha[i]) >= 0.95;
    let weights: Vec<_> = (0..alpha.len()).map(|i| if solid(i) { 1.0 } else { 0.0 }).collect();
    let weights = box_mean(&weights, w, h, r);
    let colours = [0, 1, 2].map(|c| {
        let channel: Vec<_> = data.as_chunks::<4>().0.iter().enumerate().map(|(i, p)| if solid(i) { f32::from(p[c]) } else { 0.0 }).collect();
        box_mean(&channel, w, h, r)
    });
    let mut changed = 0;
    for (i, pixel) in data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        if solid(i) || f64::from(weights[i]) < 1e-4 {
            continue;
        }
        // The editor counts each replaced channel separately.
        for (channel, mean) in pixel.iter_mut().zip(&colours) {
            let v = (f64::from(mean[i]) / f64::from(weights[i])).round() as u8;
            changed += usize::from(*channel != v);
            *channel = v;
        }
    }
    changed
}

fn refine_pixels(data: &mut [u8], w: usize, h: usize, opts: &Options) -> usize {
    let (guide, alpha): (Vec<_>, Vec<_>) = data.as_chunks::<4>().0.iter().map(|p| {
        let light = 0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]);
        ((light / 255.0) as f32, (f64::from(p[3]) / 255.0) as f32)
    }).unzip();
    let eps = 0.0005 + (1.0 - opts.detail) * (1.0 - opts.detail) * 0.05;
    let mut q = guided_filter(&guide, &alpha, w, h, opts.radius, eps);
    let k = 1.0 + 4.0 * opts.contrast;
    let mid = 0.5 - opts.shift * 0.5;
    let mut changed = 0;
    for (pixel, q) in data.as_chunks_mut::<4>().0.iter_mut().zip(&mut q) {
        let v = ((f64::from(*q) - mid) * k + 0.5).clamp(0.0, 1.0);
        *q = v as f32;
        let a = (v * 255.0).round() as u8;
        changed += usize::from(pixel[3] != a);
        pixel[3] = a;
    }
    if opts.decontaminate {
        changed += decontaminate(data, w, h, &q, opts.radius.clamp(2, 8));
    }
    changed
}

#[derive(Clone, Copy)]
struct Rect {
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
}

impl Rect {
    fn clipped(self, min: Point, max: Point, r: f64) -> Self {
        Self {
            x0: self.x0.max((min.x - r).floor() as usize),
            y0: self.y0.max((min.y - r).floor() as usize),
            x1: self.x1.min(((max.x + r).ceil() + 1.0) as usize),
            y1: self.y1.min(((max.y + r).ceil() + 1.0) as usize),
        }
    }

    fn width(self) -> usize {
        self.x1 - self.x0
    }
}

fn coverage(w: usize, h: usize, brush: &Brush) -> Option<(Rect, Vec<f32>)> {
    let first = *brush.points.first()?;
    let (min, max) = brush.points.iter().fold((first, first), |(min, max), p| (
        Point { x: min.x.min(p.x), y: min.y.min(p.y) },
        Point { x: max.x.max(p.x), y: max.y.max(p.y) },
    ));
    let r = brush.size / 2.0;
    let bounds = Rect { x0: 0, y0: 0, x1: w, y1: h }.clipped(min, max, r);
    if bounds.x1 <= bounds.x0 || bounds.y1 <= bounds.y0 {
        return None;
    }
    let mut coverage = vec![0.0_f32; bounds.width() * (bounds.y1 - bounds.y0)];
    let inner = r * brush.hardness;
    let next = brush.points.iter().skip(1).chain(brush.points.last());
    for (a, b) in brush.points.iter().zip(next) {
        let min = Point { x: a.x.min(b.x), y: a.y.min(b.y) };
        let max = Point { x: a.x.max(b.x), y: a.y.max(b.y) };
        let segment = bounds.clipped(min, max, r);
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let len2 = dx * dx + dy * dy;
        for y in segment.y0..segment.y1 {
            for x in segment.x0..segment.x1 {
                let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
                let t = if len2 == 0.0 { 0.0 } else {
                    (((px - a.x) * dx + (py - a.y) * dy) / len2).clamp(0.0, 1.0)
                };
                let d = (px - (a.x + dx * t)).hypot(py - (a.y + dy * t));
                if d > r {
                    continue;
                }
                let c = if d <= inner { 1.0 } else { (r - d) / (r - inner).max(1e-6) };
                let i = (y - bounds.y0) * bounds.width() + x - bounds.x0;
                if c > f64::from(coverage[i]) {
                    coverage[i] = c as f32;
                }
            }
        }
    }
    Some((bounds, coverage))
}

fn refine_brush(data: &mut [u8], w: usize, h: usize, brush: &Brush, opts: &Options) -> Option<usize> {
    let (bounds, coverage) = coverage(w, h, brush)?;
    let reach = opts.radius + 4;
    let crop = Rect {
        x0: bounds.x0.saturating_sub(reach),
        y0: bounds.y0.saturating_sub(reach),
        x1: (bounds.x1 + reach).min(w),
        y1: (bounds.y1 + reach).min(h),
    };
    let mut refined = Vec::with_capacity(crop.width() * (crop.y1 - crop.y0) * 4);
    for y in crop.y0..crop.y1 {
        refined.extend_from_slice(&data[(y * w + crop.x0) * 4..(y * w + crop.x1) * 4]);
    }
    refine_pixels(&mut refined, crop.width(), crop.y1 - crop.y0, opts);
    let mut changed = 0;
    for y in bounds.y0..bounds.y1 {
        for x in bounds.x0..bounds.x1 {
            let i = (y * w + x) * 4;
            let j = ((y - crop.y0) * crop.width() + x - crop.x0) * 4;
            let c = f64::from(coverage[(y - bounds.y0) * bounds.width() + x - bounds.x0]);
            let mut diff = false;
            for (base, &next) in data[i..i + 4].iter_mut().zip(&refined[j..j + 4]) {
                let v = (f64::from(*base) + (f64::from(next) - f64::from(*base)) * c).round() as u8;
                diff |= *base != v;
                *base = v;
            }
            changed += usize::from(diff);
        }
    }
    Some(changed)
}
