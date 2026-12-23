//! `/v1/log-patterns`: the patterns of one log file, as the smart log reader makes them (`parseLog` in
//! packages/core/src/log-parse.ts and `groupPatterns` in log-patterns.ts, the fallback). The TypeScript masks and
//! groups every line of up to 16 MB in one go on the app's event loop; here it is done on another thread.
//! Read-only: it never follows a link. The same rules on both sides: change them together. JavaScript's regular
//! expressions are written out by hand, with JavaScript's idea of white space, of a word character (ASCII) and of `.`.
//! What could come out differently (a time without a zone, a JSON line without a message, a cut through an emoji)
//! is refused, and the app reads the log itself.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use crate::protocol::{error_body, json_string, Request};
use crate::sessions_usage::{Bad, Json};
use crate::websocket::sha1;

/// At most this much is read from the end of the log (`READ_BYTES`).
const READ_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ENTRIES: usize = 200_000;
const MAX_MESSAGE: usize = 4000;
const MASKED: usize = 600;
const BUCKETS: usize = 12;
const LINES_KEPT: usize = 200;
const MERGE_SIMILARITY: f64 = 0.6;
const MAX_PATTERNS: usize = 2000;
/// How many threads mask messages.
const THREADS: usize = 4;
/// How long one request may take; the caller then reads the log itself.
const MAX_TIME: Duration = Duration::from_secs(10);
/// The levels, worst first; a level is its place here.
const LEVELS: [&str; 4] = ["error", "warning", "info", "debug"];
const ERROR: usize = 0;
const WARNING: usize = 1;
const INFO: usize = 2;
const DEBUG: usize = 3;

/// What to read, checked.
#[derive(Debug, PartialEq)]
pub struct LogPatternsRequest {
    /// The log file, a full path.
    pub file: PathBuf,
    /// The source's id (part of each pattern's id).
    pub source: String,
    /// Only these levels (all four when none were named).
    pub levels: [bool; 4],
    /// Only lines from this time (ms).
    pub since: Option<f64>,
}

impl LogPatternsRequest {
    /// Reads `file`, `source`, `levels` (with commas) and `since`; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let file = req.query_value("file").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("file must be a full path")?;
        let source = req.query_value("source").filter(|s| !s.is_empty()).ok_or("source is missing")?;
        let mut levels = [false; 4];
        for name in req.query_value("levels").unwrap_or_default().split(',').filter(|s| !s.is_empty()) {
            levels[LEVELS.iter().position(|l| *l == name).ok_or("an unknown level")?] = true;
        }
        if levels == [false; 4] {
            levels = [true; 4];
        }
        let since = match req.query_value("since") {
            None => None,
            Some(s) => Some(s.parse().ok().filter(|n: &f64| n.is_finite()).ok_or("since must be a time in milliseconds")?),
        };
        Ok(LogPatternsRequest { file, source, levels, since })
    }
}

/// Why there is no answer.
#[derive(Debug, PartialEq)]
pub enum LogPatternsError {
    /// There is no such file.
    Unreadable,
    /// A link, too slow, or a line this reader does not take; the app reads the log itself.
    Unsure,
}

use LogPatternsError::Unsure;

/// The status and body that answer a request.
pub fn log_patterns_reply(request: &LogPatternsRequest) -> (u16, String) {
    match read_patterns(request, Instant::now() + MAX_TIME) {
        Ok(body) => (200, body),
        Err(LogPatternsError::Unreadable) => (404, error_body("the file cannot be read")),
        Err(Unsure) => (503, error_body("the log needs the app to read it")),
    }
}

/// The last 16 MB as text, and whether older text was left out (`readTail`).
fn read_tail(request: &LogPatternsRequest) -> Result<(String, bool), LogPatternsError> {
    let meta = fs::symlink_metadata(&request.file).map_err(|_| LogPatternsError::Unreadable)?;
    if meta.file_type().is_symlink() {
        return Err(Unsure);
    }
    if !meta.is_file() {
        return Err(LogPatternsError::Unreadable);
    }
    let start = meta.len().saturating_sub(READ_BYTES);
    let mut file = File::open(&request.file).map_err(|_| LogPatternsError::Unreadable)?;
    file.seek(SeekFrom::Start(start)).map_err(|_| LogPatternsError::Unreadable)?;
    let mut bytes = Vec::new();
    file.take(meta.len() - start).read_to_end(&mut bytes).map_err(|_| LogPatternsError::Unreadable)?;
    let mut text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
    };
    if start > 0 {
        if let Some(end) = text.find('\n') {
            text.drain(..=end);
        }
    }
    Ok((text, start > 0))
}

/// JavaScript's white space (`\s` and `trim`): not Rust's, which has U+0085 and lacks U+FEFF.
fn space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// What JavaScript's `.` does not match.
fn terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn trim(s: &str) -> &str {
    s.trim_matches(space)
}

/// `(.*)$`: the rest of the line, when `.` can reach its end.
fn rest(s: &str) -> Option<&str> {
    (!s.contains(terminator)).then_some(s)
}

/// `\s+`: what follows at least one white space.
fn spaces(s: &str) -> Option<&str> {
    let after = s.trim_start_matches(space);
    (after.len() < s.len()).then_some(after)
}

/// What follows `prefix`, whatever its case (`prefix` is ASCII).
fn strip_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    s.as_bytes().get(..prefix.len()).filter(|head| head.eq_ignore_ascii_case(prefix.as_bytes())).map(|_| &s[prefix.len()..])
}

