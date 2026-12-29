//! The video editor's timing maths, ported from `packages/core/src/video-duck.ts`, `video-ramp.ts` and
//! `video-textkeys.ts`: music ducking under the voice, speed ramps, and the keyframes of a text. Keyframe curves come
//! from [`crate::video_keys`]. Nothing calls it yet; `tests/video_timing.rs` holds it to the TypeScript.

use crate::json::Value;
use crate::v8_math;
use crate::video_keys::{clean_keys, key_expr, key_value_at, Ease, Key};
use crate::video_text::KeysExpr;

/// `Math.round`: halves go up, also below zero.
pub(crate) fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// Rounded to a tenth.
pub(crate) fn round1(x: f64) -> f64 {
    js_round(x * 10.0) / 10.0
}

/// Rounded to a hundredth.
pub(crate) fn round2(x: f64) -> f64 {
    js_round(x * 100.0) / 100.0
}

/// Rounded to a thousandth.
pub(crate) fn round3(x: f64) -> f64 {
    js_round(x * 1000.0) / 1000.0
}

/// A key as its JSON has it (`None` when `t` or `v` is not a number).
pub fn key_from_value(v: &Value) -> Option<Key> {
    let ease = match v.get("ease").and_then(Value::as_str) {
        Some("ease") => Ease::Ease,
        Some("hold") => Ease::Hold,
        _ => Ease::Linear,
    };
    Some(Key { t: v.get("t").and_then(Value::as_f64)?, v: v.get("v").and_then(Value::as_f64)?, ease })
}

/// The keys of a clean curve (none when it is not a list).
pub fn keys_from_value(v: Option<&Value>) -> Vec<Key> {
    match v {
        Some(Value::Arr(items)) => items.iter().filter_map(key_from_value).collect(),
        _ => vec![],
    }
}

/// A curve as the TypeScript writes it: `t`, `v`, and `ease` only when it is not a straight line.
pub fn keys_value(keys: &[Key]) -> Value {
    let key = |k: &Key| {
        let mut members = vec![("t".to_string(), Value::number(k.t)), ("v".to_string(), Value::number(k.v))];
        match k.ease {
            Ease::Ease => members.push(("ease".to_string(), Value::text("ease"))),
            Ease::Hold => members.push(("ease".to_string(), Value::text("hold"))),
            Ease::Linear => {}
        }
        Value::Obj(members)
    };
    Value::Arr(keys.iter().map(key).collect())
}

// Ducking (video-duck.ts).

/// What a setting may be, and its default.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Range {
    pub min: f64,
    pub max: f64,
    pub def: f64,
}

/// `DUCK_RANGE.depth`: dB the music is lowered.
pub const DUCK_DEPTH: Range = Range { min: 3.0, max: 30.0, def: 10.0 };
/// `DUCK_RANGE.threshold`: dB the voice must pass.
pub const DUCK_THRESHOLD: Range = Range { min: -50.0, max: -10.0, def: -30.0 };
/// `DUCK_TIMING.attack`, milliseconds.
pub const DUCK_ATTACK: Range = Range { min: 5.0, max: 200.0, def: 20.0 };
/// `DUCK_TIMING.release`, milliseconds.
pub const DUCK_RELEASE: Range = Range { min: 50.0, max: 2000.0, def: 400.0 };

/// Ducking depth and threshold.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Duck {
    pub depth: f64,
    pub threshold: f64,
}

/// Ducking speed in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DuckTiming {
    pub attack: f64,
    pub release: f64,
}

/// The finite number `name` of `given`, if it has one.
fn number(given: &Value, name: &str) -> Option<f64> {
    given.get(name).and_then(Value::as_f64).filter(|v| v.is_finite())
}

fn pick(given: &Value, name: &str, r: Range, round: fn(f64) -> f64) -> f64 {
    number(given, name).map_or(r.def, |v| round(r.max.min(r.min.max(v))))
}

/// `cleanDuckTiming`: both times, whole milliseconds in range.
pub fn clean_duck_timing(given: &Value) -> DuckTiming {
    DuckTiming { attack: pick(given, "attack", DUCK_ATTACK, js_round), release: pick(given, "release", DUCK_RELEASE, js_round) }
}

/// `cleanDuck`: depth and threshold in range.
pub fn clean_duck(given: &Value) -> Duck {
    Duck { depth: pick(given, "depth", DUCK_DEPTH, round1), threshold: pick(given, "threshold", DUCK_THRESHOLD, round1) }
}

