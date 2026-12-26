//! `POST /api/journal/search/days` (K52): the part of `Journal.search` (packages/core/src/journal.ts) that reads every
//! day's screen text, observations, actions and meetings, newest day first; read-only. The app sends the lower-case
//! words, how many results it already has (its entities, which are in its memory) and the limit, and merges both.
//! Change both sides together. Declined: a file that is there and cannot be read as the app would, a value of another
//! kind, a snippet with half an emoji cut into it, and more than 10 s.

use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::list_folder;

use super::journal_chats::cut;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/journal/search/days", handle: |req, host| search(req, host).unwrap_or_else(Response::declined) }];

const MAX_TIME: Duration = Duration::from_secs(10);
/// The most read of one day's file.
pub(super) const MAX_FILE: u64 = 64 * 1024 * 1024;

struct Query<'a> {
    words: Vec<&'a str>,
    out: Vec<(f64, Json)>,
}

impl Query<'_> {
    fn hit(&self, text: &str) -> bool {
        let low = text.to_lowercase();
        self.words.iter().all(|w| low.contains(w))
    }

    fn snip(&self, text: &str) -> Option<String> {
        cut(text, &text.to_lowercase(), &self.words).ok()
    }

    fn add(&mut self, kind: &str, day: &str, t: &Json, title: &str, snippet: &str, frame: Option<&str>) -> Option<()> {
        let at = t.as_f64()?;
        let mut hit = vec![("kind".into(), Json::text(kind)), ("day".into(), Json::text(day)), ("t".into(), t.clone()), ("title".into(), Json::text(title)), ("snippet".into(), Json::text(snippet))];
        hit.extend(frame.map(|f| ("frame".into(), Json::text(f))));
        self.out.push((at, Json::Obj(hit)));
        Some(())
    }
}

/// A file's text; `Ok(None)` when it is not there.
pub(super) fn text_of(file: &Path) -> Option<Option<String>> {
    match fs::metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(None),
        Ok(meta) if meta.len() <= MAX_FILE => Some(Some(String::from_utf8_lossy(&fs::read(file).ok()?).into_owned())),
        _ => None,
    }
}

fn string<'a>(value: &'a Json, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Json::as_str)
}

/// `value ?? ""` for a string.
fn or_empty<'a>(value: &'a Json, key: &str) -> Option<&'a str> {
    match value.get(key) {
        None | Some(Json::Null) => Some(""),
        Some(v) => v.as_str(),
    }
}

pub(super) fn list<'a>(value: &'a Json, key: &str) -> Option<&'a [Json]> {
    match value.get(key) {
        Some(Json::Arr(items)) => Some(items),
        _ => None,
    }
}

fn insights(q: &mut Query<'_>, dir: &Path, day: &str) -> Option<()> {
    let Some(text) = text_of(&dir.join("insights.json"))? else { return Some(()) };
    let all = Json::parse(&text)?;
    for o in list(&all, "observations")? {
        let body = string(o, "text")?;
        if q.hit(body) {
            let snippet = q.snip(body)?;
            q.add("observation", day, o.get("t0")?, or_empty(o, "kind")?, &snippet, None)?;
        }
    }
    for a in list(&all, "actions")? {
        let body = string(a, "text")?;
        if q.hit(body) {
            q.add("action", day, a.get("t")?, or_empty(a, "who")?, body, None)?;
        }
    }
    Some(())
}

