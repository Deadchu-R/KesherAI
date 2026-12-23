//! `/v1/sessions-usage`: the token counts of Claude Code's session files (`<dir>/projects/<project>/<session>.jsonl`).
//! The same rules as the TypeScript it stands in for (`readSessionsUsage` and `sumSession` in
//! packages/core/src/claude-sessions-usage.ts), which stays as the fallback: change both together. It answers counts,
//! each session's entrypoint and folder, and the project folder's name, never a prompt or an answer. Read-only, and it
//! never follows a link: what it cannot read the way the TypeScript would (a link, a date in another form, very deep
//! JSON) gets an error, and the TypeScript reads the files.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::protocol::{error_body, json_string, Request};

/// The most session files read, the newest first.
const MAX_FILES: usize = 300;
/// The most bytes read of one file (its end).
const FILE_BYTES: u64 = 16 * 1024 * 1024;
/// The most bytes read in all.
const TOTAL_BYTES: u64 = 96 * 1024 * 1024;
/// Files read at once.
const THREADS: usize = 4;
/// The deepest JSON read.
const MAX_DEPTH: usize = 128;
/// How long one read may take; the caller then reads by itself.
const MAX_TIME: Duration = Duration::from_secs(10);

/// What to read, checked.
#[derive(Debug, PartialEq)]
pub struct SessionsUsageRequest {
    /// Claude Code's folder, a full path.
    pub dir: PathBuf,
    /// Files and records older than this (ms since 1970) are left out.
    pub since: u64,
}

impl SessionsUsageRequest {
    /// Reads `dir` and `since` from the query string; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let dir = req.query_value("dir").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("dir must be a full path")?;
        let since = req.query_value("since").and_then(|s| s.parse().ok()).ok_or("since must be a time in milliseconds")?;
        Ok(SessionsUsageRequest { dir, since })
    }
}

/// What one session file adds up to.
#[derive(Debug, Default, PartialEq)]
pub struct Session {
    /// The name of its project folder.
    pub project: String,
    /// Input, output and cache-writing tokens.
    pub tokens: f64,
    /// Tokens read from the cache.
    pub cache_read: f64,
    /// The first entrypoint the file names, else empty.
    pub entrypoint: String,
    /// The first folder the file names, else empty.
    pub cwd: String,
}

/// Why a read gave no answer.
#[derive(Debug, PartialEq)]
pub enum UsageError {
    /// Something the TypeScript would read otherwise.
    Unsupported,
    /// It ran past its deadline.
    TooSlow,
}

/// The status and body that answer a read.
pub fn sessions_usage_reply(request: &SessionsUsageRequest) -> (u16, String) {
    match read_sessions(request, Instant::now() + MAX_TIME) {
        Ok((sessions, capped)) => (200, usage_json(&sessions, capped)),
        Err(UsageError::Unsupported) => (503, error_body("a session file needs the app to read it")),
        Err(UsageError::TooSlow) => (503, error_body("reading the sessions took too long")),
    }
}

fn usage_json(sessions: &[Session], capped: bool) -> String {
    let items: Vec<String> = sessions
        .iter()
        .map(|s| {
            format!(
                "{{\"project\":{},\"tokens\":{},\"cacheRead\":{},\"entrypoint\":{},\"cwd\":{}}}",
                json_string(&s.project),
                s.tokens,
                s.cache_read,
                json_string(&s.entrypoint),
                json_string(&s.cwd)
            )
        })
        .collect();
    format!("{{\"capped\":{capped},\"sessions\":[{}]}}", items.join(","))
}

struct Found {
    path: PathBuf,
    project: String,
    size: u64,
    modified: Duration,
}

/// The names in `dir`, in byte order (as Node lists them); none when it cannot be read.
pub(crate) fn names(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(list) = fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<_> = list.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e.path())).collect();
    out.sort();
    out
}

