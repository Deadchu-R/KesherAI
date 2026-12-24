//! `POST /api/journal/captures` (K52): the screen captures of some days, cut to what `Journal.day` and `Journal.week`
//! (packages/core/src/journal.ts) use; read-only. The app computes the statistics itself. `text` 0 keeps only what
//! `dayStats` reads; otherwise each capture whole, its text cut to at least that many UTF-16 units (never through a
//! character: the app cuts to the exact length). Change both sides together. Declined: a file that is there and too big
//! or cannot be read, a line the app would read otherwise, and more than 10 s.

use std::path::Path;
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/journal/captures", handle: |req, host| captures(req, host).unwrap_or_else(Response::declined) }];

const MAX_TIME: Duration = Duration::from_secs(10);
/// The most read of one day's file.
const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_DAYS: usize = 7;

/// `\d{4}-\d{2}-\d{2}`.
fn is_day(name: &str) -> bool {
    name.len() == 10 && name.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p })
}

/// The start of the text that holds its first `units` UTF-16 units whole.
fn start(text: &str, units: usize) -> &str {
    let mut seen = 0;
    for (at, c) in text.char_indices() {
        if seen >= units {
            return &text[..at];
        }
        seen += c.len_utf16();
    }
    text
}

/// One line as the app needs it; `None` for one it might read otherwise.
fn row(capture: Json, units: usize) -> Option<Json> {
    let Json::Obj(mut members) = capture else { return None };
    if units == 0 {
        members.retain(|(key, _)| matches!(key.as_str(), "t" | "app" | "title" | "idle"));
    } else if let Some((_, text)) = members.iter_mut().find(|(key, _)| key == "text") {
        match text {
            Json::Str(s) => s.truncate(start(s, units).len()),
            Json::Null => {}
            _ => return None,
        }
    }
    let row = Json::Obj(members);
    as_javascript(&row).then_some(row)
}

/// A day's captures; a day without the file has none.
fn day_rows(file: &Path, units: usize, until: Instant) -> Option<Vec<Json>> {
    if matches!(std::fs::metadata(file), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Some(Vec::new());
    }
    let text = read_text(file, MAX_FILE)?;
    let mut rows = Vec::new();
    for (i, line) in text.split('\n').filter(|l| !l.is_empty()).enumerate() {
        if i % 500 == 0 && Instant::now() > until {
            return None;
        }
        // A line that is not JSON is skipped by the app too.
        let Some(capture) = Json::parse(line) else { continue };
        rows.push(row(capture, units)?);
    }
    Some(rows)
}

fn captures(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let journal = host.data_dir()?.join("journal");
    let body = req.json()?;
    let Json::Arr(days) = body.get("days")? else { return None };
    let units = body.get("text")?.as_f64()? as usize;
    if days.len() > MAX_DAYS {
        return None;
    }
    let until = Instant::now() + MAX_TIME;
    let mut out = Vec::new();
    for day in days {
        let day = day.as_str().filter(|d| is_day(d))?;
        out.push(Json::Arr(day_rows(&journal.join(day).join("captures.jsonl"), units, until)?));
    }
    Some(Response::ok(&Json::Obj(vec![("days".into(), Json::Arr(out))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_never_cut_through_a_character() {
        assert_eq!(start("abc", 5), "abc");
        assert_eq!(start("abc", 2), "ab");
        assert_eq!(start("a😀b", 2), "a😀", "the app cuts the pair itself");
    }

    #[test]
    fn rows_keep_what_the_app_uses() {
        let one = |line: &str, units| row(Json::parse(line).unwrap(), units).map(|r| r.write());
        assert_eq!(one(r#"{"t":1,"app":"a","title":"b","text":"long","idle":true}"#, 0).unwrap(), r#"{"t":1,"app":"a","title":"b","idle":true}"#);
        assert_eq!(one(r#"{"t":1,"text":"long","frame":"f"}"#, 2).unwrap(), r#"{"t":1,"text":"lo","frame":"f"}"#);
        assert_eq!(one(r#"{"t":1,"text":"ab\ud800"}"#, 2).unwrap(), r#"{"t":1,"text":"ab"}"#, "half a pair past the cut");
        assert_eq!(one(r#"{"t":1,"text":"ab\ud800"}"#, 9), None);
        assert_eq!(one("null", 9), None);
    }
}
