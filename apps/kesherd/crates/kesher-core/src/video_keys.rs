//! Keyframe curves and the colour filter of the video export, ported from `packages/core/src/keyframes.ts` and
//! `video-color.ts`: clean what the page sent, the value of a curve at a time, the FFmpeg expression of a curve, and
//! the `eq` filter built on them. Nothing calls it yet; `tests/video_keys.rs` holds it to the TypeScript.

use crate::json::Value;

/// At most this many keys in a curve.
const MAX_KEYS: usize = 64;
/// Two keys closer than this (seconds) are one key.
const SAME: f64 = 0.04;

/// How a curve goes on from a key to the next one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ease {
    /// A straight line.
    Linear,
    /// Smoothstep.
    Ease,
    /// Stays at the key's value until the next key.
    Hold,
}

/// One key of a curve: the value `v` at `t` seconds, and how the curve goes on to the next key.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Key {
    pub t: f64,
    pub v: f64,
    pub ease: Ease,
}

/// `Math.round`: halves go up, also below zero.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// `x.toFixed(digits)`: the nearest decimal, the larger one when two are as near (Rust's `format!` takes the even one).
fn to_fixed(x: f64, digits: usize) -> String {
    // The exact decimal of the number: a tie is a 5 right after the kept digits and nothing else.
    let exact = format!("{:.60}", x.abs());
    let (whole, fraction) = exact.split_once('.').unwrap();
    if fraction[digits..].starts_with('5') && fraction[digits + 1..].bytes().all(|b| b == b'0') && whole.len() < 20 {
        let n: u128 = format!("{whole}{}", &fraction[..digits]).parse().unwrap();
        let (n, scale) = (n + 1, 10u128.pow(digits as u32));
        return format!("{}{}.{:0digits$}", if x < 0.0 { "-" } else { "" }, n / scale, n % scale);
    }
    // JavaScript writes -0 as 0 (Rust keeps the sign).
    format!("{:.digits$}", if x == 0.0 { 0.0 } else { x })
}

/// Safe keys from anything sent: finite numbers only, value kept between `min` and `max`, sorted by time, keys of the
/// same moment merged (the later one wins), at most 64.
pub fn clean_keys(given: &Value, min: f64, max: f64) -> Vec<Key> {
    let Value::Arr(items) = given else { return vec![] };
    let mut out: Vec<Key> = vec![];
    for g in items.iter().take(MAX_KEYS * 4) {
        let (Some(t), Some(v)) = (g.get("t").and_then(Value::as_f64), g.get("v").and_then(Value::as_f64)) else { continue };
        if !t.is_finite() || !v.is_finite() || !(0.0..=86_400.0).contains(&t) {
            continue;
        }
        let ease = match g.get("ease").and_then(Value::as_str) {
            Some("ease") => Ease::Ease,
            Some("hold") => Ease::Hold,
            _ => Ease::Linear,
        };
        out.push(Key { t: js_round(t * 1000.0) / 1000.0, v: js_round(max.min(min.max(v)) * 1000.0) / 1000.0, ease });
    }
    out.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap());
    let mut merged: Vec<Key> = vec![];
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
pub fn key_value_at(keys: &[Key], t: f64, fallback: f64) -> f64 {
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
    if a.ease == Ease::Hold {
        return a.v;
    }
    let u = (t - a.t) / (b.t - a.t);
    a.v + (b.v - a.v) * if a.ease == Ease::Ease { u * u * (3.0 - 2.0 * u) } else { u }
}

/// A number as the expression writes it: four decimals, trailing zeros dropped.
fn num(x: f64) -> String {
    let s = to_fixed(x, 4);
    let s = s.trim_end_matches('0');
    let s = s.strip_suffix('.').unwrap_or(s);
    if s.is_empty() { "0".to_string() } else { s.to_string() }
}

/// The curve as an FFmpeg expression of the time variable `tv` (`T` for `geq`, `t` for `scale` and `overlay`), made only
/// of numbers and FFmpeg functions. Commas are inside it, so quote it in the filter graph.
pub fn key_expr(keys: &[Key], fallback: f64, tv: &str) -> String {
    let (Some(first), Some(last)) = (keys.first(), keys.last()) else { return num(fallback) };
    let mut e = num(last.v);
    for i in (0..keys.len() - 1).rev() {
        let (a, b) = (keys[i], keys[i + 1]);
        let u = format!("({tv}-{})/{}", num(a.t), num(b.t - a.t));
        let w = if a.ease == Ease::Ease { format!("({u})*({u})*(3-2*({u}))") } else { u };
        let seg = if a.ease == Ease::Hold { num(a.v) } else { format!("{}+({})*({w})", num(a.v), num(b.v - a.v)) };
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

/// A safe colour setting from anything sent: finite numbers only, each kept in its range, neutral values dropped.
/// `None` when the stretch is left as it is.
pub fn clean_colour(given: &Value) -> Option<Colour> {
    if !matches!(given, Value::Obj(_)) {
        return None;
    }
    let one = |name: &str, min: f64, max: f64, def: f64| {
        let v = given.get(name).and_then(Value::as_f64).filter(|v| v.is_finite())?;
        let k = js_round(max.min(min.max(v)) * 100.0) / 100.0;
        (k != def).then_some(k)
    };
    let colour = Colour { b: one("b", -0.5, 0.5, 0.0), c: one("c", 0.5, 1.5, 1.0), s: one("s", 0.0, 2.0, 1.0) };
    (colour != Colour::default()).then_some(colour)
}

/// A stretch's colour over time: curves for brightness (`b`), contrast (`c`) and saturation (`s`); an empty one is not
/// animated.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ColourKeys {
    pub b: Vec<Key>,
    pub c: Vec<Key>,
    pub s: Vec<Key>,
}

/// Whether a stretch has any colour curve.
pub fn has_colour_keys(keys: Option<&ColourKeys>) -> bool {
    keys.is_some_and(|k| !k.b.is_empty() || !k.c.is_empty() || !k.s.is_empty())
}

/// The FFmpeg `eq` filter for a stretch's colour, to put after its other picture filters: `,eq=...`, or an empty
/// string for an untouched stretch. A setting with keys follows its curve by the stretch's time `t`.
pub fn colour_filter(colour: Option<&Colour>, keys: Option<&ColourKeys>) -> String {
    let fixed = |pick: fn(&Colour) -> Option<f64>, def: f64| to_fixed(colour.and_then(pick).unwrap_or(def), 2);
    if let (true, Some(keys)) = (has_colour_keys(keys), keys) {
        let part = |name: &str, curve: &[Key], pick: fn(&Colour) -> Option<f64>, def: f64| {
            let value = if curve.is_empty() { fixed(pick, def) } else { format!("'{}'", key_expr(curve, def, "t")) };
            format!("{name}={value}")
        };
        return format!(
            ",eq={}:{}:{}:eval=frame",
            part("brightness", &keys.b, |c| c.b, 0.0),
            part("contrast", &keys.c, |c| c.c, 1.0),
            part("saturation", &keys.s, |c| c.s, 1.0)
        );
    }
    if colour.is_none() {
        return String::new();
    }
    format!(",eq=brightness={}:contrast={}:saturation={}", fixed(|c| c.b, 0.0), fixed(|c| c.c, 1.0), fixed(|c| c.s, 1.0))
}