/// Exactly `n` ASCII digits.
fn number(s: &str, n: usize) -> Option<(i64, &str)> {
    let head = s.as_bytes().get(..n)?;
    head.iter().all(u8::is_ascii_digit).then(|| (head.iter().fold(0, |v, d| v * 10 + i64::from(d - b'0')), &s[n..]))
}

/// Days since 1970-01-01 of a date (month 1 to 12).
fn days(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// `Date.UTC`, which lets any part run over into the next.
fn date_utc(year: i64, month: i64, day: i64, hour: i64, minute: i64, second: i64, ms: i64) -> f64 {
    let year = if (0..=99).contains(&year) { year + 1900 } else { year };
    let (year, month) = (year + (month - 1).div_euclid(12), (month - 1).rem_euclid(12) + 1);
    let days = days(year, month, 1) + day - 1;
    (((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + ms) as f64
}

/// `[2026.11.24-10.00.00:123][ 42]rest`: the time and the rest.
fn unreal_timed(line: &str) -> Option<(f64, &str)> {
    let mut s = line.strip_prefix('[')?;
    let mut part = [0; 7];
    for (i, (digits, after)) in [(4, "."), (2, "."), (2, "-"), (2, "."), (2, "."), (2, ":"), (3, "][")].iter().enumerate() {
        let (n, tail) = number(s, *digits)?;
        part[i] = n;
        s = tail.strip_prefix(after)?;
    }
    let s = s.trim_start_matches(space);
    let tail = s.trim_start_matches(|c: char| c.is_ascii_digit());
    if tail.len() == s.len() {
        return None;
    }
    let body = rest(tail.strip_prefix(']')?)?;
    let [y, mo, d, h, mi, sec, ms] = part;
    Some((date_utc(y, mo, d, h, mi, sec, ms), body))
}

/// The time and the rest of a line that starts with an ISO time (`ISO_TIME` with `timeOf`): `Ok(None)` for a line
/// that does not, `Err` for one whose time only `Date.parse` can read (no zone, or a part out of range).
fn iso_line(line: &str) -> Result<Option<(f64, &str)>, LogPatternsError> {
    let Some((t, zone, after)) = iso_time(line.strip_prefix('[').unwrap_or(line)) else { return Ok(None) };
    let after = after.strip_prefix(']').unwrap_or(after).trim_start_matches(space);
    let Some(body) = rest(after) else { return Ok(None) };
    match t {
        Some(t) if zone => Ok(Some((t, body))),
        _ => Err(Unsure),
    }
}

/// An ISO time at the start: its value (none when out of range), whether it names a zone, and what follows.
fn iso_time(s: &str) -> Option<(Option<f64>, bool, &str)> {
    let (year, s) = number(s, 4)?;
    let (month, s) = number(s.strip_prefix('-')?, 2)?;
    let (day, s) = number(s.strip_prefix('-')?, 2)?;
    let (hour, s) = number(s.strip_prefix(['T', ' '])?, 2)?;
    let (minute, s) = number(s.strip_prefix(':')?, 2)?;
    let (second, mut s) = number(s.strip_prefix(':')?, 2)?;
    let mut ms = 0;
    if let Some(tail) = s.strip_prefix(['.', ',']) {
        let n = tail.bytes().take(9).take_while(u8::is_ascii_digit).count();
        if n > 0 {
            for i in 0..3 {
                ms = ms * 10 + if i < n { i64::from(tail.as_bytes()[i] - b'0') } else { 0 };
            }
            s = &tail[n..];
        }
    }
    let mut offset = None;
    if let Some(tail) = s.strip_prefix('Z') {
        (offset, s) = (Some((0, 0, 1)), tail);
    } else if let Some(tail) = s.strip_prefix(['+', '-']) {
        let sign = if s.starts_with('-') { -1 } else { 1 };
        if let Some((h, tail)) = number(tail, 2) {
            if let Some((m, tail)) = number(tail.strip_prefix(':').unwrap_or(tail), 2) {
                (offset, s) = (Some((h, m, sign)), tail);
            }
        }
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    let (zh, zm, sign) = offset.unwrap_or((0, 0, 1));
    let valid = (1..=12).contains(&month) && (1..=last).contains(&day) && hour <= 23 && minute <= 59 && second <= 59 && zh <= 23 && zm <= 59;
    let time = valid.then(|| ((((days(year, month, day) * 24 + hour) * 60 + minute - sign * (zh * 60 + zm)) * 60 + second) * 1000 + ms) as f64);
    Some((time, offset.is_some(), s))
}

/// `levelOf` for a word.
fn level_of(name: &str) -> Option<usize> {
    let w = trim(name).to_lowercase();
    if !w.is_empty() && w.bytes().all(|b| b.is_ascii_digit()) {
        return w.parse().ok().map(level_number);
    }
    match w.as_str() {
        "fatal" | "critical" | "crit" | "error" | "err" | "e" | "severe" | "alert" | "emerg" | "emergency" => Some(ERROR),
        "warning" | "warn" | "w" => Some(WARNING),
        "info" | "information" | "notice" | "display" | "log" | "i" | "message" => Some(INFO),
        "debug" | "trace" | "verbose" | "veryverbose" | "d" | "fine" | "finer" => Some(DEBUG),
        _ => None,
    }
}

fn level_number(n: f64) -> usize {
    match n {
        n if n >= 50.0 => ERROR,
        n if n >= 40.0 => WARNING,
        n if n >= 30.0 => INFO,
        _ => DEBUG,
    }
}

/// Whether `text` (lower case) holds `what` with a word boundary before it (when asked) and after it.
fn holds(text: &str, what: &str, before: bool) -> bool {
    let bytes = text.as_bytes();
    let is_word = |b: Option<&u8>| b.is_some_and(|&b| word(char::from(b)));
    let mut from = 0;
    while let Some(found) = text[from..].find(what) {
        let (start, end) = (from + found, from + found + what.len());
        let starts = !before || !is_word(start.checked_sub(1).and_then(|i| bytes.get(i)));
        if starts && !is_word(bytes.get(end)) {
            return true;
        }
        from = start + 1;
    }
    false
}

/// `\w+(?:exception|error)\b`: the word at the end of a longer one.
fn ends_longer_word(text: &str, what: &str) -> bool {
    let bytes = text.as_bytes();
    text.match_indices(what).any(|(at, _)| at > 0 && word(char::from(bytes[at - 1])) && !bytes.get(at + what.len()).is_some_and(|&b| word(char::from(b))))
}

/// `guessLevel`.
fn guess_level(text: &str) -> usize {
    let low = text.to_ascii_lowercase();
    let error = ["exception", "error"].iter().any(|w| ends_longer_word(&low, w))
        || ["error", "exception", "fatal", "panic", "traceback", "unhandled", "crash", "crashed", "failed", "failure", "assert failed", "assertion failed"].iter().any(|w| holds(&low, w, true))
        // `errors?:` then a boundary: a word character must follow the colon.
        || ["errors:", "error:"].iter().any(|w| low.match_indices(w).any(|(at, _)| (at == 0 || !word(char::from(low.as_bytes()[at - 1]))) && low.as_bytes().get(at + w.len()).is_some_and(|&b| word(char::from(b)))));
    if error && !["0 error", "0 errors", "no error", "no errors", "without error", "without errors"].iter().any(|w| holds(&low, w, true)) {
        return ERROR;
    }
    let warning = ["warn", "warning", "deprecated"].iter().any(|w| holds(&low, w, true));
    if warning && !["0 warning", "0 warnings", "no warning", "no warnings"].iter().any(|w| holds(&low, w, true)) {
        return WARNING;
    }
    INFO
}

/// The level, category and message of a line's text.
struct Body<'a> {
    level: Option<usize>,
    cat: Option<&'a str>,
    msg: &'a str,
}

/// `UNREAL_BODY`: the category, the level word and the message.
fn unreal_body(body: &str) -> Option<(&str, Option<&str>, &str)> {
    let name_len = body.find(|c| !word(c)).unwrap_or(body.len());
    let name = &body[..name_len];
    if !((name.len() > 3 && name.starts_with("Log")) || name == "PIE" || name == "Cmd") {
        return None;
    }
    let after = spaces(body[name_len..].strip_prefix(':')?)?;
    for level in ["Fatal", "Error", "Warning", "Display", "Log", "Verbose", "VeryVerbose"] {
        if let Some(msg) = after.strip_prefix(level).and_then(|t| t.strip_prefix(':')).and_then(spaces).and_then(rest) {
            return Some((name, Some(level), msg));
        }
    }
    Some((name, None, rest(after)?))
}

/// `LEVEL_HEAD` after its optional `- name - `.
fn level_word(s: &str) -> Option<(&str, &str)> {
    let s = s.strip_prefix(['[', '(', '<']).unwrap_or(s);
    for level in ["FATAL", "CRITICAL", "ERROR", "ERR", "WARNING", "WARN", "INFO", "NOTICE", "DEBUG", "TRACE", "VERBOSE"] {
        let Some(after) = strip_ci(s, level) else { continue };
        let after = after.strip_prefix([']', ')', '>']).unwrap_or(after);
        let msg = after
            .strip_prefix(':')
            .and_then(|t| rest(t.trim_start_matches(space)))
            .or_else(|| spaces(after).and_then(|t| t.strip_prefix('-')).and_then(spaces).and_then(rest))
            .or_else(|| spaces(after).and_then(rest))
            .or_else(|| after.is_empty().then_some(after));
        if let Some(msg) = msg {
            return Some((level, msg));
        }
    }
    None
}

fn level_head(body: &str) -> Option<(Option<&str>, &str, &str)> {
    let named = || {
        let s = spaces(body.strip_prefix('-')?)?;
        let len = s.find(|c: char| !(word(c) || matches!(c, '.' | '-' | '/'))).unwrap_or(s.len());
        let after = spaces(spaces(&s[len..])?.strip_prefix('-')?)?;
        (len > 0).then(|| level_word(after).map(|(level, msg)| (Some(&s[..len]), level, msg)))?
    };
    named().or_else(|| level_word(body).map(|(level, msg)| (None, level, msg)))
}

/// `LEVEL_LETTER`.
fn level_letter(body: &str) -> Option<(&str, &str)> {
    let letter = |s: &str| matches!(s.bytes().next(), Some(b'E' | b'W' | b'I' | b'D'));
    if letter(body) {
        let msg = rest(spaces(body[1..].strip_prefix(':')?)?)?;
        return Some((&body[..1], msg));
    }
    let s = body.strip_prefix('[')?;
    if !letter(s) {
        return None;
    }
    let msg = rest(s[1..].strip_prefix(']')?.trim_start_matches(space))?;
    Some((&s[..1], msg))
}

/// `parseBody`.
fn parse_body(body: &str) -> Body<'_> {
    if let Some((cat, level, msg)) = unreal_body(body) {
        let level = level.map_or_else(|| Some(guess_level(msg)), level_of);
        return Body { level, cat: Some(cat), msg };
    }
    if let Some((cat, level, msg)) = level_head(body) {
        return Body { level: level_of(level), cat, msg };
    }
    if let Some((level, msg)) = level_letter(body) {
        return Body { level: level_of(level), cat: None, msg };
    }
    Body { level: None, cat: None, msg: body }
}

/// `CONTINUATION` or `UNITY_FRAME`, for a line that is not blank.
fn continuation(line: &str) -> bool {
    if line.starts_with(space) || line.starts_with("Caused by:") || line.starts_with("Traceback (most recent call last)") {
        return true;
    }
    if line.strip_prefix("at ").and_then(|t| t.chars().next()).is_some_and(|c| word(c) || "$.<>[]/\\:-".contains(c)) {
        return true;
    }
    if let Some(t) = line.strip_prefix("... ") {
        let after = t.trim_start_matches(|c: char| c.is_ascii_digit());
        if after.len() < t.len() && after.starts_with(" more") {
            return true;
        }
    }
    if let Some(t) = line.strip_prefix("File \"") {
        let reach = &t[..t.find(terminator).unwrap_or(t.len())];
        if reach.match_indices("\", line ").any(|(at, m)| reach[at + m.len()..].starts_with(|c: char| c.is_ascii_digit())) {
            return true;
        }
    }
    unity_frame(line)
}

fn unity_frame(line: &str) -> bool {
    let Some(inner) = line.trim_end_matches(space).strip_suffix(')') else { return false };
    // `(at file:12)` at the end.
    let head = inner.trim_end_matches(|c: char| c.is_ascii_digit());
    if head.len() < inner.len() {
        if let Some(head) = head.strip_suffix(':') {
            let open = &head[head.rfind(')').map_or(0, |i| i + 1)..];
            if open.find("(at ").is_some_and(|i| open.len() > i + 4) {
                return true;
            }
        }
    }
    // `Type:Method (args)`.
    let name = |c: char| word(c) || matches!(c, '.' | '<' | '>' | '`');
    let first = line.find(|c: char| !(name(c) || c == '+')).unwrap_or(line.len());
    let Some(after) = line[first..].strip_prefix(':') else { return false };
    let second = after.find(|c: char| !name(c)).unwrap_or(after.len());
    if first == 0 || second == 0 {
        return false;
    }
    let call = &after[second..];
    let call = call.strip_prefix(' ').unwrap_or(call);
    call.starts_with('(') && call.trim_end_matches(space).strip_suffix(')').is_some_and(|a| !a[1..].contains(')'))
}

/// What a message needs to be grouped.
struct Entry {
    n: usize,
    t: Option<f64>,
    level: usize,
    cat: Option<String>,
    msg: String,
}

/// The first `max` UTF-16 units; `Err` when that would cut an emoji in two.
fn units(s: &str, max: usize) -> Result<&str, LogPatternsError> {
    if s.len() <= max {
        return Ok(s);
    }
    let mut used = 0;
    for (at, c) in s.char_indices() {
        if used == max {
            return Ok(&s[..at]);
        }
        used += c.len_utf16();
        if used > max {
            return Err(Unsure);
        }
    }
    Ok(s)
}

fn cut(s: &str) -> Result<String, LogPatternsError> {
    let head = units(s, MAX_MESSAGE)?;
    Ok(if head.len() < s.len() { format!("{head}…") } else { head.to_string() })
}

/// A JSON value as far as a log line's entry needs it.
enum Value {
    /// Null or an empty string: skipped by `pick`.
    Empty,
    Text(String),
    Number(f64),
    Bool(bool),
    Other,
}

impl Value {
    fn truthy(&self) -> bool {
        match self {
            Value::Empty => false,
            Value::Text(_) | Value::Other => true,
            Value::Number(n) => *n != 0.0,
            Value::Bool(b) => *b,
        }
    }
}

/// Half a surrogate pair written as an escape, which Rust's text cannot hold.
fn lone_surrogate(line: &str) -> bool {
    let b = line.as_bytes();
    let hex = |at: usize| b.get(at..at + 6).filter(|s| s.starts_with(b"\\u")).and_then(|s| u32::from_str_radix(std::str::from_utf8(&s[2..]).ok()?, 16).ok());
    let mut at = 0;
    while at < b.len() {
        if b[at] != b'\\' {
            at += 1;
            continue;
        }
        match hex(at) {
            Some(0xd800..=0xdbff) if matches!(hex(at + 6), Some(0xdc00..=0xdfff)) => at += 12,
            Some(0xd800..=0xdfff) => return true,
            _ => at += 2,
        }
    }
    false
}

/// The first of these keys that holds something.
fn pick<'a>(values: &'a HashMap<&'static str, Value>, keys: &[&'a str]) -> Option<&'a Value> {
    keys.iter().filter_map(|k| values.get(k)).find(|v| !matches!(v, Value::Empty))
}

