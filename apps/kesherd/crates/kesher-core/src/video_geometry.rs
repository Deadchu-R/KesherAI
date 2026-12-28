//! Turning, mirroring and cropping a video clip: clamping the saved values, the FFmpeg filter strings and the drag math
//! (library only, no endpoint). Ported from `packages/core/src/video-orient.ts` and `video-crop.ts`; the golden cases in
//! `tests/fixtures/video_geometry.jsonl` (written by `packages/core/src/video-geometry.identity.test.ts`) keep them equal.
//!
//! Numbers follow JavaScript: `Math.round` rounds halves up, `Math.cos` and `Math.sin` are [`v8_math`]'s.

use kesher_base::json::Value;
use kesher_base::v8_math;

/// The smallest share of the picture a crop may keep.
pub const MIN_CROP: f64 = 0.1;
/// The largest angle either way, in degrees.
pub const MAX_ANGLE: f64 = 45.0;

/// How a clip is turned: `turn` clockwise quarter turns (0 to 3), after the flips.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Orient {
    /// Clockwise quarter turns, 0 to 3.
    pub turn: u8,
    /// Flipped across, done first.
    pub flip_h: bool,
    /// Flipped down, done first.
    pub flip_v: bool,
}

/// A clip's crop (fractions of the turned picture) and angle in degrees; `angle` 0 is none.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Crop {
    /// Left edge.
    pub x: f64,
    /// Top edge.
    pub y: f64,
    /// Width.
    pub w: f64,
    /// Height.
    pub h: f64,
    /// Degrees clockwise.
    pub angle: f64,
}

/// A rectangle as fractions of the picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    /// Left edge.
    pub x: f64,
    /// Top edge.
    pub y: f64,
    /// Width.
    pub w: f64,
    /// Height.
    pub h: f64,
}

/// A stretch of an edit, as far as the frame is concerned.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Segment {
    /// Names another file's clip; 0 or none is the opened video.
    pub src: Option<i64>,
    /// Its turn and flips.
    pub orient: Option<Orient>,
    /// Its crop.
    pub crop: Option<Crop>,
}

impl Segment {
    fn is_opened(&self) -> bool {
        self.src.unwrap_or(0) == 0
    }
}

/// JavaScript's `Math.round`: halves go up.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

fn round_to(x: f64, n: i32) -> f64 {
    let p = 10f64.powi(n);
    js_round(x * p) / p
}

fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    let m = if x > lo { x } else { lo };
    if m < hi { m } else { hi }
}

/// `Number(v)` for what JSON holds (an array or object is taken as not a number).
fn to_number(v: &Value) -> f64 {
    match v {
        Value::Num(t) => t.parse().unwrap_or(f64::NAN),
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Null => 0.0,
        Value::Str(s) => {
            let s = s.trim();
            if s.is_empty() { 0.0 } else { s.parse().unwrap_or(f64::NAN) }
        }
        Value::Arr(_) | Value::Obj(_) => f64::NAN,
    }
}

/// The turn and flips from what the page or a model sent, in a safe form; degrees are accepted too (90, 180, -90).
/// `None` when it leaves the picture as it is.
pub fn clean_orient(given: &Value) -> Option<Orient> {
    let get = |k: &str| if matches!(given, Value::Obj(_)) { given.get(k) } else { None };
    let raw = get("turn").map_or(0.0, to_number);
    let quarters = if raw.is_finite() {
        if raw.abs() >= 4.0 || raw % 1.0 != 0.0 { js_round(raw / 90.0) } else { js_round(raw) }
    } else {
        0.0
    };
    let turn = ((quarters % 4.0) + 4.0) % 4.0;
    let flip_h = get("flipH") == Some(&Value::Bool(true));
    let flip_v = get("flipV") == Some(&Value::Bool(true));
    if turn == 0.0 && !flip_h && !flip_v {
        return None;
    }
    Some(Orient { turn: turn as u8, flip_h, flip_v })
}

/// Whether the picture ends up on its side, so its width and height swap.
pub fn is_sideways(o: Option<&Orient>) -> bool {
    o.is_some_and(|o| o.turn == 1 || o.turn == 3)
}

/// The FFmpeg filters for a setting, for example `,hflip,transpose=1`. Empty for none.
pub fn orient_filter(o: Option<&Orient>) -> String {
    let Some(o) = o else { return String::new() };
    let mut s = String::new();
    if o.flip_h {
        s.push_str(",hflip");
    }
    if o.flip_v {
        s.push_str(",vflip");
    }
    s.push_str(match o.turn {
        1 => ",transpose=1",
        2 => ",hflip,vflip",
        3 => ",transpose=2",
        _ => "",
    });
    s
}

/// The export's frame when the whole edit is turned on its side (width and height swap); else the opened video's.
pub fn oriented_frame(w: f64, h: f64, segments: &[Segment], extras: u32) -> (f64, f64) {
    let side = extras == 0 && !segments.is_empty() && segments.iter().all(|g| g.is_opened() && is_sideways(g.orient.as_ref()));
    if side { (h, w) } else { (w, h) }
}