/// The depth kept in range (the default for one that is not finite).
fn clean_depth(depth: f64) -> f64 {
    if depth.is_finite() { round1(DUCK_DEPTH.max.min(DUCK_DEPTH.min.max(depth))) } else { DUCK_DEPTH.def }
}

/// `duckGain`: the music's gain while the voice is on.
pub fn duck_gain(depth: f64) -> f64 {
    v8_math::pow(10.0, -clean_depth(depth) / 20.0)
}

/// The compressor ratio for a depth.
fn ratio_for(depth: f64) -> f64 {
    js_round(1.0 + depth * 0.7).clamp(2.0, 20.0)
}

/// `duckParams`: the compressor's threshold (linear) and ratio.
pub fn duck_params(given: &Value) -> (f64, f64) {
    let d = clean_duck(given);
    (v8_math::pow(10.0, d.threshold / 20.0).clamp(0.00098, 1.0), ratio_for(d.depth))
}

/// `cleanDuckKeys`: depth keys in range.
pub fn clean_duck_keys(given: &Value) -> Vec<Key> {
    clean_keys(given, DUCK_DEPTH.min, DUCK_DEPTH.max)
}

/// `duckRatioCommands`: the `asendcmd` script that moves the ratio along the depth curve, or an empty string.
pub fn duck_ratio_commands(keys: &[Key], total: f64, fixed: f64) -> String {
    if keys.is_empty() {
        return String::new();
    }
    let end = if total.is_finite() { total.max(0.0) } else { 0.0 }.min(86_400.0);
    let mut out: Vec<String> = vec![];
    let first = ratio_for(key_value_at(keys, 0.0, fixed));
    let mut last = first;
    let mut t = 0.5;
    while t <= end && out.len() < 400 {
        let r = ratio_for(key_value_at(keys, t, fixed));
        if r != last {
            out.push(format!("{t:.1} sidechaincompress ratio {r}"));
            last = r;
        }
        t += 0.5;
    }
    if out.is_empty() { String::new() } else { format!("0.0 sidechaincompress ratio {first}; {}", out.join("; ")) }
}

/// `duckStartRatio`: the ratio at the start when depth keys are set.
pub fn duck_start_ratio(keys: &[Key], fixed: f64) -> f64 {
    ratio_for(key_value_at(keys, 0.0, fixed))
}

// Speed ramps (video-ramp.ts).

/// The lowest speed of a stretch.
pub const RAMP_SPEED_MIN: f64 = 0.25;
/// The highest speed of a stretch.
pub const RAMP_SPEED_MAX: f64 = 4.0;
/// At most this many pieces a ramp is cut into.
pub const MAX_RAMP_PIECES: usize = 24;
/// A piece is never shorter than this much of the source (seconds).
pub const MIN_PIECE: f64 = 0.1;

/// A ready-made curve.
#[derive(Debug)]
pub struct RampPreset {
    pub id: &'static str,
    pub he: &'static str,
    pub en: &'static str,
    pub keys: &'static [Key],
}

const fn eased(t: f64, v: f64) -> Key {
    Key { t, v, ease: Ease::Ease }
}

const fn straight(t: f64, v: f64) -> Key {
    Key { t, v, ease: Ease::Linear }
}

/// `RAMP_PRESETS`.
pub static RAMP_PRESETS: [RampPreset; 4] = [
    RampPreset { id: "slowdown", he: "האטה", en: "Slow down", keys: &[eased(0.0, 1.0), straight(1.0, 0.25)] },
    RampPreset { id: "speedup", he: "האצה", en: "Speed up", keys: &[eased(0.0, 0.5), straight(1.0, 3.0)] },
    RampPreset { id: "hero", he: "רגע גיבור", en: "Hero moment", keys: &[eased(0.0, 1.0), eased(0.35, 1.0), eased(0.5, 0.3), eased(0.65, 1.0), straight(1.0, 1.0)] },
    RampPreset { id: "bullet", he: "זמן קליעה", en: "Bullet time", keys: &[eased(0.0, 1.5), eased(0.3, 1.5), straight(0.45, 0.25), eased(0.55, 0.25), eased(0.7, 1.5), straight(1.0, 1.5)] },
];

/// Two keys closer than this are one key (as in the keyframes).
const SAME: f64 = 0.04;

fn clamp_speed(v: f64) -> f64 {
    v.clamp(RAMP_SPEED_MIN, RAMP_SPEED_MAX)
}

/// `speedAt`: the curve's speed at `u` of the stretch.
pub fn speed_at(keys: &[Key], u: f64) -> f64 {
    clamp_speed(key_value_at(keys, u.clamp(0.0, 1.0), 1.0))
}