/// The session files changed since `since`, the newest first.
fn find(request: &SessionsUsageRequest) -> Result<Vec<Found>, UsageError> {
    let since = Duration::from_millis(request.since);
    let mut found = Vec::new();
    for (project, folder) in names(&request.dir.join("projects")) {
        if fs::symlink_metadata(&folder).is_ok_and(|m| m.is_symlink()) {
            return Err(UsageError::Unsupported);
        }
        for (name, path) in names(&folder) {
            if !name.ends_with(".jsonl") {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if meta.is_symlink() {
                return Err(UsageError::Unsupported);
            }
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
            if meta.is_file() && modified >= since {
                found.push(Found { path, project: project.clone(), size: meta.len(), modified });
            }
        }
    }
    found.sort_by_key(|f| std::cmp::Reverse(f.modified));
    Ok(found)
}

/// The last `len` bytes of a file; empty when it cannot be read.
fn tail(path: &Path, size: u64, len: u64) -> Vec<u8> {
    let read = || -> std::io::Result<Vec<u8>> {
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(size - len))?;
        let mut out = Vec::with_capacity(len as usize);
        file.take(len).read_to_end(&mut out)?;
        Ok(out)
    };
    read().unwrap_or_default()
}

/// The sessions with any tokens, the newest first, and whether a limit cut the read.
fn read_sessions(request: &SessionsUsageRequest, deadline: Instant) -> Result<(Vec<Session>, bool), UsageError> {
    let mut found = find(request)?;
    let mut capped = found.len() > MAX_FILES;
    found.truncate(MAX_FILES);
    // How much of each file is read is settled first, so the files can be read in any order.
    let mut budget = TOTAL_BYTES;
    let mut plan = Vec::new();
    for f in &found {
        if budget == 0 {
            capped = true;
            break;
        }
        capped |= f.size > FILE_BYTES;
        plan.push((f, f.size.min(FILE_BYTES).min(budget)));
        budget = budget.saturating_sub(f.size.min(FILE_BYTES));
    }
    let next = AtomicUsize::new(0);
    let since = request.since as f64;
    let work = || -> Result<Vec<(usize, Session)>, UsageError> {
        let mut done = Vec::new();
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let Some(&(file, len)) = plan.get(i) else { return Ok(done) };
            if Instant::now() > deadline {
                return Err(UsageError::TooSlow);
            }
            let mut session = sum_session(&tail(&file.path, file.size, len), since)?;
            if session.tokens != 0.0 || session.cache_read != 0.0 {
                session.project.clone_from(&file.project);
                done.push((i, session));
            }
        }
    };
    let mut all = thread::scope(|scope| {
        let workers: Vec<_> = (0..THREADS.min(plan.len())).map(|_| scope.spawn(work)).collect();
        let mut all = Vec::new();
        for w in workers {
            all.extend(w.join().unwrap_or(Err(UsageError::Unsupported))?);
        }
        Ok::<_, UsageError>(all)
    })?;
    all.sort_by_key(|(i, _)| *i);
    Ok((all.into_iter().map(|(_, s)| s).collect(), capped))
}

/// Sums the usage of the assistant records of one file's text (a message that is written twice counts once).
fn sum_session(text: &[u8], since: f64) -> Result<Session, UsageError> {
    let mut seen: HashMap<String, (f64, f64)> = HashMap::new();
    let mut anonymous = Vec::new();
    let mut session = Session::default();
    for line in text.split(|&b| b == b'\n') {
        if line.first() != Some(&b'{') {
            continue;
        }
        let Some(record) = parse_record(line)? else { continue };
        if session.entrypoint.is_empty() {
            session.entrypoint = record.entrypoint.unwrap_or_default().into_owned();
        }
        if session.cwd.is_empty() {
            session.cwd = record.cwd.unwrap_or_default().into_owned();
        }
        let Some(usage) = record.message.usage else { continue };
        if record.kind.as_deref() != Some("assistant") {
            continue;
        }
        if let Some(at) = record.timestamp {
            if parse_time(&at)?.is_some_and(|at| at < since) {
                continue;
            }
        }
        let counts = (usage[0] + usage[1] + usage[2], usage[3]);
        match record.message.id {
            Some(id) => {
                seen.insert(id.into_owned(), counts);
            }
            None => anonymous.push(counts),
        }
    }
    for (tokens, cache_read) in seen.into_values().chain(anonymous) {
        session.tokens += tokens;
        session.cache_read += cache_read;
    }
    Ok(session)
}

