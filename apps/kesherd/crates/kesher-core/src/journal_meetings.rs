//! The journal's meeting files (`saveMeeting`, `meeting`, `meetings`, `addSegment`, `setRecording`,
//! `replaceOthers`, `deleteMeeting` in `packages/core/src/journal.ts`). A meeting is a JSON object, so fields this
//! file does not know are kept. Nothing calls it yet.

use crate::config_keep::parse_as_javascript;
use crate::idea_edit::{field, head};
use crate::routines_2::pretty;
use kesher_base::js;
use kesher_base::json::Value;
use std::path::{Path, PathBuf};

const NO_MEETING: &str = "No such meeting.";

/// `^\d{4}-\d{2}-\d{2}$`.
pub fn is_day(day: &str) -> bool {
    day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 => b == b'-',
            _ => b.is_ascii_digit(),
        })
}

fn is_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9' | b'-'))
}

fn path(dir: &Path, day: &str, id: &str) -> Result<PathBuf, String> {
    if !is_day(day) || !is_id(id) {
        return Err(NO_MEETING.into());
    }
    Ok(dir.join(day).join("meetings").join(format!("{id}.json")))
}

/// Writes a meeting (two-space JSON). `dir` is the journal folder here and below.
pub fn save_meeting(dir: &Path, day: &str, meeting: &Value) -> Result<(), String> {
    let file = path(dir, day, field(meeting, "id"));
    let folder = dir.join(day).join("meetings");
    let file = file?;
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let mut text = String::new();
    pretty(meeting, "  ", 0, &mut text);
    std::fs::write(file, text).map_err(|e| e.to_string())
}

/// One meeting; none when the names are wrong, or the file is missing or not JSON.
pub fn meeting(dir: &Path, day: &str, id: &str) -> Option<Value> {
    let bytes = std::fs::read(path(dir, day, id).ok()?).ok()?;
    parse_as_javascript(&String::from_utf8_lossy(&bytes))
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn by(key: &'static str) -> impl Fn(&Value, &Value) -> std::cmp::Ordering {
    move |a, b| {
        number(a, key)
            .partial_cmp(&number(b, key))
            .unwrap_or(std::cmp::Ordering::Equal)
    }
}

/// A day's meetings, by start time.
pub fn meetings(dir: &Path, day: &str) -> Vec<Value> {
    if !is_day(day) {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(dir.join(day).join("meetings")) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    let mut out: Vec<Value> = names
        .iter()
        .filter_map(|f| meeting(dir, day, f.strip_suffix(".json").unwrap_or(f)))
        .collect();
    out.sort_by(by("t0"));
    out
}

/// Loads a meeting, changes its members and saves it.
fn change(
    dir: &Path,
    day: &str,
    id: &str,
    with: impl FnOnce(&mut Vec<(String, Value)>) -> Result<(), String>,
) -> Result<Value, String> {
    let Some(Value::Obj(mut members)) = meeting(dir, day, id) else {
        return Err(NO_MEETING.into());
    };
    with(&mut members)?;
    let out = Value::Obj(members);
    save_meeting(dir, day, &out)?;
    Ok(out)
}

fn segments(members: &mut [(String, Value)]) -> Result<&mut Vec<Value>, String> {
    match members.iter_mut().find(|(k, _)| k == "segments") {
        Some((_, Value::Arr(items))) => Ok(items),
        _ => Err("The meeting has no segments.".into()),
    }
}

/// Adds what was said in one piece of the recording; `now` stands in for a time that is not finite.
#[allow(clippy::too_many_arguments)]
pub fn add_segment(
    dir: &Path,
    day: &str,
    id: &str,
    t: f64,
    text: &str,
    who: Option<&str>,
    parts: Option<&[Value]>,
    now: f64,
) -> Result<Value, String> {
    change(dir, day, id, |members| {
        let all = segments(members)?;
        let clean = js::trim(text);
        if !clean.is_empty() {
            let t = if t.is_finite() { t } else { now };
            let mut segment = vec![
                ("t".to_string(), Value::number(t)),
                ("text".to_string(), Value::Str(head(clean, 8000))),
            ];
            if let Some(who) = who.filter(|w| !w.is_empty()) {
                segment.push(("who".to_string(), Value::text(who)));
            }
            if let Some(parts) = parts.filter(|p| !p.is_empty()) {
                segment.push(("parts".to_string(), Value::Arr(parts.to_vec())));
            }
            all.push(Value::Obj(segment));
        }
        all.sort_by(by("t"));
        Ok(())
    })
}

/// Notes the kept recording, or with `None` that there is none.
pub fn set_recording(
    dir: &Path,
    day: &str,
    id: &str,
    recording: Option<&Value>,
) -> Result<(), String> {
    change(dir, day, id, |members| {
        match recording {
            Some(rec) => match members.iter_mut().find(|(k, _)| k == "recording") {
                Some(member) => member.1 = rec.clone(),
                None => members.push(("recording".to_string(), rec.clone())),
            },
            None => members.retain(|(k, _)| k != "recording"),
        }
        Ok(())
    })
    .map(drop)
}

/// Puts `others` in place of the call's segments and drops every segment's `parts`.
pub fn replace_others(
    dir: &Path,
    day: &str,
    id: &str,
    others: &[Value],
) -> Result<(), String> {
    change(dir, day, id, |members| {
        let all = segments(members)?;
        all.retain(|x| field(x, "who") != "others");
        all.extend_from_slice(others);
        all.sort_by(by("t"));
        for segment in all {
            if let Value::Obj(pairs) = segment {
                pairs.retain(|(k, _)| k != "parts");
            }
        }
        Ok(())
    })
    .map(drop)
}

/// Deletes a meeting record; one that is not there is fine.
pub fn delete_meeting(dir: &Path, day: &str, id: &str) -> Result<(), String> {
    match std::fs::remove_file(path(dir, day, id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}