fn meetings(q: &mut Query<'_>, dir: &Path, day: &str) -> Option<()> {
    let folder = dir.join("meetings");
    let mut found: Vec<(f64, Json)> = Vec::new();
    for (name, _) in list_folder(&folder)? {
        let id = name.strip_suffix(".json").unwrap_or(&name);
        // `^[a-f0-9-]{36}$`: any other name is no meeting.
        if id.len() != 36 || !id.bytes().all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9' | b'-')) {
            continue;
        }
        // The app reads `<id>.json` for a name without it too.
        if id.len() == name.len() {
            return None;
        }
        let meeting = Json::parse(&text_of(&folder.join(&name))??)?;
        let t0 = meeting.get("t0")?.as_f64()?;
        found.push((t0, meeting));
    }
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (_, m) in found {
        let title = string(&m, "title")?;
        let summary = match m.get("summary") {
            None | Some(Json::Null) => None,
            Some(v) => Some(v.as_str()?),
        };
        let mut seg = None;
        for s in list(&m, "segments")? {
            if q.hit(string(s, "text")?) {
                seg = Some(s);
                break;
            }
        }
        if seg.is_some() || q.hit(&format!("{title} {}", summary.unwrap_or(""))) {
            let body = seg.and_then(|s| string(s, "text")).or(summary).unwrap_or(title);
            let snippet = q.snip(body)?;
            let t = seg.and_then(|s| s.get("t")).filter(|t| **t != Json::Null).or_else(|| m.get("t0"))?;
            q.add("meeting", day, t, title, &snippet, None)?;
        }
    }
    Some(())
}

fn captures(q: &mut Query<'_>, dir: &Path, day: &str, until: Instant) -> Option<()> {
    let Some(text) = text_of(&dir.join("captures.jsonl"))? else { return Some(()) };
    let mut last = String::new();
    for (i, line) in text.split('\n').filter(|l| !l.is_empty()).enumerate() {
        if i % 500 == 0 && Instant::now() > until {
            return None;
        }
        // A line that is not JSON is skipped by the app too.
        let Some(c) = Json::parse(line) else { continue };
        let (app, title) = (string(&c, "app"), string(&c, "title"));
        let body = or_empty(&c, "text")?;
        if !matches!(c.get("skipped"), None | Some(Json::Null)) && c.get("skipped") != Some(&Json::text("")) {
            continue;
        }
        if !q.hit(&format!("{}\n{body}", title?)) {
            continue;
        }
        let (app, title) = (app?, title?);
        let key = format!("{app}|{title}");
        if key == last {
            continue;
        }
        last = key;
        let snippet = q.snip(if !body.is_empty() && q.hit(body) { body } else { title })?;
        let frame = or_empty(&c, "frame")?;
        q.add("screen", day, c.get("t")?, &format!("{app} — {title}"), &snippet, Some(frame).filter(|f| !f.is_empty()))?;
    }
    Some(())
}

/// `\d{4}-\d{2}-\d{2}`.
pub(super) fn is_day(name: &str) -> bool {
    name.len() == 10 && name.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p })
}

