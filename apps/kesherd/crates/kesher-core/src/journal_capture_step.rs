//! What one screen grab keeps (`captureOnce` in `packages/core/src/journal.ts`, after the grab): the frame's name,
//! the skip rule, the same-screen rule, the text cut and the state line. No I/O; nothing calls it yet.

use crate::idea_edit::{field, head};
use crate::journal_parse::skip_reason;
use kesher_base::json::Value;

/// A frame file name not in `taken`: `HHMMSS.jpg`, else `HHMMSS-2.jpg` and so on.
pub fn frame_name(stamp: &str, taken: &[&str]) -> String {
    let mut name = format!("{stamp}.jpg");
    let mut k = 2;
    while taken.contains(&name.as_str()) {
        name = format!("{stamp}-{k}.jpg");
        k += 1;
    }
    name
}

/// What to do with one grab.
#[derive(Debug, PartialEq)]
pub struct CaptureStep {
    /// The object for `captures.jsonl` (without `hash`).
    pub line: Value,
    /// The frame file written by the grab must be removed.
    pub remove_frame: bool,
    /// The hash to compare the next grab with.
    pub last_hash: String,
    /// The journal state's `last`: `{app, title, skipped?, idle?}`.
    pub last: Value,
    /// The grab came with screen text.
    pub read_text: bool,
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0),
        Some(_) => true,
    }
}

/// `cap` is the grab (`{t, app, title, frame?, hash?, text?, skipped?, idle?}`), `name` the frame's file name.
pub fn capture_step(cap: &Value, name: &str, exclude: &[&str], last_hash: &str) -> CaptureStep {
    let mut pairs = match cap {
        Value::Obj(pairs) => pairs.clone(),
        _ => Vec::new(),
    };
    let mut last_hash = last_hash.to_string();
    let mut remove_frame = false;
    let why = match field(cap, "skipped") {
        "" => skip_reason(field(cap, "app"), field(cap, "title"), exclude),
        given => Some(given),
    };
    if let Some(why) = why {
        remove_frame = true;
        pairs.retain(|(k, _)| k == "t" || k == "app");
        pairs.push(("title".to_string(), Value::text("")));
        pairs.push(("skipped".to_string(), Value::text(why)));
    } else if cap.get("frame").is_some() {
        let hash = field(cap, "hash");
        if !hash.is_empty() && hash == last_hash {
            remove_frame = true;
            pairs.retain(|(k, _)| k != "frame");
        } else if let Some(frame) = pairs.iter_mut().find(|(k, _)| k == "frame") {
            frame.1 = Value::text(name);
        }
        last_hash = hash.to_string();
    }
    for (key, value) in &mut pairs {
        if key == "text" {
            if let Some(cut) = value.as_str().map(|t| head(t, 6000)) {
                *value = Value::text(cut);
            }
        }
    }
    pairs.retain(|(k, _)| k != "hash");
    let line = Value::Obj(pairs);
    let mut last: Vec<(String, Value)> = ["app", "title"]
        .iter()
        .filter_map(|k| line.get(k).map(|v| (k.to_string(), v.clone())))
        .collect();
    if truthy(line.get("skipped")) {
        last.push(("skipped".to_string(), Value::text(field(&line, "skipped"))));
    }
    if truthy(line.get("idle")) {
        last.push(("idle".to_string(), Value::Bool(true)));
    }
    let read_text = line.get("text").is_some();
    CaptureStep {
        line,
        remove_frame,
        last_hash,
        last: Value::Obj(last),
        read_text,
    }
}
