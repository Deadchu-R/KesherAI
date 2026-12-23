//! The few JavaScript behaviours the engine ports copy: the order of an object's members, truthiness,
//! `encodeURIComponent` and `String.slice`.

use crate::json::Value;

/// The members as `Object.entries` walks them: array-index keys ascending, then the others as written.
pub fn entries(value: &Value) -> Vec<(&str, &Value)> {
    let Value::Obj(members) = value else { return Vec::new() };
    let index = |k: &str| k.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == k);
    let mut out: Vec<(&str, &Value)> = members.iter().map(|(k, v)| (k.as_str(), v)).collect();
    out.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
    out
}

/// The value as `JSON.parse` then `JSON.stringify` leave it: members in JavaScript's order, numbers rewritten.
pub fn normal(value: &Value) -> Value {
    match value {
        Value::Obj(_) => Value::Obj(entries(value).into_iter().map(|(k, v)| (k.to_string(), normal(v))).collect()),
        Value::Arr(items) => Value::Arr(items.iter().map(normal).collect()),
        Value::Num(_) => Value::number(value.as_f64().unwrap_or(f64::NAN)),
        other => other.clone(),
    }
}

/// Whether JavaScript takes the value as true.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// `encodeURIComponent`.
pub fn encode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `s.slice(0, max)` in UTF-16 units; half a surrogate pair at the end is dropped.
pub fn head(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..at];
        }
    }
    s
}

/// `s.replace(/[\p{Cc}\s]+/gu, " ").trim()`.
pub fn one_line(s: &str) -> String {
    s.split(|c: char| c.is_control() || c.is_whitespace() || c == '\u{feff}').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}
