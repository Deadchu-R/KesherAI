//! The video editor's timeline maths, ported from `packages/core/src/video-timeline.ts`: markers, snapping, Ripple
//! Delete, ripple and roll trims, what moves with them, and the cuts of the music. A stretch of the source is a JSON
//! object with `from`, `to` and maybe `speed`; its other fields are carried along. Nothing calls it yet;
//! `tests/video_timeline.rs` holds it to the TypeScript.

use crate::helper_model::to_fixed1;
use crate::json::Value;
use crate::video_timing::{js_round, keys_from_value, keys_value, round3, set, slice_keys};
use kesher_base::js;

/// At most this many markers.
pub const MAX_MARKERS: usize = 200;
/// A marker's name is at most this long.
pub const MAX_LABEL: usize = 40;
/// Two markers closer than this (seconds) are one.
const SAME: f64 = 0.1;
/// A piece is never shorter than this much of the source (seconds).
pub const MIN_SOURCE: f64 = 0.1;

/// `Math.min`: NaN wins.
fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}

/// `Math.max`: NaN wins.
fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// A named moment on the timeline.
#[derive(Debug, Clone, PartialEq)]
pub struct Marker {
    pub t: f64,
    pub label: String,
}

/// Sorted, near twins merged (the later one wins), at most [`MAX_MARKERS`].
fn tidy(mut markers: Vec<Marker>) -> Vec<Marker> {
    markers.sort_by(|a, b| a.t.total_cmp(&b.t));
    let mut merged: Vec<Marker> = vec![];
    for m in markers {
        match merged.last_mut() {
            Some(last) if m.t - last.t < SAME => *last = m,
            _ => merged.push(m),
        }
    }
    merged.truncate(MAX_MARKERS);
    merged
}

/// A marker kept as [`clean_markers`] keeps one.
fn marker(t: f64, label: &str) -> Option<Marker> {
    (t.is_finite() && (0.0..=86_400.0).contains(&t)).then(|| {
        let label = js::one_space(label);
        Marker { t: round3(t), label: js::head(js::trim(&label), MAX_LABEL).to_string() }
    })
}

/// `cleanMarkers`: safe markers from anything sent.
pub fn clean_markers(given: &Value) -> Vec<Marker> {
    let Value::Arr(items) = given else { return vec![] };
    let one = |g: &Value| marker(g.get("t").and_then(Value::as_f64)?, g.get("label").and_then(Value::as_str).unwrap_or(""));
    tidy(items.iter().take(MAX_MARKERS * 2).filter_map(one).collect())
}

/// Cleans markers already typed, as `cleanMarkers` cleans a list of them.
fn again(markers: impl Iterator<Item = Marker>) -> Vec<Marker> {
    tidy(markers.take(MAX_MARKERS * 2).filter_map(|m| marker(m.t, &m.label)).collect())
}

/// `addMarker`: the markers with one at `t` (it replaces a marker right there).
pub fn add_marker(markers: &[Marker], t: f64, label: &str) -> Vec<Marker> {
    let kept = markers.iter().filter(|m| (m.t - t).abs() >= SAME).cloned();
    again(kept.chain([Marker { t, label: label.to_string() }]))
}

/// `markerNear`: the first marker at `t`.
pub fn marker_near(markers: &[Marker], t: f64) -> Option<&Marker> {
    markers.iter().find(|m| (m.t - t).abs() < SAME)
}

/// `renameMarker`: the marker at `t` renamed.
pub fn rename_marker(markers: &[Marker], t: f64, label: &str) -> Vec<Marker> {
    let Some(at) = markers.iter().position(|m| (m.t - t).abs() < SAME) else { return markers.to_vec() };
    again(markers.iter().enumerate().map(|(i, m)| if i == at { Marker { t: m.t, label: label.to_string() } } else { m.clone() }))
}

/// `stepMarker`: the next marker's time after `t`, or the one before it.
pub fn step_marker(markers: &[Marker], t: f64, forward: bool) -> Option<f64> {
    let eps = 0.02;
    if forward { markers.iter().find(|m| m.t > t + eps).map(|m| m.t) } else { markers.iter().rev().find(|m| m.t < t - eps).map(|m| m.t) }
}