/// `cleanRamp`: at most 16 keys over 0 to 1; none when the curve has a single speed.
pub fn clean_ramp(given: &Value) -> Vec<Key> {
    let Value::Arr(items) = given else { return vec![] };
    let mut keys: Vec<Key> = items
        .iter()
        .take(64)
        .filter_map(key_from_value)
        .filter(|k| k.t.is_finite() && k.v.is_finite() && (0.0..=1.0).contains(&k.t))
        .map(|k| Key { t: round3(k.t), v: round2(clamp_speed(k.v)), ease: k.ease })
        .collect();
    keys.sort_by(|a, b| a.t.total_cmp(&b.t));
    let out: Vec<Key> = keys.iter().enumerate().filter(|(i, k)| *i == 0 || k.t - keys[i - 1].t >= 0.01).map(|(_, k)| *k).take(16).collect();
    if out.len() >= 2 && out.iter().any(|k| k.v != out[0].v) { out } else { vec![] }
}

/// One piece of a ramped stretch.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RampPiece {
    pub from: f64,
    pub to: f64,
    pub speed: f64,
}

/// `rampPieces`: the stretch cut into pieces of about equal played length.
pub fn ramp_pieces(from: f64, to: f64, ramp: &Value) -> Vec<RampPiece> {
    pieces_of(from, to, &clean_ramp(ramp))
}

/// The pieces of a stretch over a curve already cleaned (empty: normal speed).
fn pieces_of(from: f64, to: f64, keys: &[Key]) -> Vec<RampPiece> {
    let span = to - from;
    if span.is_nan() || span <= 0.0 {
        return vec![];
    }
    let whole = |speed| vec![RampPiece { from: round3(from), to: round3(to), speed }];
    if keys.is_empty() {
        return whole(1.0);
    }
    const N: usize = 240;
    let mut played = [0.0f64; N + 1];
    for i in 0..N {
        played[i + 1] = played[i] + span / N as f64 / speed_at(keys, (i as f64 + 0.5) / N as f64);
    }
    let total = played[N];
    let at = |target: f64| {
        let (mut lo, mut hi) = (0, N);
        while hi - lo > 1 {
            let m = (lo + hi) / 2;
            if played[m] <= target {
                lo = m;
            } else {
                hi = m;
            }
        }
        let seg = played[hi] - played[lo];
        (lo as f64 + if seg > 0.0 { (target - played[lo]) / seg } else { 0.0 }) / N as f64
    };
    let most = (span / MIN_PIECE).floor().min(MAX_RAMP_PIECES as f64) as usize;
    for n in (1..=most).rev() {
        let mut cuts = vec![from];
        cuts.extend((1..n).map(|i| round3(from + span * at(total * i as f64 / n as f64))));
        cuts.push(to);
        if cuts.windows(2).any(|w| w[1] - w[0] < MIN_PIECE - 1e-9) {
            continue;
        }
        return cuts
            .windows(2)
            .map(|w| {
                let mid = (w[0] + w[1]) / 2.0;
                // A single piece gets the average speed, so the clip keeps its length.
                let speed = if n == 1 { span / total } else { speed_at(keys, (mid - from) / span) };
                RampPiece { from: round3(w[0]), to: round3(w[1]), speed: round2(clamp_speed(speed)) }
            })
            .collect();
    }
    whole(round2(clamp_speed(span / total)))
}

/// `piecesDuration`: how long the pieces last as played.
pub fn pieces_duration(pieces: &[RampPiece]) -> f64 {
    pieces.iter().fold(0.0, |t, p| t + (p.to - p.from) / p.speed)
}

/// `sliceKeys`: the part of a curve between `a` and `b`, moved to start at 0 and stretched by `scale`.
pub fn slice_keys(keys: &[Key], a: f64, b: f64, scale: f64) -> Vec<Key> {
    if keys.is_empty() {
        return vec![];
    }
    let at = keys.iter().find(|k| (k.t - a).abs() < SAME);
    let mut out = vec![Key { t: 0.0, v: round3(key_value_at(keys, a, 1.0)), ease: at.map_or(Ease::Linear, |k| k.ease) }];
    out.extend(keys.iter().filter(|k| k.t > a + SAME && k.t < b - SAME).map(|k| Key { t: round3((k.t - a) * scale), v: k.v, ease: k.ease }));
    out.push(Key { t: round3((b - a) * scale), v: round3(key_value_at(keys, b, 1.0)), ease: Ease::Linear });
    out
}

/// The fields of a stretch that are curves in played seconds.
const CURVES: [&str; 10] = ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"];

/// Sets a member where it is, or adds it at the end.
pub(crate) fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.to_string(), value)),
    }
}

