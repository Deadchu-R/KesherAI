//! Deleting from the journal (`forgetDay`, `forgetRecent`, `cleanup` in `packages/core/src/journal.ts`). Stricter
//! than the TypeScript: nothing is deleted or written through a linked day, frames or recordings folder, and a frame
//! name from `captures.jsonl` must be a plain file name. Nothing calls it yet.

use crate::config_keep::parse_as_javascript;
use crate::ffmpeg::{prune_recordings, StdFs};
use crate::idea_edit::field;
use crate::journal_meetings::{is_day, meetings, set_recording};
use crate::journal_parse::day_key;
use crate::js_coerce;
use crate::routines_2::pretty;
use kesher_base::json::Value;
use std::io;
use std::path::Path;

const DAY_MS: f64 = 86_400_000.0;

fn is_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

fn refuse_links(paths: &[&Path]) -> io::Result<()> {
    if paths.iter().any(|p| is_link(p)) {
        return Err(io::Error::other("A link in the journal folder."));
    }
    Ok(())
}

fn missing_is_fine(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// `rm(path, {recursive, force})`: a link is removed itself, never what it points at.
fn remove_all(path: &Path) -> io::Result<()> {
    missing_is_fine(std::fs::symlink_metadata(path).and_then(|m| {
        if m.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            // A link to a folder needs `remove_dir` on Windows.
            std::fs::remove_file(path).or_else(|e| std::fs::remove_dir(path).map_err(|_| e))
        }
    }))
}

/// The days that have a journal, newest first.
pub fn days(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| is_day(name))
        .collect();
    out.sort_by(|a, b| b.cmp(a));
    out
}

/// Deletes a whole day, and the day from `entities.json` (an entity with no day left goes with it).
pub fn forget_day(dir: &Path, day: &str) -> io::Result<()> {
    if !is_day(day) {
        return Ok(());
    }
    remove_all(&dir.join(day))?;
    let file = dir.join("entities.json");
    let entities = std::fs::read(&file)
        .ok()
        .and_then(|b| parse_as_javascript(&String::from_utf8_lossy(&b)));
    let mut kept = Vec::new();
    if let Some(Value::Arr(entities)) = entities {
        for mut entity in entities {
            let Value::Obj(members) = &mut entity else {
                continue;
            };
            let Some((_, Value::Arr(of))) = members.iter_mut().find(|(k, _)| k == "days") else {
                return Err(io::Error::other("An entity without days."));
            };
            of.retain(|d| d.as_str() != Some(day));
            if !of.is_empty() {
                kept.push(entity);
            }
        }
    }
    std::fs::create_dir_all(dir)?;
    let mut text = String::new();
    pretty(&Value::Arr(kept), "  ", 0, &mut text);
    std::fs::write(file, text)
}

fn plain_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':', '\0'])
}

/// Deletes the last `minutes` of today (pictures and text); answers how many captures went.
pub fn forget_recent(
    dir: &Path,
    minutes: f64,
    now: f64,
    offset: &dyn Fn(f64) -> i32,
) -> io::Result<usize> {
    let folder = dir.join(day_key(now, offset));
    let frames = folder.join("frames");
    let log = folder.join("captures.jsonl");
    refuse_links(&[&folder, &frames, &log])?;
    let from = now - minutes * 60_000.0;
    let raw = std::fs::read(&log).unwrap_or_default();
    let caps: Vec<Value> = String::from_utf8_lossy(&raw)
        .split('\n')
        .filter(|line| !line.is_empty())
        .filter_map(parse_as_javascript)
        .collect();
    if caps.contains(&Value::Null) {
        return Err(io::Error::other("A capture that is null."));
    }
    let time = |c: &Value| c.get("t").map_or(f64::NAN, js_coerce::number);
    let mut dropped = 0;
    for cap in caps.iter().filter(|c| time(c) >= from) {
        dropped += 1;
        let frame = field(cap, "frame");
        if plain_name(frame) {
            missing_is_fine(std::fs::remove_file(frames.join(frame)))?;
        }
    }
    let kept: Vec<String> = caps
        .iter()
        .filter(|c| time(c) < from)
        .map(Value::write)
        .collect();
    let end = if caps.len() > dropped { "\n" } else { "" };
    std::fs::write(log, format!("{}{end}", kept.join("\n")))?;
    Ok(dropped)
}

/// Days from 1970-01-01 to a date of the Gregorian calendar.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// `new Date(`${day}T23:59:59`).getTime()`: local time; a day past the month's end (up to 31) rolls over.
fn end_of_day(day: &str, offset: &dyn Fn(f64) -> i32) -> Option<f64> {
    let part = |r: std::ops::Range<usize>| day.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (part(0..4)?, part(5..7)?, part(8..10)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let local = (days_from_civil(y, m, 1) + d - 1) as f64 * DAY_MS + DAY_MS - 1000.0;
    Some(local - f64::from(offset(local)) * 60_000.0)
}

/// The keep times of the settings, in days.
pub struct Keep {
    pub text_days: f64,
    pub frames_days: f64,
    pub recording_days: f64,
}

/// Deletes old pictures, old text and old meeting recordings; a meeting forgets a recording that is gone.
pub fn cleanup(dir: &Path, keep: &Keep, now: f64, offset: &dyn Fn(f64) -> i32) -> io::Result<()> {
    for day in days(dir) {
        let Some(end) = end_of_day(&day, offset) else {
            continue;
        };
        let age = (now - end) / DAY_MS;
        let folder = dir.join(&day);
        if age > keep.text_days {
            remove_all(&folder)?;
        } else if age > keep.frames_days && !is_link(&folder) {
            remove_all(&folder.join("frames"))?;
        }
    }
    if is_link(&dir.join("recordings")) {
        return Ok(());
    }
    let gone = prune_recordings(&StdFs, dir, keep.recording_days, now);
    if gone.is_empty() {
        return Ok(());
    }
    for day in days(dir) {
        let folder = dir.join(&day);
        if is_link(&folder) || is_link(&folder.join("meetings")) {
            continue;
        }
        for meeting in meetings(dir, &day) {
            let id = field(&meeting, "id");
            let kept = meeting.get("recording").is_some_and(|r| *r != Value::Null);
            if kept && gone.iter().any(|g| g == id) {
                // One meeting that cannot be saved does not stop the others.
                let _ = set_recording(dir, &day, id, None);
            }
        }
    }
    Ok(())
}
