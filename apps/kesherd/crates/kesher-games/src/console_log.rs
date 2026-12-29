//! Parse Unity's JSON entries and plain engine logs for the game console.

use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

/// The severity of a console line, in filter order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ConsoleLevel {
    Info,
    Warn,
    Error,
}

impl ConsoleLevel {
    /// The level name used by the game console.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

/// A console line. Its UTF-16 text can end with half a surrogate pair before the truncation ellipsis.
#[derive(Debug, PartialEq, Eq)]
pub struct ConsoleLine {
    pub level: ConsoleLevel,
    pub text: Vec<u16>,
}

/// Read a query level, treating every value other than the exact strings `error` and `warn` as `info`.
pub fn console_level(value: &Value) -> ConsoleLevel {
    match value.as_str() {
        Some("error") => ConsoleLevel::Error,
        Some("warn") => ConsoleLevel::Warn,
        _ => ConsoleLevel::Info,
    }
}

static TEXT_ERROR: LazyLock<RegexMatcher> = LazyLock::new(|| {
    js::pattern(r"{B}(?-u:(?i:error|exception|fatal|failed|parse error|script error)){B}", false)
});
static TEXT_WARNING: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"{B}(?-u:(?i:warning)){B}", false));
static WORD_ERROR: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern("err|exception|assert|fatal|fail", false));

fn level_of(word: Option<&Value>, text: &str) -> ConsoleLevel {
    let word = word.and_then(Value::as_str).unwrap_or_default().to_lowercase();
    if word.is_empty() {
        if TEXT_ERROR.is_match(text.as_bytes()).expect("fixed pattern") {
            ConsoleLevel::Error
        } else if TEXT_WARNING.is_match(text.as_bytes()).expect("fixed pattern") {
            ConsoleLevel::Warn
        } else {
            ConsoleLevel::Info
        }
    } else if WORD_ERROR.is_match(word.as_bytes()).expect("fixed pattern") {
        ConsoleLevel::Error
    } else if word.contains("warn") {
        ConsoleLevel::Warn
    } else {
        ConsoleLevel::Info
    }
}

fn property<'a>(members: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    // JSON.parse keeps the last occurrence of a repeated key.
    members.iter().rev().find(|(name, _)| name == key).map(|(_, value)| value)
}

fn first_non_null<'a>(members: &'a [(String, Value)], keys: &[&str]) -> Option<&'a Value> {
    keys.iter().filter_map(|key| property(members, key)).find(|v| **v != Value::Null)
}

fn entries(value: &Value) -> Option<&[Value]> {
    match value {
        Value::Arr(items) => Some(items),
        Value::Obj(members) => ["entries", "logs", "lines", "messages"]
            .iter()
            .filter_map(|key| property(members, key))
            .find_map(|value| match value {
                Value::Arr(items) => Some(items.as_slice()),
                _ => None,
            }),
        _ => None,
    }
}

fn string_value(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Arr(items) => items
            .iter()
            .map(|item| if *item == Value::Null { String::new() } else { string_value(item) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Obj(_) => "[object Object]".into(),
        Value::Num(_) => {
            let number = value.as_f64().expect("JSON number");
            if number.is_infinite() {
                if number.is_sign_negative() { "-Infinity" } else { "Infinity" }.into()
            } else {
                Value::number(number).write()
            }
        }
        _ => value.write(),
    }
}

fn entry_line(entry: &Value) -> Option<(ConsoleLevel, String)> {
    match entry {
        Value::Str(text) if !js::trim(text).is_empty() => Some((level_of(None, text), text.clone())),
        Value::Obj(members) => {
            let text = string_value(first_non_null(members, &["message", "text", "condition"])?);
            let text = js::trim(&text);
            let word = first_non_null(members, &["level", "type", "severity"]);
            (!text.is_empty()).then(|| (level_of(word, text), text.to_owned()))
        }
        _ => None,
    }
}

/// Return the newest lines at or above `level`, in their original order, with `count` rounded and clamped to 1–500.
pub fn parse_console(raw: &str, level: ConsoleLevel, count: f64) -> Vec<ConsoleLine> {
    const MAX_LINE: usize = 600;
    let max = (count.round() as usize).clamp(1, 500);
    let parsed = Value::parse(js::trim(raw));
    let mut lines: Vec<_> = if let Some(items) = parsed.as_ref().and_then(entries) {
        items.iter().filter_map(entry_line).filter(|(severity, _)| *severity >= level).collect()
    } else {
        raw.split('\n')
            .map(js::trim)
            .filter(|text| !text.is_empty())
            .map(|text| (level_of(None, text), text))
            .filter(|(severity, _)| *severity >= level)
            .map(|(severity, text)| (severity, text.to_owned()))
            .collect()
    };
    lines
        .drain(lines.len().saturating_sub(max)..)
        .map(|(level, text)| {
            let mut text: Vec<_> = text.encode_utf16().take(MAX_LINE + 1).collect();
            if text.len() > MAX_LINE {
                text[MAX_LINE] = 0x2026;
            }
            ConsoleLine { level, text }
        })
        .collect()
}