fn search(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let journal = host.data_dir()?.join("journal");
    let body = req.json()?;
    let Json::Arr(words) = body.get("words")? else { return None };
    let words = words.iter().map(Json::as_str).collect::<Option<Vec<&str>>>()?;
    let have = body.get("have")?.as_f64()? as usize;
    let limit = (body.get("limit")?.as_f64()? as usize).min(500);
    if words.is_empty() {
        return None;
    }
    let until = Instant::now() + MAX_TIME;
    let mut days: Vec<String> = list_folder(&journal)?.into_iter().map(|(name, _)| name).filter(|name| is_day(name)).collect();
    days.reverse();
    let mut q = Query { words, out: Vec::new() };
    for day in days {
        if Instant::now() > until {
            return None;
        }
        let dir = journal.join(&day);
        if !dir.is_dir() {
            continue;
        }
        insights(&mut q, &dir, &day)?;
        meetings(&mut q, &dir, &day)?;
        captures(&mut q, &dir, &day, until)?;
        if have + q.out.len() > limit * 3 {
            break;
        }
    }
    // Newest first, equal times as found; the app merges its own before them.
    q.out.sort_by(|a, b| b.0.total_cmp(&a.0));
    q.out.truncate(limit);
    let results: Vec<Json> = q.out.into_iter().map(|(_, hit)| hit).collect();
    if results.iter().any(|hit| hit.write().contains('\u{fffd}')) {
        return None;
    }
    Some(Response::ok(&Json::Obj(vec![("results".into(), Json::Arr(results))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn obj(text: &str) -> Json {
        Json::parse(text).expect("test fixture is JSON")
    }

    #[test]
    fn is_day_accepts_day_names() {
        assert!(is_day("2026-12-25"));
        assert!(is_day("0000-00-00"));
        assert!(is_day("9999-99-99"));
    }

    #[test]
    fn is_day_rejects_bad_formats() {
        assert!(!is_day(""));
        assert!(!is_day("2026-12-2"));
        assert!(!is_day("2026-12-250"));
        assert!(!is_day("2026/12/25"));
        assert!(!is_day("2026-12-2x"));
        assert!(!is_day("2026-1-25"));
        assert!(!is_day("abcd-12-25"));
        assert!(!is_day("2026-12-25 "));
        assert!(!is_day("2026-12-25\n"));
        assert!(!is_day("2026_12_25"));
    }

    #[test]
    fn string_reads_a_present_string() {
        let value = obj(r#"{"text":"hello"}"#);
        assert_eq!(string(&value, "text"), Some("hello"));
    }

    #[test]
    fn string_is_none_when_missing_or_wrong_type() {
        let value = obj(r#"{"text":"hello","n":1,"b":true,"z":null,"a":[],"o":{}}"#);
        assert_eq!(string(&value, "missing"), None);
        assert_eq!(string(&value, "n"), None);
        assert_eq!(string(&value, "b"), None);
        assert_eq!(string(&value, "z"), None);
        assert_eq!(string(&value, "a"), None);
        assert_eq!(string(&value, "o"), None);
        assert_eq!(string(&Json::text("not an object"), "text"), None);
    }

    #[test]
    fn or_empty_falls_back_for_missing_and_null() {
        let value = obj(r#"{"text":"hello","z":null}"#);
        assert_eq!(or_empty(&value, "missing"), Some(""));
        assert_eq!(or_empty(&value, "z"), Some(""));
        assert_eq!(or_empty(&value, "text"), Some("hello"));
        assert_eq!(or_empty(&Json::text("not an object"), "text"), Some(""));
    }

    #[test]
    fn or_empty_is_none_for_wrong_type() {
        let value = obj(r#"{"n":1,"b":true,"a":[],"o":{}}"#);
        assert_eq!(or_empty(&value, "n"), None);
        assert_eq!(or_empty(&value, "b"), None);
        assert_eq!(or_empty(&value, "a"), None);
        assert_eq!(or_empty(&value, "o"), None);
    }

    #[test]
    fn or_empty_keeps_an_empty_string() {
        let value = obj(r#"{"text":""}"#);
        assert_eq!(or_empty(&value, "text"), Some(""));
    }

    #[test]
    fn list_reads_a_present_array() {
        let value = obj(r#"{"items":[1,2,3]}"#);
        let items = list(&value, "items").expect("array");
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].as_f64(), Some(1.0));
    }

    #[test]
    fn list_is_none_when_missing_or_wrong_type() {
        let value = obj(r#"{"text":"hello","n":1,"b":true,"z":null,"o":{}}"#);
        assert_eq!(list(&value, "missing"), None);
        assert_eq!(list(&value, "text"), None);
        assert_eq!(list(&value, "n"), None);
        assert_eq!(list(&value, "b"), None);
        assert_eq!(list(&value, "z"), None);
        assert_eq!(list(&value, "o"), None);
        assert_eq!(list(&Json::text("not an object"), "items"), None);
    }

    #[test]
    fn list_keeps_an_empty_array() {
        let value = obj(r#"{"items":[]}"#);
        assert_eq!(list(&value, "items").map(<[_]>::len), Some(0));
    }
}
