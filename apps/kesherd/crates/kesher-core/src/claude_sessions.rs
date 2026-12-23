//! `/v1/claude-sessions`: Claude Code's newest session files (`<dir>/projects/<project>/<session>.jsonl`) with each
//! one's title and folder, for the list of sessions that can be continued in KesherAI. The same rules as the TypeScript
//! it stands in for (`findClaudeSessions` and `sessionToChat` in packages/core/src/claude-code-import.ts), which stays
//! as the fallback and still does the import itself: change both together. Read-only, and it never follows a link: what
//! it cannot read the way the TypeScript would (a link, a value of an unexpected kind, very deep JSON) gets an error,
//! and the TypeScript reads the files.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::json::{Bad, Json};
use crate::protocol::{error_body, json_string, Request};
use crate::sessions_usage::{names, UsageError};

/// Files larger than this are left out.
const MAX_BYTES: u64 = 60 * 1024 * 1024;
/// Files read at once.
const THREADS: usize = 4;
/// How long one read may take; the caller then reads by itself.
const MAX_TIME: Duration = Duration::from_secs(10);
/// The most UTF-16 units of a title taken from the first message.
const TITLE_UNITS: usize = 80;

/// What to read, checked.
#[derive(Debug, PartialEq)]
pub struct ClaudeSessionsRequest {
    /// Claude Code's folder, a full path.
    pub dir: PathBuf,
    /// The newest files looked at, 1 to 200.
    pub limit: usize,
}

impl ClaudeSessionsRequest {
    /// Reads `dir` and `limit` from the query string; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let dir = req.query_value("dir").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("dir must be a full path")?;
        let limit = req.query_value("limit").and_then(|s| s.parse().ok()).filter(|n| (1..=200).contains(n)).ok_or("limit must be 1 to 200")?;
        Ok(ClaudeSessionsRequest { dir, limit })
    }
}

/// One session that has something to continue.
#[derive(Debug, PartialEq)]
struct Listed {
    project: String,
    name: String,
    /// Empty when the file names none and the user said nothing.
    title: String,
    /// The last folder the file names, else empty.
    cwd: String,
    size: u64,
    /// When it was last changed, ms since 1970.
    mtime: u128,
}

/// The status and body that answer a read.
pub fn claude_sessions_reply(request: &ClaudeSessionsRequest) -> (u16, String) {
    match list_sessions(request, Instant::now() + MAX_TIME) {
        Ok(sessions) => (200, list_json(&sessions)),
        Err(UsageError::Unsupported) => (503, error_body("a session file needs the app to read it")),
        Err(UsageError::TooSlow) => (503, error_body("reading the sessions took too long")),
    }
}

fn list_json(sessions: &[Listed]) -> String {
    let items: Vec<String> = sessions
        .iter()
        .map(|s| {
            format!(
                "{{\"project\":{},\"name\":{},\"title\":{},\"cwd\":{},\"size\":{},\"mtime\":{}}}",
                json_string(&s.project),
                json_string(&s.name),
                json_string(&s.title),
                json_string(&s.cwd),
                s.size,
                s.mtime
            )
        })
        .collect();
    format!("{{\"sessions\":[{}]}}", items.join(","))
}

struct Found {
    path: PathBuf,
    project: String,
    name: String,
    size: u64,
    modified: Duration,
}

fn list_sessions(request: &ClaudeSessionsRequest, deadline: Instant) -> Result<Vec<Listed>, UsageError> {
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
            if meta.is_file() {
                let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
                found.push(Found { path, project: project.clone(), name, size: meta.len(), modified });
            }
        }
    }
    found.sort_by_key(|f| std::cmp::Reverse(f.modified));
    found.truncate(request.limit);
    let next = AtomicUsize::new(0);
    let work = || -> Result<Vec<(usize, Listed)>, UsageError> {
        let mut done = Vec::new();
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let Some(file) = found.get(i) else { return Ok(done) };
            if Instant::now() > deadline {
                return Err(UsageError::TooSlow);
            }
            if file.size > MAX_BYTES {
                continue;
            }
            let Some((title, cwd)) = title_and_folder(&fs::read(&file.path).unwrap_or_default())? else { continue };
            done.push((i, Listed { project: file.project.clone(), name: file.name.clone(), title, cwd, size: file.size, mtime: file.modified.as_millis() }));
        }
    };
    let mut all = thread::scope(|scope| {
        let workers: Vec<_> = (0..THREADS.min(found.len())).map(|_| scope.spawn(work)).collect();
        let mut all = Vec::new();
        for w in workers {
            all.extend(w.join().unwrap_or(Err(UsageError::Unsupported))?);
        }
        Ok::<_, UsageError>(all)
    })?;
    all.sort_by_key(|(i, _)| *i);
    Ok(all.into_iter().map(|(_, s)| s).collect())
}