/// `snap`: the nearest point within reach, or `None` to stay at `t`.
pub fn snap(t: f64, points: &[f64], within: f64) -> Option<f64> {
    let mut best: Option<f64> = None;
    for &p in points {
        if p.is_finite() && (p - t).abs() <= within && best.is_none_or(|b| (p - t).abs() < (b - t).abs()) {
            best = Some(p);
        }
    }
    best
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn speed(clip: &Value) -> f64 {
    clip.get("speed").and_then(Value::as_f64).unwrap_or(1.0)
}

/// How long a stretch plays.
fn played(clip: &Value) -> f64 {
    (number(clip, "to") - number(clip, "from")) / speed(clip)
}

/// `editLength`: how long the stretches play together.
pub fn edit_length(clips: &[Value]) -> f64 {
    clips.iter().fold(0.0, |t, c| t + played(c))
}

/// `edgeTimes`: where each stretch starts and the last one ends.
pub fn edge_times(clips: &[Value]) -> Vec<f64> {
    let mut out = vec![0.0];
    let mut at = 0.0;
    for c in clips {
        at += played(c);
        out.push(round3(at));
    }
    out
}

/// The fields of a stretch that are curves in played seconds.
const CURVES: [&str; 10] = ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"];

/// A stretch with new ends, its curves cut to the played seconds `a` to `b`.
fn cut(clip: &Value, from: f64, to: f64, a: f64, b: f64) -> Vec<(String, Value)> {
    let mut piece = match clip {
        Value::Obj(members) => members.clone(),
        _ => vec![],
    };
    set(&mut piece, "from", Value::number(round3(from)));
    set(&mut piece, "to", Value::number(round3(to)));
    for c in CURVES {
        let curve = keys_from_value(clip.get(c));
        if !curve.is_empty() {
            set(&mut piece, c, keys_value(&slice_keys(&curve, a, b, 1.0)));
        }
    }
    piece
}

/// `rippleDelete`: the range `a` to `b` of the edit taken out and the rest closed up; `new_id` names the second half of
/// a stretch cut in two. Returns the stretches and how much shorter the edit got.
pub fn ripple_delete(clips: &[Value], a: f64, b: f64, mut new_id: Option<&mut dyn FnMut() -> f64>) -> (Vec<Value>, f64) {
    let (lo, hi, total) = (min(a, b), max(a, b), edit_length(clips));
    let span = hi - lo;
    if span.is_nan() || span <= 0.001 || hi <= 0.0 || lo >= total {
        return (clips.to_vec(), 0.0);
    }
    let mut out: Vec<Value> = vec![];
    let mut at = 0.0;
    for c in clips {
        let (len, speed, start) = (played(c), speed(c), at);
        let end = at + len;
        at = end;
        if hi <= start || lo >= end {
            out.push(c.clone());
            continue;
        }
        // The parts before and after the range, as played inside this clip.
        let head = if lo > start { lo - start } else { 0.0 };
        let tail = if hi < end { end - hi } else { 0.0 };
        let mut piece = |out: &mut Vec<Value>, from: f64, to: f64, ta: f64, tb: f64, cut_start: bool| {
            if to - from < MIN_SOURCE - 1e-9 {
                return;
            }
            let mut p = cut(c, from, to, ta, tb);
            if cut_start {
                p.retain(|(k, _)| k != "into");
            }
            if let (Some(new_id), Some(id)) = (new_id.as_mut(), c.get("id")) {
                if out.iter().any(|o| o.get("id") == Some(id)) {
                    set(&mut p, "id", Value::number(new_id()));
                }
            }
            out.push(Value::Obj(p));
        };
        let (from, to) = (number(c, "from"), number(c, "to"));
        if head > 0.0 {
            piece(&mut out, from, from + head * speed, 0.0, head, false);
        }
        if tail > 0.0 {
            piece(&mut out, to - tail * speed, to, len - tail, len, true);
        }
    }
    if out.is_empty() {
        return (clips.to_vec(), 0.0);
    }
    let removed = round3(total - edit_length(&out));
    (out, removed)
}

/// A stretch with its ends moved by `d_from` and `d_to` source seconds.
fn trimmed(clip: &Value, d_from: f64, d_to: f64) -> Value {
    let (speed, len) = (speed(clip), played(clip));
    let (a, b) = (d_from / speed, len + d_to / speed);
    Value::Obj(cut(clip, number(clip, "from") + d_from, number(clip, "to") + d_to, a, b))
}

/// `trimEdge`: one end of stretch `i` dragged by `dt` played seconds, kept inside the source.
pub fn trim_edge(clips: &[Value], i: usize, start: bool, dt: f64, source_len: f64) -> (Vec<Value>, f64) {
    let Some(c) = clips.get(i).filter(|_| dt.is_finite()) else { return (clips.to_vec(), 0.0) };
    let (speed, from, to) = (speed(c), number(c, "from"), number(c, "to"));
    let d = if start { min(to - MIN_SOURCE - from, max(-from, dt * speed)) } else { max(from + MIN_SOURCE - to, min(source_len - to, dt * speed)) };
    if d.abs() < 0.0005 {
        return (clips.to_vec(), 0.0);
    }
    let mut out = clips.to_vec();
    out[i] = trimmed(c, if start { d } else { 0.0 }, if start { 0.0 } else { d });
    (out, round3(d / speed))
}

/// `rollEdge`: the cut between stretches `i` and `i + 1` moved; `lens` are the two sources' lengths.
pub fn roll_edge(clips: &[Value], i: usize, dt: f64, lens: [f64; 2]) -> (Vec<Value>, f64) {
    let (Some(a), Some(b)) = (clips.get(i), clips.get(i + 1)) else { return (clips.to_vec(), 0.0) };
    if !dt.is_finite() {
        return (clips.to_vec(), 0.0);
    }
    let (ka, kb) = (speed(a), speed(b));
    // The cut may move as far as both clips allow, as played seconds.
    let lo = max((number(a, "from") + MIN_SOURCE - number(a, "to")) / ka, -number(b, "from") / kb);
    let hi = min((lens[0] - number(a, "to")) / ka, (number(b, "to") - MIN_SOURCE - number(b, "from")) / kb);
    let d = if lo > hi { 0.0 } else { min(hi, max(lo, dt)) };
    if d.abs() < 0.0005 {
        return (clips.to_vec(), 0.0);
    }
    let mut out = clips.to_vec();
    out[i] = trimmed(a, 0.0, d * ka);
    out[i + 1] = trimmed(b, d * kb, 0.0);
    (out, round3(d))
}

/// How the edit's clock changed.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TimeChange {
    /// The stretch `lo` to `hi` was taken out.
    Gap { lo: f64, hi: f64 },
    /// `by` seconds were put in at `at`.
    Open { at: f64, by: f64 },
}