/// The keys a line's entry is read from.
const KEYS: [&str; 19] = ["at", "time", "ts", "timestamp", "@t", "date", "message", "msg", "text", "@m", "@mt", "event", "summary", "kind", "source", "logger", "category", "where", "name"];
const MORE_KEYS: [&str; 7] = ["executor", "level", "severity", "lvl", "@l", "status", "ok"];

/// `parseJsonLine`: the entry of a line that is a JSON object.
fn json_line(line: &str) -> Result<Option<Entry>, LogPatternsError> {
    if !line.starts_with('{') || !line.ends_with('}') {
        return Ok(None);
    }
    let mut values: HashMap<&'static str, Value> = HashMap::new();
    let mut json = Json { b: line.as_bytes(), at: 0, depth: 0 };
    let read = json.object(&mut |json, key| {
        let known = KEYS.iter().chain(MORE_KEYS.iter()).chain(["error"].iter()).find(|k| **k == key);
        let Some(&known) = known else { return json.skip() };
        let value = match json.peek() {
            Some(b'"') => Some(json.string()?.into_owned()).filter(|s| !s.is_empty()).map_or(Value::Empty, Value::Text),
            Some(b'-' | b'0'..=b'9') => Value::Number(json.number()?),
            Some(c @ (b't' | b'f' | b'n')) => {
                json.skip()?;
                if c == b'n' {
                    Value::Empty
                } else {
                    Value::Bool(c == b't')
                }
            }
            _ => {
                json.skip()?;
                Value::Other
            }
        };
        values.insert(known, value);
        Ok(())
    });
    match read {
        Err(Bad::Depth) => return Err(Unsure),
        Err(Bad::Syntax) => return Ok(None),
        Ok(()) if json.peek().is_some() => return Ok(None),
        Ok(()) => {}
    }
    if lone_surrogate(line) {
        return Err(Unsure);
    }
    let pick = |keys: &[&'static str]| pick(&values, keys);
    let t = match pick(&["at", "time", "ts", "timestamp", "@t", "date"]) {
        Some(Value::Number(n)) => {
            let t = if *n < 1e12 { n * 1000.0 } else { *n };
            if !t.is_finite() {
                return Err(Unsure);
            }
            Some(t)
        }
        // Only a whole ISO time with a zone is surely what `Date.parse` reads.
        Some(Value::Text(s)) => match iso_time(s) {
            Some((Some(t), true, "")) => Some(t),
            _ => return Err(Unsure),
        },
        _ => None,
    };
    // Without a message the app writes the whole object out as one.
    let Some(Value::Text(msg)) = pick(&["message", "msg", "text", "@m", "@mt", "event", "summary"]) else { return Err(Unsure) };
    let cat = match pick(&["kind", "source", "logger", "category", "where", "name", "executor"]) {
        Some(Value::Text(c)) if c.encode_utf16().count() <= 80 => Some(c.clone()),
        _ => None,
    };
    let level = match pick(&["level", "severity", "lvl", "@l", "status"]) {
        Some(Value::Number(n)) => Some(level_number(*n)),
        Some(Value::Text(s)) => level_of(s),
        // An array or an object can spell a level word too.
        Some(Value::Other) => return Err(Unsure),
        _ => None,
    };
    let failed = matches!(values.get("ok"), Some(Value::Bool(false))) || values.get("error").is_some_and(Value::truthy);
    let level = level.unwrap_or_else(|| if failed { ERROR } else { guess_level(msg) });
    Ok(Some(Entry { n: 0, t, level, cat, msg: cut(msg)? }))
}

/// `parseLog`, keeping what the patterns use.
fn parse_log(text: &str, until: Instant) -> Result<VecDeque<Entry>, LogPatternsError> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut out: VecDeque<Entry> = VecDeque::new();
    let mut lines = text.split('\n').peekable();
    let mut n = 0;
    while let Some(line) = lines.next() {
        n += 1;
        // Only a "\r" before a "\n" belongs to the line's end.
        let line = if lines.peek().is_some() { line.strip_suffix('\r').unwrap_or(line) } else { line };
        if trim(line).is_empty() {
            continue;
        }
        if n % 4096 == 0 && Instant::now() > until {
            return Err(Unsure);
        }
        let entry = |t: Option<f64>, b: Body| -> Result<Entry, LogPatternsError> {
            Ok(Entry { n, t, level: b.level.unwrap_or_else(|| guess_level(b.msg)), cat: b.cat.map(str::to_string), msg: cut(b.msg)? })
        };
        let found = if let Some((t, body)) = unreal_timed(line) {
            entry(Some(t), parse_body(body))?
        } else if let Some(mut found) = json_line(trim(line))? {
            found.n = n;
            found
        } else if let Some((t, body)) = iso_line(line)? {
            entry(Some(t), parse_body(body))?
        } else {
            let attached = out.back().is_some_and(|last| continuation(line) || (last.t.is_some() && parse_body(trim(line)).level.is_none() && unreal_body(line).is_none()));
            if attached {
                continue;
            }
            entry(None, parse_body(trim(line)))?
        };
        out.push_back(found);
        if out.len() > MAX_ENTRIES {
            out.pop_front();
        }
    }
    Ok(out)
}