/// `rampSegments`: the stretch (a JSON object, its other fields carried along) as the plain stretches the export
/// plays; `ramp` is the curve or a preset id.
pub fn ramp_segments(seg: &Value, ramp: &Value) -> Vec<Value> {
    let keys = match ramp {
        Value::Str(id) => RAMP_PRESETS.iter().find(|p| p.id == id).map_or_else(Vec::new, |p| clean_ramp(&keys_value(p.keys))),
        other => clean_ramp(other),
    };
    let Value::Obj(members) = seg else { return vec![seg.clone()] };
    if keys.is_empty() {
        return vec![seg.clone()];
    }
    let n = |name: &str| seg.get(name).and_then(Value::as_f64);
    let (from, to, base) = (n("from").unwrap_or(f64::NAN), n("to").unwrap_or(f64::NAN), n("speed").unwrap_or(1.0));
    pieces_of(from, to, &keys)
        .iter()
        .enumerate()
        .map(|(i, p)| {
            // The old played time of this piece (at the stretch's own speed) and its new one.
            let (old_a, old_b, new_len) = ((p.from - from) / base, (p.to - from) / base, (p.to - p.from) / p.speed);
            let mut piece = members.clone();
            set(&mut piece, "from", Value::number(p.from));
            set(&mut piece, "to", Value::number(p.to));
            set(&mut piece, "speed", Value::number(p.speed));
            if p.speed == 1.0 {
                piece.retain(|(k, _)| k != "speed");
            }
            if i > 0 {
                piece.retain(|(k, _)| k != "into");
            }
            for c in CURVES {
                let curve = keys_from_value(seg.get(c));
                if !curve.is_empty() {
                    set(&mut piece, c, keys_value(&slice_keys(&curve, old_a, old_b, new_len / (old_b - old_a))));
                }
            }
            Value::Obj(piece)
        })
        .collect()
}

// Text keyframes (video-textkeys.ts).

/// `TEXT_KEY_RANGES`: each curve's name, least, most, and value when not animated, in the TypeScript's order.
pub const TEXT_KEY_RANGES: [(&str, f64, f64, f64); 4] = [("o", 0.0, 1.0, 1.0), ("s", 0.1, 4.0, 1.0), ("x", -1.0, 1.0, 0.0), ("y", -1.0, 1.0, 0.0)];

/// The curves of one text (opacity, size, place across and down); an empty one is not animated.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TextKeys {
    pub o: Vec<Key>,
    pub s: Vec<Key>,
    pub x: Vec<Key>,
    pub y: Vec<Key>,
}

impl TextKeys {
    /// The curves in the order of [`TEXT_KEY_RANGES`].
    pub fn curves(&self) -> [&[Key]; 4] {
        [&self.o, &self.s, &self.x, &self.y]
    }
}

/// `cleanTextKeys`: values in range, straight lines, inside the text's time; a curve that does nothing is dropped.
pub fn clean_text_keys(given: &Value, duration: f64) -> TextKeys {
    let curve = |i: usize| {
        let (name, min, max, rest) = TEXT_KEY_RANGES[i];
        let keys: Vec<Key> = given
            .get(name)
            .map_or_else(Vec::new, |g| clean_keys(g, min, max))
            .into_iter()
            .filter(|k| !duration.is_finite() || k.t <= duration)
            .map(|k| Key { ease: Ease::Linear, ..k })
            .collect();
        if keys.iter().any(|k| k.v != rest) { keys } else { vec![] }
    };
    TextKeys { o: curve(0), s: curve(1), x: curve(2), y: curve(3) }
}

/// `textKeysAt`: opacity, size and place `rel` seconds after the text's start, in that order.
pub fn text_keys_at(keys: &TextKeys, rel: f64) -> [f64; 4] {
    let curves = keys.curves();
    std::array::from_fn(|i| key_value_at(curves[i], rel, TEXT_KEY_RANGES[i].3))
}

/// `textKeysExpr`: the FFmpeg expressions of the curves that exist, moved by the text's start.
pub fn text_keys_expr(keys: &TextKeys, start: f64) -> KeysExpr {
    let expr = |ks: &[Key], fallback: f64, tv: &str| {
        let moved: Vec<Key> = ks.iter().map(|k| Key { t: k.t + start, ..*k }).collect();
        (!moved.is_empty()).then(|| key_expr(&moved, fallback, tv))
    };
    KeysExpr { o: expr(&keys.o, 1.0, "T"), s: expr(&keys.s, 1.0, "t"), x: expr(&keys.x, 0.0, "t"), y: expr(&keys.y, 0.0, "t") }
}