/// A JSON value, as far as the rules look into it.
#[derive(Default)]
enum Value<'a> {
    /// Absent or `null`.
    #[default]
    Nullish,
    Text(Cow<'a, str>),
    Bool(bool),
    Number(f64),
    /// An object or an array.
    Other,
}

impl<'a> Value<'a> {
    fn read(json: &mut Json<'a>) -> Result<Self, Bad> {
        Ok(match json.peek() {
            Some(b'"') => Value::Text(json.string()?),
            Some(b'-' | b'0'..=b'9') => Value::Number(json.number()?),
            first => {
                json.skip()?;
                match first {
                    Some(b't') => Value::Bool(true),
                    Some(b'f') => Value::Bool(false),
                    Some(b'n') => Value::Nullish,
                    _ => Value::Other,
                }
            }
        })
    }

    /// As JavaScript's `if`.
    fn truthy(&self) -> bool {
        match self {
            Value::Nullish => false,
            Value::Text(t) => !t.is_empty(),
            Value::Bool(b) => *b,
            Value::Number(n) => *n != 0.0,
            Value::Other => true,
        }
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            Value::Text(t) => Some(t),
            _ => None,
        }
    }

    /// The id of a line: a text with something in it, or none. Another truthy value is left to the TypeScript.
    fn id(self) -> Result<Option<Cow<'a, str>>, UsageError> {
        match self {
            Value::Text(t) => Ok((!t.is_empty()).then_some(t)),
            other if other.truthy() => Err(UsageError::Unsupported),
            _ => Ok(None),
        }
    }
}

/// The keys of one line that are used.
#[derive(Default)]
struct Record<'a> {
    kind: Value<'a>,
    uuid: Value<'a>,
    parent: Value<'a>,
    sidechain: Value<'a>,
    cwd: Value<'a>,
    ai_title: Value<'a>,
    title: Value<'a>,
    summary: Value<'a>,
    /// Whether `message` is truthy.
    message: bool,
    /// Where `message.content` starts in the line.
    content: Option<usize>,
}

/// A line that the chain of messages may pass through.
struct Line<'a> {
    text: &'a [u8],
    uuid: Option<Cow<'a, str>>,
    parent: Option<Cow<'a, str>>,
    /// Whether it is the user's, when it is a message of the chat itself (not a subagent's).
    user: Option<bool>,
    content: Option<usize>,
}

/// Turns the result of one read into the line's: not JSON leaves the line out.
fn checked<T>(read: Result<T, Bad>) -> Result<Option<T>, UsageError> {
    match read {
        Ok(value) => Ok(Some(value)),
        Err(Bad::Syntax) => Ok(None),
        Err(Bad::Depth) => Err(UsageError::Unsupported),
    }
}

/// One line as a JSON object; `None` when it is not one.
fn parse_line(line: &[u8]) -> Result<Option<Record<'_>>, UsageError> {
    let mut json = Json { b: line, at: 0, depth: 0 };
    let mut record = Record::default();
    let parsed = json.object(&mut |json, key| {
        let field = match key {
            "type" => &mut record.kind,
            "uuid" => &mut record.uuid,
            "parentUuid" => &mut record.parent,
            "isSidechain" => &mut record.sidechain,
            "cwd" => &mut record.cwd,
            "aiTitle" => &mut record.ai_title,
            "title" => &mut record.title,
            "summary" => &mut record.summary,
            "message" => {
                record.content = None;
                if json.peek() != Some(b'{') {
                    record.message = Value::read(json)?.truthy();
                    return Ok(());
                }
                record.message = true;
                return json.object(&mut |json, key| {
                    if key == "content" {
                        json.peek();
                        record.content = Some(json.at);
                    }
                    json.skip()
                });
            }
            _ => return json.skip(),
        };
        *field = Value::read(json)?;
        Ok(())
    });
    checked(parsed.and_then(|()| if json.peek().is_none() { Ok(()) } else { Err(Bad::Syntax) })).map(|ok| ok.map(|()| record))
}

/// White space as JavaScript's `trim` and `\s` have it.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

/// What the chat of the file would hold, as far as the list needs it.
#[derive(Default)]
struct Talk {
    /// Anything at all.
    any: bool,
    /// The user's first words, up to the first answer.
    first: String,
    /// The first words are complete.
    done: bool,
}

impl Talk {
    fn add(&mut self, user: bool, text: &str) {
        let text = text.trim_matches(is_space);
        if text.is_empty() {
            return;
        }
        self.any = true;
        if !user {
            self.done |= !self.first.is_empty();
        } else if !self.done {
            if !self.first.is_empty() {
                self.first.push('\n');
            }
            self.first.push_str(text);
        }
    }
}