/// The time of an ISO 8601 stamp with a zone (`2026-12-22T10:00:00.000Z`), in ms; `None` for text that no reader takes
/// for a date. Other forms are left to the TypeScript.
fn parse_time(text: &str) -> Result<Option<f64>, UsageError> {
    if !text.bytes().any(|b| b.is_ascii_digit()) {
        return Ok(None);
    }
    iso_ms(text.as_bytes()).map(Some).ok_or(UsageError::Unsupported)
}

pub(crate) fn iso_ms(t: &[u8]) -> Option<f64> {
    let number = |from: usize, len: usize| -> Option<i64> {
        t.get(from..from + len)?.iter().try_fold(0, |n, &b| b.is_ascii_digit().then(|| n * 10 + i64::from(b - b'0')))
    };
    let is = |at: usize, b: u8| t.get(at) == Some(&b);
    if !(is(4, b'-') && is(7, b'-') && is(10, b'T') && is(13, b':') && is(16, b':')) {
        return None;
    }
    let (year, month, day) = (number(0, 4)?, number(5, 2)?, number(8, 2)?);
    let (hour, minute, second) = (number(11, 2)?, number(14, 2)?, number(17, 2)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let mut at = 19;
    let mut millis = 0;
    if is(at, b'.') {
        at += 1;
        let digits = t[at..].iter().take_while(|b| b.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        millis = number(at, digits.min(3))? * [100, 10, 1][digits.min(3) - 1];
        at += digits;
    }
    let offset = match t.get(at..)? {
        [b'Z'] => 0,
        [sign @ (b'+' | b'-'), _, _, b':', _, _] => {
            let minutes = number(at + 1, 2)? * 60 + number(at + 4, 2)?;
            if *sign == b'+' {
                minutes
            } else {
                -minutes
            }
        }
        _ => return None,
    };
    // Days since 1970-01-01 of a date in the Gregorian calendar, with March as the first month.
    let y = year - i64::from(month <= 2);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = y.div_euclid(400) * 146_097 + y.rem_euclid(400) * 365 + y.rem_euclid(400) / 4 - y.rem_euclid(400) / 100 + day_of_year - 719_468;
    Some(((((days * 24 + hour) * 60 + minute - offset) * 60 + second) * 1000 + millis) as f64)
}

/// The keys of one line that are used.
#[derive(Default)]
struct Record<'a> {
    kind: Option<Cow<'a, str>>,
    timestamp: Option<Cow<'a, str>>,
    entrypoint: Option<Cow<'a, str>>,
    cwd: Option<Cow<'a, str>>,
    message: Message<'a>,
}

#[derive(Default)]
struct Message<'a> {
    id: Option<Cow<'a, str>>,
    /// Input, output, cache-writing and cache-read tokens, when `usage` is there (and not empty, as JavaScript has it).
    usage: Option<[f64; 4]>,
}

const COUNTS: [&str; 4] = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];

/// Why a line could not be read.
pub(crate) enum Bad {
    /// Not JSON: the line is left out.
    Syntax,
    /// Deeper than this reader goes.
    Depth,
}

/// One line as JSON; `None` when it is not JSON.
fn parse_record(line: &[u8]) -> Result<Option<Record<'_>>, UsageError> {
    let mut json = Json { b: line, at: 0, depth: 0 };
    let mut record = Record::default();
    let parsed = json.object(&mut |json, key| {
        match key {
            "type" => record.kind = json.text()?,
            "timestamp" => record.timestamp = json.text()?,
            "entrypoint" => record.entrypoint = json.text()?,
            "cwd" => record.cwd = json.text()?,
            "message" => record.message = json.message()?,
            _ => json.skip()?,
        }
        Ok(())
    });
    match parsed.and_then(|()| if json.peek().is_none() { Ok(()) } else { Err(Bad::Syntax) }) {
        Ok(()) => Ok(Some(record)),
        Err(Bad::Syntax) => Ok(None),
        Err(Bad::Depth) => Err(UsageError::Unsupported),
    }
}