fn clean_numbers(x: f64, y: f64, w: f64, h: f64, angle: f64) -> Option<Crop> {
    let w = round_to(clamp(w, MIN_CROP, 1.0), 4);
    let h = round_to(clamp(h, MIN_CROP, 1.0), 4);
    let x = round_to(clamp(x, 0.0, 1.0 - w), 4);
    let y = round_to(clamp(y, 0.0, 1.0 - h), 4);
    let angle = round_to(clamp(angle, -MAX_ANGLE, MAX_ANGLE), 1);
    if x == 0.0 && y == 0.0 && w == 1.0 && h == 1.0 && angle == 0.0 {
        return None;
    }
    Some(Crop { x, y, w, h, angle: if angle == 0.0 { 0.0 } else { angle } })
}

/// The crop from what the page or a model sent, in a safe form: numbers only, the rectangle inside the picture and at
/// least 10% each way, the angle within 45 degrees and to a tenth. `None` when it leaves the picture as it is.
pub fn clean_crop(given: &Value) -> Option<Crop> {
    if !matches!(given, Value::Obj(_)) {
        return None;
    }
    let n = |k: &str, d: f64| match given.get(k) {
        Some(Value::Num(t)) => t.parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(d),
        _ => d,
    };
    clean_numbers(n("x", 0.0), n("y", 0.0), n("w", 1.0), n("h", 1.0), n("angle", 0.0))
}

/// The biggest upright rectangle of a given shape that fits inside a picture turned by `angle`, centred.
/// `aspect` is width over height; when it is not positive and finite, `w / h` is used.
pub fn inside_rect(angle: f64, w: f64, h: f64, aspect: f64) -> Rect {
    let t = (angle.abs() * std::f64::consts::PI) / 180.0;
    let (c, s) = (v8_math::cos(t), v8_math::sin(t));
    let a = if aspect > 0.0 && aspect.is_finite() { aspect } else { w / h };
    let hh = (w / 2.0 / (a * c + s)).min(h / 2.0 / (a * s + c));
    let hw = hh * a;
    Rect { x: round_to(0.5 - hw / w, 4), y: round_to(0.5 - hh / h, 4), w: round_to(2.0 * hw / w, 4), h: round_to(2.0 * hh / h, 4) }
}

/// The crop after one drag of the box: "move", a side handle ("n", "e", "s", "w") or a corner ("nw", "ne", "se", "sw").
/// `dx` and `dy` are fractions of the picture. `None` when it is back to untouched.
pub fn drag_crop(c: Option<&Crop>, handle: &str, dx: f64, dy: f64) -> Option<Crop> {
    let whole = Crop { x: 0.0, y: 0.0, w: 1.0, h: 1.0, angle: 0.0 };
    let k = c.and_then(|c| clean_numbers(c.x, c.y, c.w, c.h, c.angle)).unwrap_or(whole);
    if !dx.is_finite() || !dy.is_finite() {
        return clean_numbers(k.x, k.y, k.w, k.h, k.angle);
    }
    let (mut l, mut t, mut r, mut b) = (k.x, k.y, k.x + k.w, k.y + k.h);
    if handle == "move" {
        let mx = clamp(dx, -l, 1.0 - r);
        let my = clamp(dy, -t, 1.0 - b);
        l += mx;
        r += mx;
        t += my;
        b += my;
    } else {
        if handle.contains('w') {
            l = clamp(l + dx, 0.0, r - MIN_CROP);
        }
        if handle.contains('e') {
            r = clamp(r + dx, l + MIN_CROP, 1.0);
        }
        if handle.contains('n') {
            t = clamp(t + dy, 0.0, b - MIN_CROP);
        }
        if handle.contains('s') {
            b = clamp(b + dy, t + MIN_CROP, 1.0);
        }
    }
    clean_numbers(l, t, r - l, b - t, k.angle)
}

/// `Number.prototype.toFixed` for the numbers here (no negative zero).
fn fixed(v: f64, digits: usize) -> String {
    let s = format!("{v:.digits$}");
    if v == 0.0 { s.trim_start_matches('-').to_string() } else { s }
}

/// The FFmpeg filters for a crop: `rotate` about the middle, then `crop` at even sizes. Empty for none.
pub fn crop_filter(c: Option<&Crop>) -> String {
    let Some(c) = c else { return String::new() };
    let f = |v: f64| fixed(v, 4);
    let mut s = String::new();
    if c.angle != 0.0 {
        s.push_str(&format!(",rotate={}:ow=iw:oh=ih:c=black", fixed(c.angle * std::f64::consts::PI / 180.0, 5)));
    }
    if c.w < 1.0 || c.h < 1.0 || c.x != 0.0 || c.y != 0.0 {
        s.push_str(&format!(",crop=trunc(iw*{}/2)*2:trunc(ih*{}/2)*2:trunc(iw*{}/2)*2:trunc(ih*{}/2)*2", f(c.w), f(c.h), f(c.x), f(c.y)));
    }
    s
}

/// The export's frame when the whole edit is one crop (same turn, same crop, nothing added): the cropped picture's own
/// shape, at even sizes. `None` when it does not apply.
pub fn cropped_frame(w: f64, h: f64, segments: &[Segment], extras: u32) -> Option<(f64, f64)> {
    let first = segments.first()?;
    let crop = first.crop?;
    if extras != 0 {
        return None;
    }
    if !segments.iter().all(|g| g.is_opened() && g.crop == Some(crop) && g.orient == first.orient) {
        return None;
    }
    let side = is_sideways(first.orient.as_ref());
    let (bw, bh) = if side { (h, w) } else { (w, h) };
    Some(((js_round(bw * crop.w / 2.0) * 2.0).max(2.0), (js_round(bh * crop.h / 2.0) * 2.0).max(2.0)))
}