/// Whether the user's text is one of Claude Code's own wrappers.
fn is_wrapper(text: &str, tags: &[&str]) -> bool {
    text.trim_start_matches(is_space).strip_prefix('<').is_some_and(|rest| tags.iter().any(|t| rest.starts_with(t)))
}

/// Adds what one message's content puts in the chat.
fn read_content<'a>(json: &mut Json<'a>, user: bool, talk: &mut Talk) -> Result<(), UsageError> {
    match json.peek() {
        Some(b'"') => {
            let Some(text) = checked(json.string())? else { return Ok(()) };
            if !(user && is_wrapper(&text, &["command-", "local-command", "system-reminder"])) {
                talk.add(user, &text);
            }
            return Ok(());
        }
        Some(b'[') => {}
        _ => return Ok(()),
    }
    json.at += 1;
    if json.eat(b']') {
        return Ok(());
    }
    loop {
        match json.peek() {
            Some(b'{') => read_block(json, user, talk)?,
            // The TypeScript cannot read a `null` block.
            Some(b'n') => return Err(UsageError::Unsupported),
            _ => {
                if checked(json.skip())?.is_none() {
                    return Ok(());
                }
            }
        }
        if !json.eat(b',') {
            return Ok(());
        }
    }
}

fn read_block<'a>(json: &mut Json<'a>, user: bool, talk: &mut Talk) -> Result<(), UsageError> {
    let [mut kind, mut text, mut name, mut error]: [Value<'a>; 4] = Default::default();
    let mut null_input = false;
    let read = json.object(&mut |json, key| {
        let field = match key {
            "type" => &mut kind,
            "text" => &mut text,
            "name" => &mut name,
            "is_error" => &mut error,
            "input" => {
                null_input = json.peek() == Some(b'n');
                return json.skip();
            }
            _ => return json.skip(),
        };
        *field = Value::read(json)?;
        Ok(())
    });
    if checked(read)?.is_none() {
        return Ok(());
    }
    match kind.as_str() {
        Some("text") if text.truthy() => {
            let text = text.as_str().ok_or(UsageError::Unsupported)?;
            if !(user && is_wrapper(text, &["system-reminder", "command-"])) {
                talk.add(user, text);
            }
        }
        Some("tool_use") if name.truthy() => {
            if null_input {
                return Err(UsageError::Unsupported);
            }
            talk.add(false, "(tool)");
        }
        Some("tool_result") if error.truthy() => talk.add(false, "(that step failed)"),
        _ => {}
    }
    Ok(())
}

/// The title and folder of one file's text; `None` when there is nothing to continue.
fn title_and_folder(file: &[u8]) -> Result<Option<(String, String)>, UsageError> {
    let mut lines: Vec<Line> = Vec::new();
    let mut by_id: HashMap<Cow<str>, usize> = HashMap::new();
    let mut last = None;
    let mut title = None;
    let mut cwd = None;
    for text in file.split(|&b| b == b'\n') {
        let Some(record) = parse_line(text)? else { continue };
        if let Value::Text(folder) = record.cwd {
            cwd = Some(folder);
        }
        let kind = record.kind.as_str();
        let named = match kind {
            Some("ai-title") if matches!(record.ai_title, Value::Nullish) => record.title.as_str(),
            Some("ai-title") => record.ai_title.as_str(),
            Some("summary") => record.summary.as_str(),
            _ => None,
        };
        if let Some(named) = named.map(|t| t.trim_matches(is_space)).filter(|t| !t.is_empty()) {
            title = Some(named.to_string());
        }
        let message = matches!(kind, Some("user" | "assistant")) && !record.sidechain.truthy() && record.message;
        let user = message.then_some(kind == Some("user"));
        let uuid = record.uuid.id()?;
        if uuid.is_none() && user.is_none() {
            continue;
        }
        let parent = record.parent.id()?;
        if let Some(id) = &uuid {
            by_id.insert(id.clone(), lines.len());
        }
        if user.is_some() {
            last = Some(lines.len());
        }
        lines.push(Line { text, uuid, parent, user, content: record.content });
    }
    // The newest branch: from the last message back to the start.
    let mut chain = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut at = last;
    while let Some(line) = at.map(|i| &lines[i]) {
        if line.uuid.as_deref().is_some_and(|id| !seen.insert(id)) {
            break;
        }
        chain.push(line);
        at = line.parent.as_deref().and_then(|p| by_id.get(p).copied());
    }
    let mut talk = Talk::default();
    for line in chain.iter().rev() {
        if talk.done {
            break;
        }
        if let (Some(user), Some(content)) = (line.user, line.content) {
            read_content(&mut Json { b: line.text, at: content, depth: 0 }, user, &mut talk)?;
        }
    }
    if !talk.any {
        return Ok(None);
    }
    let title = title.unwrap_or_else(|| short_title(&talk.first));
    Ok(Some((title, cwd.map(Cow::into_owned).unwrap_or_default())))
}

/// White space runs as one space, cut to [`TITLE_UNITS`] (never in the middle of a character).
fn short_title(text: &str) -> String {
    let mut out = String::new();
    let mut units = 0;
    let mut spaced = false;
    for c in text.chars() {
        let space = is_space(c);
        if space && spaced {
            continue;
        }
        spaced = space;
        let c = if space { ' ' } else { c };
        units += c.len_utf16();
        if units > TITLE_UNITS {
            break;
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(lines: &[&str]) -> Option<(String, String)> {
        title_and_folder(lines.join("\n").as_bytes()).unwrap()
    }

    fn some(title: &str, cwd: &str) -> Option<(String, String)> {
        Some((title.to_string(), cwd.to_string()))
    }

    #[test]
    fn takes_the_title_from_the_newest_branch() {
        let wrapper = r#"{"type":"user","uuid":"w","message":{"content":" <command-name>x</command-name>"}}"#;
        let first = r#"{"type":"user","uuid":"a","parentUuid":"w","cwd":"/old","message":{"content":[{"type":"text","text":"<system-reminder>no"},{"type":"text","text":" fix  the\n bug "}]}}"#;
        let more = r#"{"type":"user","uuid":"b","parentUuid":"a","message":{"content":"now"}}"#;
        let dropped = r#"{"type":"user","uuid":"x","message":{"content":"left behind"}}"#;
        let answer = r#"{"type":"assistant","uuid":"c","parentUuid":"b","cwd":"/work","message":{"content":[{"type":"tool_use","name":"Read","input":{}}]}}"#;
        let after = r#"{"type":"user","uuid":"d","parentUuid":"c","message":{"content":"thanks"}}"#;
        let side = r#"{"type":"user","uuid":"s","isSidechain":true,"message":{"content":"subagent"}}"#;
        assert_eq!(read(&[wrapper, first, more, dropped, answer, after, side, "cut off"]), some("fix the bug now", "/work"));
        let named = r#"{"type":"ai-title","aiTitle":" My session "}"#;
        assert_eq!(read(&[first, named]), some("My session", "/old"));
        assert_eq!(read(&[first, r#"{"type":"summary","summary":"Sum"}"#]), some("Sum", "/old"));
        assert_eq!(read(&[answer]), some("", "/work"), "only tools: no words of the user");
        assert_eq!(read(&[side, wrapper, named]), None);
        // A loop of parents ends.
        let a = r#"{"type":"user","uuid":"a","parentUuid":"b","message":{"content":"one"}}"#;
        let b = r#"{"type":"user","uuid":"b","parentUuid":"a","message":{"content":"two"}}"#;
        assert_eq!(read(&[a, b]), some("one two", ""));
        assert_eq!(short_title(&"\u{1f600}".repeat(50)).chars().count(), 40);
    }

    #[test]
    fn leaves_the_odd_ones_to_the_app() {
        for odd in [r#"{"type":"user","message":{"content":[null]}}"#, r#"{"type":"user","uuid":5,"message":{"content":"x"}}"#] {
            assert_eq!(title_and_folder(odd.as_bytes()), Err(UsageError::Unsupported), "{odd}");
        }
    }

    #[test]
    fn lists_a_claude_folder() {
        let dir = std::env::temp_dir().join(format!("kesherd-claude-sessions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("projects/-p-a")).unwrap();
        let line = r#"{"type":"user","cwd":"/work/a","message":{"content":"hello"}}"#;
        fs::write(dir.join("projects/-p-a/s.jsonl"), line).unwrap();
        fs::write(dir.join("projects/-p-a/empty.jsonl"), "").unwrap();
        fs::write(dir.join("projects/-p-a/notes.txt"), line).unwrap();
        let request = ClaudeSessionsRequest { dir: dir.clone(), limit: 40 };
        let listed = list_sessions(&request, Instant::now() + MAX_TIME).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0].project.as_str(), listed[0].name.as_str(), listed[0].title.as_str(), listed[0].size), ("-p-a", "s.jsonl", "hello", line.len() as u64));
        let missing = ClaudeSessionsRequest { dir: dir.join("none"), limit: 1 };
        assert_eq!(claude_sessions_reply(&missing), (200, r#"{"sessions":[]}"#.to_string()));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("projects/-p-a"), dir.join("projects/-p-link")).unwrap();
            assert_eq!(claude_sessions_reply(&request).0, 503);
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
