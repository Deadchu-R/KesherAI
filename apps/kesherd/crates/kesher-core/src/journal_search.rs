//! `search` of `journal.ts`, the journal half: entities, then per day the observations, actions, meetings and screen
//! text. Nothing calls it yet.

use crate::json::Value;
use kesher_base::js;

/// What the search reads.
pub trait SearchHost {
    /// The entities as `entities.json` keeps them.
    fn entities(&self) -> Vec<Value>;
    /// The day keys, in the order `days()` gives them.
    fn days(&self) -> Vec<String>;
    /// A day's `insights`: `{observations, actions}`.
    fn insights(&self, day: &str) -> Value;
    /// A day's meetings.
    fn meetings(&self, day: &str) -> Vec<Value>;
    /// A day's captures.
    fn captures(&self, day: &str) -> Vec<Value>;
    /// The days' hits read elsewhere (kesherd), given the words, the hits there are and the limit; `None`: read here.
    fn elsewhere(&self, words: &[String], have: usize, limit: usize) -> Option<Vec<Value>>;
}

/// `\s` of a JavaScript pattern.
fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn list<'v>(v: &'v Value, key: &str) -> &'v [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'v>(v: &'v Value, key: &str) -> &'v str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn number(v: &Value, key: &str) -> Value {
    v.get(key).cloned().unwrap_or(Value::Null)
}

fn hits(words: &[String], s: &str) -> bool {
    let low = s.to_lowercase();
    words.iter().all(|w| low.contains(w.as_str()))
}

/// 200 units from 60 before the first word, on one line; positions are UTF-16 units of the lowercase text.
fn snip(words: &[String], s: &str) -> String {
    let low = s.to_lowercase();
    // `indexOf` gives -1 for a word that is not there; both cases start at 0.
    let start = low.find(words[0].as_str()).map_or(0, |at| js::len(&low[..at]).saturating_sub(60));
    let units: Vec<u16> = s.encode_utf16().skip(start).take(200).collect();
    let mut out = String::from(if start > 0 { "…" } else { "" });
    let mut gap = false;
    for c in String::from_utf16_lossy(&units).chars() {
        if !space(c) {
            out.push(c);
        } else if !gap {
            out.push(' ');
        }
        gap = space(c);
    }
    out
}

fn hit(kind: &str, day: &str, t: Value, title: &str, snippet: &str) -> Value {
    Value::Obj(vec![
        ("kind".into(), Value::text(kind)),
        ("day".into(), Value::text(day)),
        ("t".into(), t),
        ("title".into(), Value::text(title)),
        ("snippet".into(), Value::text(snippet)),
    ])
}

fn newest(mut out: Vec<Value>, limit: usize) -> Vec<Value> {
    let t = |v: &Value| v.get("t").and_then(Value::as_f64).unwrap_or(0.0);
    out.sort_by(|a, b| t(b).total_cmp(&t(a)));
    out.truncate(limit);
    out
}

/// The hits for `q`, newest first: every word of it, any case. The TypeScript's default `limit` is 60.
pub fn search(host: &dyn SearchHost, q: &str, limit: usize) -> Vec<Value> {
    let words: Vec<String> = q.to_lowercase().split(space).filter(|w| !w.is_empty()).map(String::from).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for e in host.entities() {
        let aliases: Vec<&str> = list(&e, "aliases").iter().filter_map(Value::as_str).collect();
        let all = format!("{} {} {}", text(&e, "name"), aliases.join(" "), text(&e, "summary"));
        if e.get("hidden") != Some(&Value::Bool(true)) && hits(&words, &all) {
            let day = list(&e, "days").last().and_then(Value::as_str).unwrap_or("");
            out.push(hit("entity", day, number(&e, "lastSeen"), text(&e, "name"), text(&e, "summary")));
        }
    }
    if let Some(found) = host.elsewhere(&words, out.len(), limit) {
        out.extend(found);
        return newest(out, limit);
    }
    for day in host.days() {
        let insights = host.insights(&day);
        for o in list(&insights, "observations").iter().filter(|o| hits(&words, text(o, "text"))) {
            out.push(hit("observation", &day, number(o, "t0"), text(o, "kind"), &snip(&words, text(o, "text"))));
        }
        for a in list(&insights, "actions").iter().filter(|a| hits(&words, text(a, "text"))) {
            out.push(hit("action", &day, number(a, "t"), text(a, "who"), text(a, "text")));
        }
        for m in host.meetings(&day) {
            let segment = list(&m, "segments").iter().find(|x| hits(&words, text(x, "text")));
            if segment.is_none() && !hits(&words, &format!("{} {}", text(&m, "title"), text(&m, "summary"))) {
                continue;
            }
            let t = segment.and_then(|s| s.get("t")).cloned().unwrap_or_else(|| number(&m, "t0"));
            let said = segment.and_then(|s| s.get("text")).or_else(|| m.get("summary")).and_then(Value::as_str);
            out.push(hit("meeting", &day, t, text(&m, "title"), &snip(&words, said.unwrap_or_else(|| text(&m, "title")))));
        }
        let mut last = String::new();
        for c in host.captures(&day) {
            let (title, screen) = (text(&c, "title"), text(&c, "text"));
            if !matches!(c.get("skipped"), None | Some(Value::Null)) || !hits(&words, &format!("{title}\n{screen}")) {
                continue;
            }
            // One result per stretch in a window.
            let key = format!("{}|{title}", text(&c, "app"));
            if key == last {
                continue;
            }
            last = key;
            let shown = if !screen.is_empty() && hits(&words, screen) { screen } else { title };
            let mut row = hit("screen", &day, number(&c, "t"), &format!("{} — {title}", text(&c, "app")), &snip(&words, shown));
            if !text(&c, "frame").is_empty() {
                crate::idea_store::set(&mut row, "frame", Value::text(text(&c, "frame")));
            }
            out.push(row);
        }
        if out.len() > limit.saturating_mul(3) {
            break;
        }
    }
    newest(out, limit)
}