/// Replaces every match, as a global `replace` does: `at` says where a match that starts here ends.
fn mask(s: &mut Vec<char>, to: &str, at: impl Fn(&[char], usize) -> Option<usize>) {
    let mut out: Option<Vec<char>> = None;
    let (mut i, mut copied) = (0, 0);
    while i < s.len() {
        match at(s, i) {
            Some(end) => {
                let out = out.get_or_insert_with(|| Vec::with_capacity(s.len()));
                out.extend_from_slice(&s[copied..i]);
                out.extend(to.chars());
                (i, copied) = (end, end);
            }
            None => i += 1,
        }
    }
    if let Some(mut out) = out {
        out.extend_from_slice(&s[copied..]);
        *s = out;
    }
}

/// `\b` before the character at `i`.
fn boundary(s: &[char], i: usize) -> bool {
    let before = i.checked_sub(1).and_then(|i| s.get(i)).is_some_and(|&c| word(c));
    before != s.get(i).is_some_and(|&c| word(c))
}

/// Where a run of matching characters from `i` ends.
fn run(s: &[char], i: usize, ok: impl Fn(char) -> bool) -> usize {
    i + s.get(i..).map_or(0, |t| t.iter().take_while(|&&c| ok(c)).count())
}

fn is(s: &[char], i: usize, c: char) -> bool {
    s.get(i) == Some(&c)
}