/// `mapTime`: where the moment `t` lands after the change (`is_end`: it ends a span).
pub fn map_time(t: f64, change: TimeChange, is_end: bool) -> f64 {
    match change {
        TimeChange::Gap { lo, hi } => {
            let (lo, hi) = (min(lo, hi), max(lo, hi));
            let to = if t <= lo { t } else if t < hi { lo } else { t - (hi - lo) };
            round3(max(0.0, to))
        }
        TimeChange::Open { at, by } => {
            let after = if is_end { t > at } else { t >= at };
            round3(max(0.0, if after { t + by } else { t }))
        }
    }
}

/// `trimChange`: what a trim of `delta` seconds at a clip's end does to the clock.
pub fn trim_change(clip_end: f64, delta: f64) -> Option<TimeChange> {
    if !clip_end.is_finite() || !delta.is_finite() || delta.abs() < 0.0005 {
        return None;
    }
    Some(if delta < 0.0 { TimeChange::Gap { lo: clip_end + delta, hi: clip_end } } else { TimeChange::Open { at: clip_end, by: delta } })
}

/// `moveSpans`: each span (an object with `start` and `end`) after the change; `None` for one that all but vanished.
pub fn move_spans(spans: &[Value], change: TimeChange, min_len: f64) -> Vec<Option<Value>> {
    spans
        .iter()
        .map(|s| {
            let (start, end) = (map_time(number(s, "start"), change, false), map_time(number(s, "end"), change, true));
            if end - start < min_len {
                return None;
            }
            let mut members = match s {
                Value::Obj(members) => members.clone(),
                _ => vec![],
            };
            set(&mut members, "start", Value::number(start));
            set(&mut members, "end", Value::number(end));
            Some(Value::Obj(members))
        })
        .collect()
}

/// `moveMarkers`: the markers after the change; one inside a gap goes.
pub fn move_markers(markers: &[Marker], change: TimeChange) -> Vec<Marker> {
    let kept = |m: &&Marker| match change {
        TimeChange::Gap { lo, hi } => m.t <= min(lo, hi) || m.t >= max(lo, hi),
        TimeChange::Open { .. } => true,
    };
    again(markers.iter().filter(kept).map(|m| Marker { t: map_time(m.t, change, false), label: m.label.clone() }))
}

/// `x.toFixed(1)`.
pub(crate) fn fixed1(x: f64) -> String {
    format!("{}{}", if x < 0.0 { "-" } else { "" }, to_fixed1(x.abs()))
}