/// Reads one JSON value at a time, checking all of it (a line that JavaScript's `JSON.parse` refuses is refused here),
/// and copies only the text that is asked for.
pub(crate) struct Json<'a> {
    pub(crate) b: &'a [u8],
    pub(crate) at: usize,
    pub(crate) depth: usize,
}

pub(crate) type Member<'f, 'a> = dyn FnMut(&mut Json<'a>, &str) -> Result<(), Bad> + 'f;

impl<'a> Json<'a> {
    /// The next byte that is not white space.
    pub(crate) fn peek(&mut self) -> Option<u8> {
        while matches!(self.b.get(self.at), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.at += 1;
        }
        self.b.get(self.at).copied()
    }

    pub(crate) fn eat(&mut self, byte: u8) -> bool {
        let there = self.peek() == Some(byte);
        self.at += usize::from(there);
        there
    }

    pub(crate) fn expect(&mut self, byte: u8) -> Result<(), Bad> {
        self.eat(byte).then_some(()).ok_or(Bad::Syntax)
    }

    /// Passes a string and says where its content is and whether it holds escapes.
    fn raw_string(&mut self) -> Result<(&'a [u8], bool), Bad> {
        self.expect(b'"')?;
        let b = self.b;
        let start = self.at;
        let mut escaped = false;
        loop {
            // Most of a session file is long plain text: find its end without looking at each byte twice.
            let rest = &b[self.at..];
            let plain = rest.iter().position(|&c| c == b'"' || c == b'\\' || c < 0x20).ok_or(Bad::Syntax)?;
            self.at += plain + 1;
            match rest[plain] {
                b'"' => return Ok((&b[start..self.at - 1], escaped)),
                b'\\' => {
                    escaped = true;
                    match b.get(self.at) {
                        Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => self.at += 1,
                        Some(b'u') if b.get(self.at + 1..self.at + 5).is_some_and(|h| h.iter().all(u8::is_ascii_hexdigit)) => self.at += 5,
                        _ => return Err(Bad::Syntax),
                    }
                }
                _ => return Err(Bad::Syntax),
            }
        }
    }

    pub(crate) fn string(&mut self) -> Result<Cow<'a, str>, Bad> {
        let (raw, escaped) = self.raw_string()?;
        Ok(if escaped { Cow::Owned(unescape(raw)) } else { String::from_utf8_lossy(raw) })
    }

    /// The members of an object, each handed to `member`, which reads the value.
    pub(crate) fn object(&mut self, member: &mut Member<'_, 'a>) -> Result<(), Bad> {
        self.expect(b'{')?;
        self.enter()?;
        if !self.eat(b'}') {
            loop {
                let key = self.string()?;
                self.expect(b':')?;
                member(self, &key)?;
                if !self.eat(b',') {
                    self.expect(b'}')?;
                    break;
                }
            }
        }
        self.depth -= 1;
        Ok(())
    }

    pub(crate) fn enter(&mut self) -> Result<(), Bad> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Bad::Depth);
        }
        Ok(())
    }

    /// The items of an array, each read by `item`.
    pub(crate) fn array(&mut self, item: &mut dyn FnMut(&mut Json<'a>) -> Result<(), Bad>) -> Result<(), Bad> {
        self.expect(b'[')?;
        self.enter()?;
        if !self.eat(b']') {
            loop {
                item(self)?;
                if !self.eat(b',') {
                    self.expect(b']')?;
                    break;
                }
            }
        }
        self.depth -= 1;
        Ok(())
    }

    /// Passes any value.
    pub(crate) fn skip(&mut self) -> Result<(), Bad> {
        match self.peek() {
            Some(b'"') => self.raw_string().map(|_| ()),
            Some(b'{') => self.object(&mut |json, _| json.skip()),
            Some(b'[') => self.array(&mut |json| json.skip()),
            Some(b't') => self.word(b"true"),
            Some(b'f') => self.word(b"false"),
            Some(b'n') => self.word(b"null"),
            _ => self.number().map(|_| ()),
        }
    }

    fn word(&mut self, word: &[u8]) -> Result<(), Bad> {
        if !self.b[self.at..].starts_with(word) {
            return Err(Bad::Syntax);
        }
        self.at += word.len();
        Ok(())
    }

    fn digits(&mut self) -> Result<(), Bad> {
        let n = self.b[self.at..].iter().take_while(|b| b.is_ascii_digit()).count();
        self.at += n;
        (n > 0).then_some(()).ok_or(Bad::Syntax)
    }

    pub(crate) fn number(&mut self) -> Result<f64, Bad> {
        self.peek();
        let start = self.at;
        let is = |json: &Json, any: &[u8]| json.b.get(json.at).is_some_and(|b| any.contains(b));
        self.at += usize::from(is(self, b"-"));
        if is(self, b"0") {
            self.at += 1;
        } else {
            self.digits()?;
        }
        if is(self, b".") {
            self.at += 1;
            self.digits()?;
        }
        if is(self, b"eE") {
            self.at += 1;
            self.at += usize::from(is(self, b"+-"));
            self.digits()?;
        }
        std::str::from_utf8(&self.b[start..self.at]).ok().and_then(|s| s.parse().ok()).ok_or(Bad::Syntax)
    }

    /// The value when it is a string.
    pub(crate) fn text(&mut self) -> Result<Option<Cow<'a, str>>, Bad> {
        if self.peek() == Some(b'"') {
            return self.string().map(Some);
        }
        self.skip()?;
        Ok(None)
    }

    fn message(&mut self) -> Result<Message<'a>, Bad> {
        let mut message = Message::default();
        if self.peek() != Some(b'{') {
            self.skip()?;
            return Ok(message);
        }
        self.object(&mut |json, key| {
            match key {
                "id" => message.id = json.text()?,
                "usage" => message.usage = json.usage()?,
                _ => json.skip()?,
            }
            Ok(())
        })?;
        Ok(message)
    }

    fn usage(&mut self) -> Result<Option<[f64; 4]>, Bad> {
        let mut counts = [0.0; 4];
        match self.peek() {
            Some(b'{') => self.object(&mut |json, key| {
                let Some(i) = COUNTS.iter().position(|c| *c == key) else { return json.skip() };
                counts[i] = 0.0;
                if matches!(json.peek(), Some(b'-' | b'0'..=b'9')) {
                    let n = json.number()?;
                    if n.is_finite() && n > 0.0 {
                        counts[i] = n.floor();
                    }
                } else {
                    json.skip()?;
                }
                Ok(())
            })?,
            Some(b'n' | b'f') => return self.skip().map(|()| None),
            Some(b'"') => return self.string().map(|s| (!s.is_empty()).then_some(counts)),
            Some(b'-' | b'0'..=b'9') => return self.number().map(|n| (n != 0.0).then_some(counts)),
            _ => self.skip()?,
        }
        Ok(Some(counts))
    }
}