fn hex(c: char) -> bool {
    c.is_ascii_hexdigit()
}

/// A quoted string from `i` (just after the first character) to the closing quote.
fn quoted(s: &[char], mut i: usize, quote: char) -> Option<usize> {
    loop {
        match *s.get(i)? {
            c if c == quote => return Some(i + 1),
            '\\' => {
                s.get(i + 1).filter(|&&c| !terminator(c))?;
                i += 2;
            }
            _ => i += 1,
        }
    }
}

fn double_quoted(s: &[char], i: usize) -> Option<usize> {
    if !is(s, i, '"') {
        return None;
    }
    quoted(s, i + 1, '"')
}

fn single_quoted(s: &[char], i: usize) -> Option<usize> {
    if !is(s, i, '\'') {
        return None;
    }
    let first = *s.get(i + 1)?;
    if first == '\\' {
        s.get(i + 2).filter(|&&c| !terminator(c))?;
        quoted(s, i + 3, '\'')
    } else if first == '\'' || space(first) {
        None
    } else {
        quoted(s, i + 2, '\'')
    }
}

fn url(s: &[char], i: usize) -> Option<usize> {
    if !s[i].is_ascii_alphabetic() || !boundary(s, i) {
        return None;
    }
    let scheme = run(s, i + 1, |c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    if !(is(s, scheme, ':') && is(s, scheme + 1, '/') && is(s, scheme + 2, '/')) {
        return None;
    }
    let end = run(s, scheme + 3, |c| !space(c) && !matches!(c, '"' | '\'' | '<' | '>'));
    (end > scheme + 3).then_some(end)
}

fn windows_path(s: &[char], i: usize) -> Option<usize> {
    let starts = s[i].is_ascii_alphabetic() && boundary(s, i) && is(s, i + 1, ':') && (is(s, i + 2, '\\') || is(s, i + 2, '/'));
    starts.then(|| run(s, i + 3, |c| !space(c) && !matches!(c, '"' | '\'' | '<' | '>' | '|')))
}

/// Two or more `/name` parts from `i`, and a `/` after them.
fn segments(s: &[char], mut i: usize) -> Option<usize> {
    let mut count = 0;
    while is(s, i, '/') {
        let end = run(s, i + 1, |c| word(c) || matches!(c, '.' | '@' | '+' | '-'));
        if end == i + 1 {
            break;
        }
        (i, count) = (end, count + 1);
    }
    (count >= 2).then(|| i + usize::from(is(s, i, '/')))
}

fn unix_path(s: &[char], i: usize) -> Option<usize> {
    match s[i] {
        '~' => segments(s, i + 1),
        '.' if is(s, i + 1, '.') => segments(s, i + 2).or_else(|| segments(s, i + 1)),
        '.' => segments(s, i + 1),
        '/' => segments(s, i),
        _ => None,
    }
}

fn uuid(s: &[char], i: usize) -> Option<usize> {
    if !hex(s[i]) || !boundary(s, i) {
        return None;
    }
    let mut at = i;
    for (part, len) in [8, 4, 4, 4, 12].into_iter().enumerate() {
        if part > 0 {
            if !is(s, at, '-') {
                return None;
            }
            at += 1;
        }
        if s.get(at..at + len).is_none_or(|h| !h.iter().all(|&c| hex(c))) {
            return None;
        }
        at += len;
    }
    boundary(s, at).then_some(at)
}

fn ip(s: &[char], i: usize) -> Option<usize> {
    if !s[i].is_ascii_digit() || !boundary(s, i) {
        return None;
    }
    let mut at = i;
    for part in 0..4 {
        if part > 0 {
            if !is(s, at, '.') {
                return None;
            }
            at += 1;
        }
        let end = run(s, at, |c| c.is_ascii_digit());
        if end == at || end - at > 3 {
            return None;
        }
        at = end;
    }
    if is(s, at, ':') {
        let port = run(s, at + 1, |c| c.is_ascii_digit());
        if port > at + 1 && boundary(s, port) {
            return Some(port);
        }
    }
    boundary(s, at).then_some(at)
}

fn prefixed_hex(s: &[char], i: usize) -> Option<usize> {
    if !(s[i] == '0' && matches!(s.get(i + 1), Some('x' | 'X')) && boundary(s, i)) {
        return None;
    }
    let end = run(s, i + 2, hex);
    (end > i + 2 && boundary(s, end)).then_some(end)
}

fn bare_hex(s: &[char], i: usize) -> Option<usize> {
    if !hex(s[i]) || !boundary(s, i) {
        return None;
    }
    let end = run(s, i, hex);
    let found = &s[i..end];
    (found.len() >= 8 && found.iter().any(char::is_ascii_digit) && found.iter().any(char::is_ascii_alphabetic) && boundary(s, end)).then_some(end)
}

fn dashed_id(s: &[char], i: usize) -> Option<usize> {
    if !s[i].is_ascii_alphabetic() || !boundary(s, i) {
        return None;
    }
    let mut at = i;
    loop {
        let end = run(s, at, |c| c.is_ascii_alphabetic());
        if end == at || !(is(s, end, '-') || is(s, end, '_')) {
            break;
        }
        at = end + 1;
    }
    if at == i || !s.get(at).is_some_and(char::is_ascii_digit) {
        return None;
    }
    let end = run(s, at + 1, |c| word(c) || c == '-');
    (at + 1..=end).rev().find(|&e| boundary(s, e))
}

fn quantity(s: &[char], i: usize) -> Option<usize> {
    let digit = |c: char| c.is_ascii_digit();
    let start = if matches!(s[i], '-' | '+') { i + 1 } else { i };
    if !s.get(start).is_some_and(char::is_ascii_digit) || !boundary(s, start) {
        return None;
    }
    let mut ends = vec![run(s, start, digit)];
    let mut at = ends[0];
    while matches!(s.get(at), Some('.' | ',' | ':')) && s.get(at + 1).is_some_and(char::is_ascii_digit) {
        at = run(s, at + 1, digit);
        ends.push(at);
    }
    ends.iter().rev().find_map(|&end| {
        let suffix = run(s, end, |c| c.is_ascii_alphabetic() || c == '%').min(end + 3);
        (end..=suffix).rev().find(|&e| boundary(s, e))
    })
}

/// `maskMessage`.
fn mask_message(msg: &str) -> Result<String, LogPatternsError> {
    let mut s: Vec<char> = units(msg, MASKED)?.chars().collect();
    mask(&mut s, "<str>", double_quoted);
    mask(&mut s, "<str>", single_quoted);
    mask(&mut s, "<url>", url);
    mask(&mut s, "<path>", windows_path);
    mask(&mut s, "<path>", unix_path);
    mask(&mut s, "<id>", uuid);
    mask(&mut s, "<ip>", ip);
    mask(&mut s, "<hex>", prefixed_hex);
    mask(&mut s, "<hex>", bare_hex);
    mask(&mut s, "<id>", dashed_id);
    mask(&mut s, "<num>", quantity);
    let mut out = String::with_capacity(s.len());
    for part in s.split(|&c| space(c)).filter(|p| !p.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.extend(part);
    }
    Ok(out)
}

/// Every message's shape, in order. Masking is most of the work, so it is shared by a few threads.
fn mask_all(entries: &[Entry], until: Instant) -> Result<Vec<String>, LogPatternsError> {
    let part = |chunk: &[Entry]| {
        let mask = |(i, e): (usize, &Entry)| if i % 1024 == 0 && Instant::now() > until { Err(Unsure) } else { mask_message(&e.msg) };
        chunk.iter().enumerate().map(mask).collect::<Result<Vec<String>, _>>()
    };
    thread::scope(|scope| {
        let chunks = entries.chunks(entries.len().div_ceil(THREADS).max(1));
        let running: Vec<_> = chunks.map(|chunk| scope.spawn(move || part(chunk))).collect();
        let mut out = Vec::with_capacity(entries.len());
        for thread in running {
            out.extend(thread.join().map_err(|_| Unsure)??);
        }
        Ok(out)
    })
}

struct Cluster {
    words: Vec<String>,
    level: usize,
    cat: Option<String>,
    count: usize,
    times: Vec<f64>,
    sample: String,
    sample_line: usize,
    lines: VecDeque<usize>,
}

fn similarity(a: &[String], b: &[&str]) -> f64 {
    let same = a.iter().zip(b).filter(|(x, y)| x == y || *x == "<*>" || **y == "<*>").count();
    same as f64 / a.len() as f64
}

/// The patterns of the request's log as the JSON answer (`groupPatterns` over `parseLog`).
pub fn read_patterns(request: &LogPatternsRequest, until: Instant) -> Result<String, LogPatternsError> {
    let (text, truncated) = read_tail(request)?;
    let mut entries = parse_log(&text, until)?;
    drop(text);
    // The level filter, with `carriedTimes` for `since`.
    let mut carried = None;
    let mut times = Vec::with_capacity(entries.len());
    entries.retain(|e| {
        carried = e.t.or(carried);
        let keep = request.levels[e.level] && request.since.is_none_or(|since| carried.unwrap_or(-1.0) >= since);
        if keep {
            times.push(carried);
        }
        keep
    });
    let total_entries = entries.len();

    let mut clusters: Vec<Cluster> = Vec::new();
    // Each group's clusters, and the groups in the order first seen (the order ties keep).
    let mut groups: HashMap<(usize, Option<String>, usize), usize> = HashMap::new();
    let mut members: Vec<Vec<usize>> = Vec::new();
    let entries: Vec<Entry> = entries.into();
    let masked = mask_all(&entries, until)?;
    for (i, (e, masked)) in entries.into_iter().zip(masked).enumerate() {
        if i % 4096 == 0 && Instant::now() > until {
            return Err(Unsure);
        }
        let words: Vec<&str> = masked.split(' ').collect();
        let group = *groups.entry((e.level, e.cat.clone(), words.len())).or_insert_with(|| {
            members.push(Vec::new());
            members.len() - 1
        });
        let mut best = None;
        let mut best_similarity = 0.0;
        for &c in &members[group] {
            let alike = similarity(&clusters[c].words, &words);
            if alike > best_similarity {
                (best, best_similarity) = (Some(c), alike);
            }
        }
        let need = if words.len() <= 2 { 1.0 } else { MERGE_SIMILARITY };
        let at = match best.filter(|_| best_similarity >= need) {
            Some(at) => {
                for (kept, w) in clusters[at].words.iter_mut().zip(&words) {
                    if kept != w {
                        *kept = "<*>".to_string();
                    }
                }
                at
            }
            None => {
                if clusters.len() >= MAX_PATTERNS {
                    continue;
                }
                clusters.push(Cluster { words: words.iter().map(|w| w.to_string()).collect(), level: e.level, cat: e.cat.clone(), count: 0, times: Vec::new(), sample: String::new(), sample_line: 0, lines: VecDeque::new() });
                members[group].push(clusters.len() - 1);
                clusters.len() - 1
            }
        };
        let c = &mut clusters[at];
        c.count += 1;
        c.times.extend(times[i]);
        c.sample = e.msg;
        c.sample_line = e.n;
        c.lines.push_back(e.n);
        if c.lines.len() > LINES_KEPT {
            c.lines.pop_front();
        }
    }

    let lo = times.iter().flatten().copied().fold(f64::INFINITY, f64::min);
    let hi = times.iter().flatten().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = (hi - lo).max(1.0);
    let mut order: Vec<usize> = members.into_iter().flatten().collect();
    order.sort_by_key(|&c| (std::cmp::Reverse(clusters[c].count), clusters[c].level));
    let patterns: Vec<String> = order.into_iter().map(|c| pattern_json(&request.source, &clusters[c], lo, span)).collect();
    Ok(format!("{{\"total\":{total_entries},\"truncated\":{truncated},\"patterns\":[{}]}}", patterns.join(",")))
}

fn pattern_json(source: &str, c: &Cluster, lo: f64, span: f64) -> String {
    let template = c.words.join(" ");
    let cat = c.cat.as_deref().unwrap_or("");
    let level = LEVELS[c.level];
    let digest = sha1(format!("{source}\0{level}\0{cat}\0{template}").as_bytes());
    let id: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    let mut trend = [0usize; BUCKETS];
    for t in &c.times {
        trend[(((t - lo) / span) * BUCKETS as f64).floor().clamp(0.0, (BUCKETS - 1) as f64) as usize] += 1;
    }
    let timed = !c.times.is_empty();
    let tail: usize = trend[BUCKETS - 3..].iter().sum();
    let rising = timed && c.count >= 4 && tail as f64 > (c.count * 3) as f64 / BUCKETS as f64 * 2.0;
    let first = c.times.iter().copied().fold(f64::INFINITY, f64::min);
    let last = c.times.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let (first, last, slice) = if timed { (first, last, span / BUCKETS as f64) } else { (0.0, 0.0, 0.0) };
    let list = |values: &mut dyn Iterator<Item = &usize>| values.map(usize::to_string).collect::<Vec<_>>().join(",");
    format!(
        "{{\"id\":\"{id}\",\"template\":{},\"level\":\"{level}\",\"cat\":{},\"count\":{},\"first\":{first},\"last\":{last},\"sliceMs\":{slice},\"rising\":{rising},\"sample\":{},\"sampleLine\":{},\"trend\":\"{}\",\"lines\":\"{}\"}}",
        json_string(&template),
        json_string(cat),
        c.count,
        json_string(&c.sample),
        c.sample_line,
        if timed { list(&mut trend.iter()) } else { String::new() },
        list(&mut c.lines.iter()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_like_the_app() {
        let masked = |s: &str| mask_message(s).unwrap();
        assert_eq!(masked("took 12ms for \"a b\" at 10.0.0.1:80  "), "took <num> for <str> at <ip>");
        assert_eq!(masked("GET http://x.io/a?b=1 ../src/a/b.ts C:\\tmp\\x 0xFF deadbeef12"), "GET <url> <path> <path> <hex> <hex>");
        assert_eq!(masked("req-42 task_7a 3f2b8c1e-1111-2222-3333-444455556666 v2 -5 50%"), "<id> <id> <id> v2 <num> <num>%");
    }

    #[test]
    fn times_need_a_zone() {
        assert_eq!(iso_line("2026-01-01T00:00:01.5Z x").unwrap(), Some((1_767_225_601_500.0, "x")));
        assert_eq!(iso_line("[2026-01-01 02:00:00+02:00] x").unwrap(), Some((1_767_225_600_000.0, "x")));
        assert_eq!(iso_line("2026-01-01 00:00:00 x"), Err(Unsure));
        assert_eq!(iso_line("plain"), Ok(None));
    }

    #[test]
    fn levels_and_frames() {
        assert_eq!(guess_level("NullReferenceException here"), ERROR);
        assert_eq!(guess_level("0 errors, deprecated call"), WARNING);
        assert!(continuation("UnityEngine.Debug:Log (object)"));
        assert!(continuation("Foo () (at Assets/x.cs:12)"));
        assert!(!continuation("plain words"));
    }

    /// The answer for the fixture log. The app's test (kesherd-log-patterns.test.ts) checks that this same answer
    /// is what its own parser and grouping make of the log.
    #[test]
    fn answers_the_fixture_as_the_app_would() {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/log-patterns.log");
        let request = LogPatternsRequest { file, source: "kesher-main".into(), levels: [true; 4], since: None };
        let body = read_patterns(&request, Instant::now() + MAX_TIME).unwrap();
        assert_eq!(body, include_str!("../tests/fixtures/log-patterns.json").trim_end());
    }
}
