//! `hub-diag.ts`: the copy of the hub's recent problems in the logs folder (`hub-diag.json`, the last
//! [`HUB_DIAG_KEEP`] entries) and one `main.log` line for a new one. Fetching `/api/diag` is the caller's. Entries are
//! ordered by their `at` text, which is the app's order for the hub's ISO times. Nothing calls it yet (DH4.2).

use std::io::Write;
use std::path::Path;

use crate::config_keep::parse_as_javascript;
use crate::json::Value;
use kesher_base::{date, js};

/// How many entries the file keeps.
pub const HUB_DIAG_KEEP: usize = 200;

/// What `GET /api/diag` answers; the entries stay as they came.
#[derive(Debug, Clone)]
pub struct Snapshot {
    /// The hub's clock.
    pub now: String,
    /// When the hub woke.
    pub started_at: String,
    /// How many the hub counted.
    pub total: f64,
    /// The entries with an `at` and a `where`.
    pub entries: Vec<Value>,
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// A `/api/diag` answer, or `None` when it is not one.
pub fn parse_hub_diag(data: &Value) -> Option<Snapshot> {
    let Some(Value::Arr(all)) = data.get("entries") else { return None };
    let entries: Vec<Value> = all.iter().filter(|e| text(e, "at").is_some() && text(e, "where").is_some()).cloned().collect();
    Some(Snapshot {
        now: text(data, "now").unwrap_or("").into(),
        started_at: text(data, "startedAt").unwrap_or("").into(),
        total: data.get("total").and_then(Value::as_f64).unwrap_or(entries.len() as f64),
        entries,
    })
}

/// `String(v)`.
fn shown(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|i| if *i == Value::Null { String::new() } else { shown(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        other => other.write(),
    }
}

/// An entry's identity: its time and count move on while it repeats, so they are not part of it.
fn key_of(e: &Value) -> String {
    ["kind", "where", "method", "path", "status", "code", "message"]
        .map(|k| e.get(k).filter(|v| **v != Value::Null).map_or(String::new(), shown))
        .join("|")
}

fn utf16(s: &str) -> impl Iterator<Item = u16> + '_ {
    s.encode_utf16()
}

/// The kept entries with the hub's: the same one once (the later sighting), oldest first, the last [`HUB_DIAG_KEEP`].
/// `None` for an entry with no `at` text, on which the app gives up too.
pub fn merge_diag_entries(kept: &[Value], fresh: &[Value]) -> Option<Vec<Value>> {
    let mut keys: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut merged: Vec<&Value> = Vec::new();
    for e in kept.iter().chain(fresh) {
        let at = text(e, "at")?;
        match keys.get(&key_of(e)) {
            Some(&i) => {
                if text(merged[i], "at").is_some_and(|old| utf16(old).le(utf16(at))) {
                    merged[i] = e;
                }
            }
            None => {
                keys.insert(key_of(e), merged.len());
                merged.push(e);
            }
        }
    }
    merged.sort_by(|a, b| utf16(text(a, "at").unwrap_or("")).cmp(utf16(text(b, "at").unwrap_or(""))));
    let over = merged.len().saturating_sub(HUB_DIAG_KEEP);
    Some(merged.into_iter().skip(over).cloned().collect())
}

/// The newest error as one short log line.
pub fn newest_diag_line(entries: &[Value]) -> Option<String> {
    let e = entries.last()?;
    let part = |v: &Value| if *v == Value::Null { String::new() } else { shown(v) };
    let path = e.get("path").filter(|v| **v != Value::Null).or_else(|| e.get("where"));
    let what = [e.get("method"), path, e.get("status")].into_iter().flatten().map(part).collect::<Vec<_>>().join(" ");
    let truthy = |k: &str| e.get(k).filter(|v| !matches!(v, Value::Null | Value::Bool(false)) && !matches!(v, Value::Num(n) if n == "0") && !matches!(v, Value::Str(s) if s.is_empty()));
    let code = truthy("code").map_or(String::new(), |c| format!(" {}", shown(c)));
    let message = truthy("message").map_or(String::new(), |m| format!(": {}", shown(m)));
    let line = format!("hub-diag newest {} {what}{code}{message}", e.get("at").map_or_else(|| "undefined".into(), shown));
    Some(js::head(&line, 400).to_string())
}

/// `JSON.stringify(value, null, 2)`.
fn pretty(value: &Value, indent: usize, out: &mut String) {
    let (open, close, members): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(a) if !a.is_empty() => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(m) if !m.is_empty() => ('{', '}', m.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, v)) in members.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&" ".repeat(indent + 2));
        if let Some(k) = key {
            out.push_str(&Value::text(k).write());
            out.push_str(": ");
        }
        pretty(v, indent + 2, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(indent));
    out.push(close);
}

/// Saves the merged entries into the logs folder and a `main.log` line when the newest is new since the last save. Gives
/// the newest error's line; `None` when there is none or nothing could be saved.
pub fn save_hub_diag(logs: &Path, snap: &Snapshot, reason: &str, now: f64) -> Option<String> {
    std::fs::create_dir_all(logs).ok()?;
    let file = logs.join("hub-diag.json");
    // No file yet, or a damaged one: start again.
    let kept = std::fs::read(&file).ok().and_then(|b| parse_as_javascript(&String::from_utf8_lossy(&b)));
    let kept: Vec<Value> = match kept.as_ref().and_then(|k| k.get("entries")) {
        Some(Value::Arr(entries)) => entries.clone(),
        _ => Vec::new(),
    };
    let entries = merge_diag_entries(&kept, &snap.entries)?;
    let out = Value::Obj(
        [
            ("savedAt", Value::text(date::iso(now))),
            ("reason", Value::text(reason)),
            ("hubNow", Value::text(&*snap.now)),
            ("hubStartedAt", Value::text(&*snap.started_at)),
            ("entries", Value::Arr(entries.clone())),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect(),
    );
    let mut written = String::new();
    pretty(&out, 0, &mut written);
    std::fs::write(&file, written).ok()?;
    let line = newest_diag_line(&entries);
    let seen = |e: Option<&Value>| (e.and_then(|e| e.get("at")).cloned(), e.and_then(|e| e.get("count")).cloned());
    if let Some(line) = &line {
        if seen(kept.last()) != seen(entries.last()) {
            let mut log = std::fs::OpenOptions::new().append(true).create(true).open(logs.join("main.log")).ok()?;
            log.write_all(format!("{} {line}\n", date::iso(now)).as_bytes()).ok()?;
        }
    }
    line
}