/// `trimReadout`: the new length and how much it changed, as the page shows them.
pub fn trim_readout(was: f64, now: f64) -> (String, String) {
    let d = js_round((now - was) * 10.0) / 10.0;
    let delta = if d == 0.0 { "0.0".to_string() } else { format!("{}{}", if d > 0.0 { "+" } else { "−" }, fixed1(d.abs())) };
    (fixed1(now), delta)
}

/// `keepAround`: the stretches of `seconds` left when the `(start, end)` ranges are taken out.
pub fn keep_around(seconds: f64, ranges: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut cuts: Vec<(f64, f64)> = ranges.iter().map(|&(s, e)| (max(0.0, min(s, e)), min(seconds, max(s, e)))).filter(|(a, b)| b - a > 0.001).collect();
    cuts.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut keep = vec![];
    let mut at: f64 = 0.0;
    for (a, b) in cuts {
        if a - at >= MIN_SOURCE {
            keep.push((round3(at), round3(a)));
        }
        at = max(at, b);
    }
    if seconds - at >= MIN_SOURCE {
        keep.push((round3(at), round3(seconds)));
    }
    keep
}

/// `musicSource`: where in the music file the moment `rel` of the track plays, past the cuts.
pub fn music_source(cuts: &[(f64, f64)], rel: f64) -> f64 {
    let mut s = rel;
    for &(a, b) in cuts {
        if s >= a {
            s += b - a;
        }
    }
    round3(s)
}

/// `cutMusic`: the music's cuts with the edit's range `lo` to `hi` added.
pub fn cut_music(cuts: &[(f64, f64)], start: f64, duration: f64, lo: f64, hi: f64) -> Vec<(f64, f64)> {
    let (from, to) = (max(lo, start) - start, hi - start);
    let long_enough = |x: f64| x > 0.001;
    if !long_enough(to - from) {
        return cuts.to_vec();
    }
    let (a, b) = (music_source(cuts, from), min(duration, music_source(cuts, to)));
    if !long_enough(b - a) {
        return cuts.to_vec();
    }
    let mut all = cuts.to_vec();
    all.push((a, b));
    all.sort_by(|p, q| p.0.total_cmp(&q.0));
    let mut out: Vec<(f64, f64)> = vec![];
    for (x, y) in all {
        match out.last_mut() {
            Some(last) if x <= last.1 + 0.001 => last.1 = max(last.1, y),
            _ => out.push((x, y)),
        }
    }
    out
}

/// `Number(string)`.
fn number_of_text(s: &str) -> f64 {
    let s = js::trim(s);
    if s.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = s.get(..2).filter(|p| p.eq_ignore_ascii_case(prefix)).and(s.get(2..)) {
            let valid = !digits.is_empty() && digits.chars().all(|c| c.is_digit(radix));
            return if valid { digits.chars().fold(0.0, |n, c| n * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0))) } else { f64::NAN };
        }
    }
    match s {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if s.chars().all(|c| c.is_ascii_digit() || ".eE+-".contains(c)) => s.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// `Number(value)` for a JSON value (`None`: undefined).
fn to_number(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Num(n)) => n.parse().unwrap_or(f64::NAN),
        Some(Value::Str(s)) => number_of_text(s),
        // An array is its text first: empty is 0, one number or string is itself.
        Some(Value::Arr(items)) => match items.as_slice() {
            [] | [Value::Null] => 0.0,
            [one @ (Value::Num(_) | Value::Str(_) | Value::Arr(_))] => to_number(Some(one)),
            _ => f64::NAN,
        },
        _ => f64::NAN,
    }
}

/// `cleanMusicCuts`: pairs in order, not overlapping, from the first 100 sent.
pub fn clean_music_cuts(given: &Value) -> Vec<(f64, f64)> {
    let Value::Arr(items) = given else { return vec![] };
    let mut out: Vec<(f64, f64)> = vec![];
    for g in items.iter().take(100) {
        let pair = match g {
            Value::Arr(pair) => pair.as_slice(),
            _ => &[],
        };
        let at = |i: usize| if matches!(g, Value::Arr(_)) { to_number(pair.get(i)) } else { f64::NAN };
        let (a, b) = (at(0), at(1));
        if a.is_finite() && b.is_finite() && a >= out.last().map_or(0.0, |p| p.1) && b - a > 0.001 && b <= 86_400.0 {
            out.push((a, b));
        }
    }
    out
}
