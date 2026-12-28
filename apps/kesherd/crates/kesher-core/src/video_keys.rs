//! Keyframe curves and the colour filter of the video export, ported from `packages/core/src/keyframes.ts` and
//! `video-color.ts` (library only, nothing calls it yet). A curve is a list of keys; [`key_expr`] turns it into an
//! FFmpeg expression made only of numbers and FFmpeg functions.

use crate::json::Value;

/// How a key goes on to the next one (no value = linear).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ease {
    /// Smoothstep.
    Ease,
    /// Stays until the next key.
    Hold,
}

/// One key of a curve: the value `v` at `t` seconds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Keyframe {
    pub t: f64,
    pub v: f64,
    pub ease: Option<Ease>,
}

const MAX_KEYS: usize = 64;
/// Two keys closer than this (seconds) are one key.
const SAME: f64 = 0.04;

/// JavaScript's `Math.round`: ties go towards positive infinity.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn round_to(x: f64, scale: f64) -> f64 {
    js_round(x * scale) / scale
}

/// JavaScript's `Number.prototype.toFixed` for finite numbers below 1e21 (an exact tie rounds away from zero).
fn to_fixed(x: f64, digits: usize) -> String {
    let negative = x < 0.0;
    let a = x.abs();
    let exact = format!("{a:.60}");
    let cut = exact.find('.').map_or(exact.len(), |dot| dot + 1 + digits);
    let tail = exact.get(cut..).unwrap_or("");
    let tie = tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0');
    let body = if tie { format!("{:.digits$}", a * (1.0 + 1e-12)) } else { format!("{a:.digits$}") };
    if negative {
        format!("-{body}")
    } else {
        body
    }
}

/// The number as the expression writes it: four decimals, trailing zeros dropped.
fn num(x: f64) -> String {
    let s = to_fixed(x, 4);
    let t = s.trim_end_matches('0');
    let t = t.strip_suffix('.').unwrap_or(t);
    if t.is_empty() {
        "0".to_string()
    } else {
        t.to_string()
    }
}

/// Safe keys from anything sent: finite numbers only, value kept between `min` and `max`, sorted by time, keys of the
/// same moment merged (the later one wins), at most 64.
pub fn clean_keys(given: &Value, min: f64, max: f64) -> Vec<Keyframe> {
    let Value::Arr(items) = given else { return Vec::new() };
    let mut out: Vec<Keyframe> = Vec::new();
    for g in items.iter().take(MAX_KEYS * 4) {
        let (Some(t), Some(v)) = (g.get("t").and_then(Value::as_f64), g.get("v").and_then(Value::as_f64)) else { continue };
        if !t.is_finite() || !v.is_finite() || !(0.0..=86_400.0).contains(&t) {
            continue;
        }
        let ease = match g.get("ease").and_then(Value::as_str) {
            Some("ease") => Some(Ease::Ease),
            Some("hold") => Some(Ease::Hold),
            _ => None,
        };
        out.push(Keyframe { t: round_to(t, 1000.0), v: round_to(v.max(min).min(max), 1000.0), ease });
    }
    out.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<Keyframe> = Vec::new();
    for k in out {
        match merged.last_mut() {
            Some(last) if k.t - last.t < SAME => *last = k,
            _ => merged.push(k),
        }
    }
    merged.truncate(MAX_KEYS);
    merged
}

/// The value of the curve at time `t` (`fallback` for a curve with no keys).
pub fn key_value_at(keys: &[Keyframe], t: f64, fallback: f64) -> f64 {
    let (Some(first), Some(last)) = (keys.first(), keys.last()) else { return fallback };
    if t <= first.t {
        return first.v;
    }
    if t >= last.t {
        return last.v;
    }
    let mut i = 0;
    while keys[i + 1].t <= t {
        i += 1;
    }
    let (a, b) = (keys[i], keys[i + 1]);
    if a.ease == Some(Ease::Hold) {
        return a.v;
    }
    let u = (t - a.t) / (b.t - a.t);
    a.v + (b.v - a.v) * if a.ease == Some(Ease::Ease) { u * u * (3.0 - 2.0 * u) } else { u }
}

