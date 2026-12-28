//! The Console pane of the game workspace: an engine's errors, warnings and prints as plain lines with a level, so one
//! list and one filter serve Unity, Godot and Unreal. Port of `parseConsole` and `consoleLevel` in
//! `packages/core/src/game-console.ts`. Pure parsing only (no engine calls); nothing calls it yet.

use kesher_core::engines::js::head;
use kesher_core::json::Value;

/// A console line's weight, lowest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ConsoleLevel {
    Info,
    Warn,
    Error,
}

impl ConsoleLevel {
    /// The name the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            ConsoleLevel::Info => "info",
            ConsoleLevel::Warn => "warn",
            ConsoleLevel::Error => "error",
        }
    }
}

/// One console line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsoleLine {
    pub level: ConsoleLevel,
    pub text: String,
}

impl ConsoleLine {
    /// The line as the TypeScript's `{ level, text }`.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("level".into(), Value::text(self.level.as_str())), ("text".into(), Value::text(&self.text))])
    }
}

/// Longest line kept, in UTF-16 units (a stack trace can be huge; the phone shows it wrapped).
const MAX_LINE: usize = 600;

/// `String.prototype.trim`: JavaScript's white space, which has U+FEFF and not U+0085.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// Whether `text` holds `word` between two characters that are not `[A-Za-z0-9_]` (or its ends), ignoring ASCII case.
fn has_word(text: &str, word: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let (bytes, word) = (lower.as_bytes(), word.as_bytes());
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    (0..bytes.len()).any(|at| bytes[at..].starts_with(word) && (at == 0 || !plain(bytes[at - 1])) && bytes.get(at + word.len()).is_none_or(|b| !plain(*b)))
}

/// A level from an engine's own word ("Error", "Warning", "Exception", "assert", ...), or from the line when there is none.
fn level_of(word: Option<&Value>, text: &str) -> ConsoleLevel {
    let w = word.and_then(Value::as_str).map(str::to_lowercase).unwrap_or_default();
    if ["err", "exception", "assert", "fatal", "fail"].iter().any(|k| w.contains(k)) {
        return ConsoleLevel::Error;
    }
    if w.contains("warn") {
        return ConsoleLevel::Warn;
    }
    if !w.is_empty() {
        return ConsoleLevel::Info;
    }
    if ["error", "exception", "fatal", "failed", "parse error", "script error"].iter().any(|k| has_word(text, k)) {
        return ConsoleLevel::Error;
    }
    if has_word(text, "warning") {
        return ConsoleLevel::Warn;
    }
    ConsoleLevel::Info
}

/// A property of an object as JavaScript reads it: the last one written wins. `None` for null and for a missing one
/// (what `??` skips).
fn member<'a>(o: &'a Value, name: &str) -> Option<&'a Value> {
    match o {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == name).map(|(_, v)| v).filter(|v| **v != Value::Null),
        _ => None,
    }
}

/// `String(value)`.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(_) => match v.as_f64() {
            Some(x) if x.is_infinite() => if x > 0.0 { "Infinity" } else { "-Infinity" }.into(),
            Some(x) => match Value::number(x) {
                Value::Num(t) => t,
                _ => "NaN".into(),
            },
            None => "NaN".into(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|i| if *i == Value::Null { String::new() } else { js_string(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

/// Entries from the shapes the Unity CLI may give: an array, or an object holding one (entries, logs, lines, messages).
fn json_entries(raw: &str) -> Option<Vec<Value>> {
    match Value::parse(raw)? {
        Value::Arr(items) => Some(items),
        v @ Value::Obj(_) => ["entries", "logs", "lines", "messages"].iter().find_map(|k| match member(&v, k) {
            Some(Value::Arr(a)) => Some(a.clone()),
            _ => None,
        }),
        _ => None,
    }
}

/// `Math.min(500, Math.max(1, Math.round(count) || 1))`.
fn clamp_count(count: f64) -> usize {
    let rounded = (count + 0.5).floor();
    let n = if rounded.is_nan() || rounded == 0.0 { 1.0 } else { rounded };
    n.clamp(1.0, 500.0) as usize
}

/// Turns an engine's console output (JSON entries or plain text) into lines, keeps those at or above `level`, and
/// returns the last `count` (1-500; newest last). Empty lines are dropped; long ones are cut.
pub fn parse_console(raw: &str, level: ConsoleLevel, count: f64) -> Vec<ConsoleLine> {
    let max = clamp_count(count);
    let mut lines: Vec<ConsoleLine> = Vec::new();
    if let Some(items) = json_entries(js_trim(raw)) {
        for e in &items {
            match e {
                Value::Str(s) => {
                    if !js_trim(s).is_empty() {
                        lines.push(ConsoleLine { level: level_of(None, s), text: s.clone() });
                    }
                }
                Value::Obj(_) => {
                    let text = ["message", "text", "condition"].iter().find_map(|k| member(e, k)).map(js_string).unwrap_or_default();
                    let text = js_trim(&text);
                    if !text.is_empty() {
                        let word = ["level", "type", "severity"].iter().find_map(|k| member(e, k));
                        lines.push(ConsoleLine { level: level_of(word, text), text: text.to_string() });
                    }
                }
                _ => {}
            }
        }
    } else {
        for t in raw.split('\n') {
            let t = js_trim(t.strip_suffix('\r').unwrap_or(t));
            if !t.is_empty() {
                lines.push(ConsoleLine { level: level_of(None, t), text: t.to_string() });
            }
        }
    }
    let kept: Vec<ConsoleLine> = lines.into_iter().filter(|l| l.level >= level).collect();
    let from = kept.len().saturating_sub(max);
    kept.into_iter()
        .skip(from)
        .map(|l| {
            let cut = head(&l.text, MAX_LINE);
            let text = if cut.len() < l.text.len() { format!("{cut}…") } else { l.text };
            ConsoleLine { level: l.level, text }
        })
        .collect()
}

/// A level from a query string; anything unknown means everything.
pub fn console_level(v: &Value) -> ConsoleLevel {
    match v.as_str() {
        Some("error") => ConsoleLevel::Error,
        Some("warn") => ConsoleLevel::Warn,
        _ => ConsoleLevel::Info,
    }
}
