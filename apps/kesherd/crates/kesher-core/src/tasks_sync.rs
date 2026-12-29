//! Pure helpers for the task sync service.

use std::{borrow::Cow, sync::LazyLock};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

use crate::hash::sha256;

/// The interval between task syncs while the service is on, in milliseconds.
pub const TASKS_SYNC_EVERY_MS: u64 = 3 * 60_000;

// JavaScript's unflagged \w is ASCII.
static ID_RE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:[\w-]){8,64}$", false));

/// The record ID for a local inbox task, using a stable hash when the ID does not fit.
pub fn sync_id_for(inbox_id: &str) -> String {
    if ID_RE.is_match(inbox_id.as_bytes()).expect("matching in memory") {
        return inbox_id.to_owned();
    }
    format!("i-{}", &sha256(inbox_id.as_bytes())[..20])
}

/// The stable inbox ID for a task from Drive.
pub fn inbox_id_for(sync_id: &str) -> String {
    format!("g-{}", &sha256(sync_id.as_bytes())[..16])
}

/// Whether two JSON snapshots show the same information in Drive.
/// The `waiting` objects use JSON.stringify member order.
pub fn same_run(a: &Value, b: &Value) -> bool {
    const KEYS: [&str; 15] = [
        "state", "step", "of", "label", "title", "model", "endedAt", "tokensIn", "tokensOut", "branch", "link",
        "failReason", "name", "note", "labelAt",
    ];
    KEYS.iter().all(|key| strictly_equal(a.get(key), b.get(key)))
        && strictly_equal(Some(files_length(a).as_ref()), Some(files_length(b).as_ref()))
        && a.get("waiting").unwrap_or(&Value::Null).write() == b.get("waiting").unwrap_or(&Value::Null).write()
}

fn strictly_equal(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(a @ Value::Num(_)), Some(b @ Value::Num(_))) => a.as_f64() == b.as_f64(),
        (Some(a @ (Value::Arr(_) | Value::Obj(_))), Some(b)) => std::ptr::eq(a, b),
        _ => a == b,
    }
}

fn files_length(snapshot: &Value) -> Cow<'_, Value> {
    match snapshot.get("files") {
        Some(Value::Arr(items)) => Cow::Owned(Value::Num(items.len().to_string())),
        Some(Value::Str(text)) => Cow::Owned(Value::Num(js::len(text).to_string())),
        Some(files) => match files.get("length") {
            Some(length) if *length != Value::Null => Cow::Borrowed(length),
            _ => Cow::Owned(Value::Num("0".into())),
        },
        None => Cow::Owned(Value::Num("0".into())),
    }
}