/// The curve as an FFmpeg expression of the time variable `tv` (`T` for `geq`, `t` for `scale` and `overlay`).
pub fn key_expr(keys: &[Keyframe], fallback: f64, tv: &str) -> String {
    let (Some(first), Some(last)) = (keys.first(), keys.last()) else { return num(fallback) };
    let mut e = num(last.v);
    for i in (0..keys.len() - 1).rev() {
        let (a, b) = (keys[i], keys[i + 1]);
        let u = format!("({tv}-{})/{}", num(a.t), num(b.t - a.t));
        let w = if a.ease == Some(Ease::Ease) { format!("({u})*({u})*(3-2*({u}))") } else { u };
        let seg = if a.ease == Some(Ease::Hold) { num(a.v) } else { format!("{}+({})*({w})", num(a.v), num(b.v - a.v)) };
        e = format!("if(lt({tv},{}),{seg},{e})", num(b.t));
    }
    format!("if(lt({tv},{}),{},{e})", num(first.t), num(first.v))
}

/// One stretch's colour: brightness (-0.5..0.5), contrast (0.5..1.5, 1 = as it is) and saturation (0..2, 1 = as it is).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Colour {
    pub b: Option<f64>,
    pub c: Option<f64>,
    pub s: Option<f64>,
}

/// A safe colour setting from anything sent; `None` when the stretch is left as it is.
pub fn clean_colour(given: &Value) -> Option<Colour> {
    if !matches!(given, Value::Obj(_) | Value::Arr(_)) {
        return None;
    }
    let pick = |name: &str, min: f64, max: f64, def: f64| {
        let v = given.get(name).and_then(Value::as_f64).filter(|v| v.is_finite())?;
        let k = round_to(v.max(min).min(max), 100.0);
        (k != def).then_some(k)
    };
    let out = Colour { b: pick("b", -0.5, 0.5, 0.0), c: pick("c", 0.5, 1.5, 1.0), s: pick("s", 0.0, 2.0, 1.0) };
    (out != Colour::default()).then_some(out)
}

/// A stretch's colour over time: keys for brightness, contrast and saturation.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ColourKeys {
    pub b: Vec<Keyframe>,
    pub c: Vec<Keyframe>,
    pub s: Vec<Keyframe>,
}

/// Whether a stretch has any colour curve.
pub fn has_colour_keys(keys: Option<&ColourKeys>) -> bool {
    keys.is_some_and(|k| !k.b.is_empty() || !k.c.is_empty() || !k.s.is_empty())
}

/// The FFmpeg `eq` filter for a stretch's colour: `,eq=...`, or an empty string for an untouched stretch.
pub fn colour_filter(colour: Option<&Colour>, keys: Option<&ColourKeys>) -> String {
    let fixed = |pick: fn(&Colour) -> Option<f64>, def: f64| to_fixed(colour.and_then(pick).unwrap_or(def), 2);
    if let (true, Some(k)) = (has_colour_keys(keys), keys) {
        let part = |name: &str, curve: &[Keyframe], pick: fn(&Colour) -> Option<f64>, def: f64| {
            let value = if curve.is_empty() { fixed(pick, def) } else { format!("'{}'", key_expr(curve, def, "t")) };
            format!("{name}={value}")
        };
        return format!(
            ",eq={}:{}:{}:eval=frame",
            part("brightness", &k.b, |c| c.b, 0.0),
            part("contrast", &k.c, |c| c.c, 1.0),
            part("saturation", &k.s, |c| c.s, 1.0)
        );
    }
    if colour.is_none() {
        return String::new();
    }
    format!(",eq=brightness={}:contrast={}:saturation={}", fixed(|c| c.b, 0.0), fixed(|c| c.c, 1.0), fixed(|c| c.s, 1.0))
}