/// The text of a string's content, whose escapes were checked. Half a surrogate pair becomes U+FFFD.
fn unescape(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len());
    let mut units: Vec<u16> = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        let plain = if c != '\\' {
            c
        } else {
            match chars.next() {
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    units.push(u16::from_str_radix(&hex, 16).unwrap_or(0xfffd));
                    continue;
                }
                Some('b') => '\u{8}',
                Some('f') => '\u{c}',
                Some('n') => '\n',
                Some('r') => '\r',
                Some('t') => '\t',
                Some(other) => other,
                None => break,
            }
        };
        out.extend(char::decode_utf16(units.drain(..)).map(|u| u.unwrap_or('\u{fffd}')));
        out.push(plain);
    }
    out.extend(char::decode_utf16(units.drain(..)).map(|u| u.unwrap_or('\u{fffd}')));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sum(lines: &[&str], since: f64) -> Session {
        sum_session(lines.join("\n").as_bytes(), since).unwrap()
    }

    #[test]
    fn sums_assistant_records_once_each() {
        let rec = r#"{"type":"assistant","entrypoint":"cli","cwd":"C:\\p\\\u05e9","timestamp":"2026-12-22T10:00:00.000Z","message":{"id":"m1","content":[{"text":"a \"b\"","n":[1.5e3,-0,true,null]}],"usage":{"input_tokens":1,"output_tokens":2.9,"cache_creation_input_tokens":3,"cache_read_input_tokens":4,"other":{}}}}"#;
        let anonymous = r#"{"type":"assistant","message":{"usage":{"input_tokens":10,"output_tokens":-5,"cache_read_input_tokens":"7"}}}"#;
        let s = sum(&[r#"cut off"}"#, rec, rec, anonymous, anonymous, r#"{"type":"user","entrypoint":"other","message":{"usage":{"input_tokens":99}}}"#], 0.0);
        assert_eq!((s.tokens, s.cache_read), (26.0, 4.0));
        assert_eq!((s.entrypoint.as_str(), s.cwd.as_str()), ("cli", "C:\\p\\\u{5e9}"));
        assert_eq!(sum(&[rec], 1_900_000_000_000.0).tokens, 0.0, "older than since");
    }

    #[test]
    fn leaves_out_what_is_not_json() {
        let good = r#"{"type":"assistant","message":{"usage":{"input_tokens":1}}}"#;
        for bad in [&good[..good.len() - 1], "{\"a\":01}", "{\"a\":1,}", "{\"a\":\"\t\"}", "{\"a\":\"\\x\"}", "{\"a\":tru}", "{\"a\" 1}"] {
            assert_eq!(sum(&[bad], 0.0).tokens, 0.0, "{bad}");
        }
        assert_eq!(sum(&[&format!("{good} x")], 0.0).tokens, 0.0);
        assert_eq!(sum(&[&format!("{good}\r")], 0.0).tokens, 1.0);
        for empty in ["null", "false", "0", "\"\""] {
            assert!(parse_record(format!("{{\"message\":{{\"usage\":{empty}}}}}").as_bytes()).unwrap().unwrap().message.usage.is_none(), "{empty}");
        }
        let deep = format!("{{\"a\":{}{}}}", "[".repeat(200), "]".repeat(200));
        assert_eq!(sum_session(deep.as_bytes(), 0.0), Err(UsageError::Unsupported));
    }

    #[test]
    fn reads_times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Ok(Some(0.0)));
        assert_eq!(parse_time("2026-12-22T10:00:00.5Z"), Ok(Some(1_797_933_600_500.0)));
        assert_eq!(parse_time("2024-03-01T02:00:00.123456+02:00"), Ok(Some(1_709_251_200_123.0)));
        assert_eq!(parse_time("yesterday"), Ok(None));
        assert_eq!(parse_time("22 December 2026"), Err(UsageError::Unsupported));
        assert_eq!(parse_time("2026-12-22T10:00:00"), Err(UsageError::Unsupported), "no zone: local time");
    }

    #[test]
    fn reads_a_claude_folder() {
        let dir = std::env::temp_dir().join(format!("kesherd-sessions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("projects/-p-a")).unwrap();
        let line = r#"{"type":"assistant","cwd":"/work/a","message":{"id":"m","usage":{"input_tokens":5}}}"#;
        fs::write(dir.join("projects/-p-a/s.jsonl"), line).unwrap();
        fs::write(dir.join("projects/-p-a/empty.jsonl"), "").unwrap();
        fs::write(dir.join("projects/-p-a/notes.txt"), line).unwrap();
        let request = SessionsUsageRequest { dir: dir.clone(), since: 0 };
        assert_eq!(
            sessions_usage_reply(&request),
            (200, r#"{"capped":false,"sessions":[{"project":"-p-a","tokens":5,"cacheRead":0,"entrypoint":"","cwd":"/work/a"}]}"#.to_string())
        );
        let later = SessionsUsageRequest { dir: dir.clone(), since: u64::MAX / 2 };
        assert_eq!(sessions_usage_reply(&later).1, r#"{"capped":false,"sessions":[]}"#);
        let missing = SessionsUsageRequest { dir: dir.join("none"), since: 0 };
        assert_eq!(sessions_usage_reply(&missing).1, r#"{"capped":false,"sessions":[]}"#);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("projects/-p-a"), dir.join("projects/-p-link")).unwrap();
            assert_eq!(sessions_usage_reply(&request).0, 503);
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
