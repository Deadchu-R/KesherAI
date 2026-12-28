//! `config-keep.ts` and `safe-json.ts`: installed users keep their values when a default changes, and the app's own JSON
//! state files are read with a fallback and written whole. Nothing calls it yet (KS1.2).

use std::path::Path;

use crate::json::Value;

/// One default that changed.
#[derive(Debug, Clone)]
pub struct KeptDefault {
    /// The change's number.
    pub since: f64,
    /// The setting's place in the config file.
    pub path: Vec<String>,
    /// What an unset setting meant before the change.
    pub before: Value,
}

/// Every changed default, oldest first (`KEPT_DEFAULTS`).
pub fn kept_defaults() -> Vec<KeptDefault> {
    let entry = |since: f64, path: &[&str], before: Value| KeptDefault { since, path: path.iter().map(|s| s.to_string()).collect(), before };
    vec![
        entry(1.0, &["taskInbox", "baseCheck"], Value::text("pnpm -s typecheck && pnpm -s lint")),
        entry(2.0, &["privacy", "codeToTraining"], Value::Bool(true)),
        entry(2.0, &["taskInbox", "opencode", "freeTrainingOk"], Value::Bool(true)),
        entry(2.0, &["taskInbox", "geminiCode", "freeTrainingOk"], Value::Bool(true)),
        entry(2.0, &["taskInbox", "autonomy", "autoMerge"], Value::Bool(true)),
        entry(2.0, &["quickAsk", "daytime"], Value::Bool(true)),
        entry(3.0, &["taskInbox", "detectPaths"], Value::Bool(false)),
    ]
}

/// Writes the old defaults into an installed user's settings, once per change, and records in `defaultsKept` how far the
/// file is. `stored` is the file as [`parse_as_javascript`] reads it. Returns whether anything changed.
pub fn keep_installed_values(stored: &mut Value, installed: bool, table: &[KeptDefault]) -> bool {
    let done = match stored.get("defaultsKept") {
        Some(Value::Num(n)) => n.parse().unwrap_or(0.0),
        _ => 0.0,
    };
    let latest = table.last().map_or(0.0, |e| e.since);
    let Value::Obj(members) = stored else { return false };
    if latest <= done {
        return false;
    }
    if installed {
        for entry in table.iter().filter(|e| e.since > done) {
            set_if_unset(members, &entry.path, &entry.before);
        }
    }
    match members.iter_mut().find(|(k, _)| k == "defaultsKept") {
        Some((_, v)) => *v = Value::number(latest),
        None => members.push(("defaultsKept".into(), Value::number(latest))),
    }
    true
}

fn set_if_unset(members: &mut Vec<(String, Value)>, path: &[String], value: &Value) {
    let Some((key, rest)) = path.split_first() else { return };
    let at = members.iter().position(|(k, _)| k == key);
    if rest.is_empty() {
        if at.is_none() {
            members.push((key.clone(), value.clone()));
        }
        return;
    }
    let at = at.unwrap_or_else(|| {
        members.push((key.clone(), Value::Obj(Vec::new())));
        members.len() - 1
    });
    // Something else is saved where a group is expected: leave it as the user's file has it.
    if let Value::Obj(group) = &mut members[at].1 {
        set_if_unset(group, rest, value);
    }
}

/// `JSON.parse`: numbers in JavaScript's form, a repeated key keeps its first place and last value, and array-index keys
/// come first in number order. `None` when it is not JSON, or nested deeper than [`Value::parse`] reads.
pub fn parse_as_javascript(text: &str) -> Option<Value> {
    Value::parse(text).map(ordered)
}

fn ordered(value: Value) -> Value {
    match value {
        Value::Num(n) => Value::number(n.parse().unwrap_or(f64::NAN)),
        Value::Arr(items) => Value::Arr(items.into_iter().map(ordered).collect()),
        Value::Obj(members) => {
            let mut out: Vec<(String, Value)> = Vec::new();
            let mut places = std::collections::HashMap::new();
            for (key, v) in members {
                let v = ordered(v);
                match places.get(&key) {
                    Some(&at) => {
                        let slot: &mut (String, Value) = &mut out[at];
                        slot.1 = v;
                    }
                    None => {
                        places.insert(key.clone(), out.len());
                        out.push((key, v));
                    }
                }
            }
            // A stable sort: the keys that are not indexes keep their order behind the indexes.
            out.sort_by_key(|(k, _)| k.parse::<u32>().ok().filter(|n| *n < u32::MAX && n.to_string() == *k).map_or((1, 0), |n| (0, n)));
            Value::Obj(out)
        }
        other => other,
    }
}

/// True for a plain object (`isRecord`).
pub fn is_record(value: &Value) -> bool {
    matches!(value, Value::Obj(_))
}

/// The file's JSON when it reads, parses and passes `valid`; else `fallback` (`readJsonOr`).
pub fn read_json_or(file: &Path, fallback: Value, valid: impl Fn(&Value) -> bool) -> Value {
    std::fs::read(file).ok().and_then(|bytes| parse_as_javascript(&String::from_utf8_lossy(&bytes))).filter(valid).unwrap_or(fallback)
}

/// Writes beside the file and renames over it (`writeJsonAtomic`), so a failed write leaves the old file whole.
pub fn write_json_atomic(file: &Path, value: &Value) -> std::io::Result<()> {
    crate::store::chats::write_atomic(file, value.write().as_bytes())
}
