//! The loop's message text helpers (session.ts): the language notes, the date line, what makes two failures the same,
//! the questions of `ask_user`, the gate model's view and the line counts of a change.

use std::collections::HashMap;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, Role, ToolSpec};
use super::js::{found, head, js_space, pattern, trim};
use crate::json::Value;

const CHAT_CONTEXT_LANGUAGE: &str = "Reply in the language of the user's message that comes after this block, not in the language of this block.";

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `/```[\s\S]*?```/g` to a space.
fn without_fences(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("```") {
        let Some(close) = rest[open + 3..].find("```") else { break };
        out.push_str(&rest[..open]);
        out.push(' ');
        rest = &rest[open + 3 + close + 3..];
    }
    out + rest
}

/// `/`[^`\n]*`/g` to a space.
fn without_inline_code(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(open) = rest.find('`') {
        let after = &rest[open + 1..];
        match after.find(['`', '\n']) {
            Some(end) if after[end..].starts_with('`') => {
                out.push_str(&rest[..open]);
                out.push(' ');
                rest = &after[end + 1..];
            }
            _ => {
                out.push_str(&rest[..=open]);
                rest = after;
            }
        }
    }
    out + rest
}

/// `/https?:\/\/\S+/g` to a space.
fn without_addresses(text: &str) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let scheme = ["http://", "https://"].iter().find(|s| rest.starts_with(**s)).map(|s| s.len());
        if let Some(n) = scheme.filter(|n| rest[*n..].chars().next().is_some_and(|c| !js_space(c))) {
            out.push(' ');
            at += n + rest[n..].find(js_space).unwrap_or(rest.len() - n);
        } else {
            let c = rest.chars().next().unwrap_or_default();
            out.push(c);
            at += c.len_utf8();
        }
    }
    out
}

/// Replaces each maximal run of `part` characters that `drop` picks by one space.
fn without_runs(text: &str, part: fn(char) -> bool, drop: fn(&str) -> bool) -> String {
    let mut out = String::new();
    let mut run = String::new();
    for c in text.chars().map(Some).chain([None]) {
        match c {
            Some(c) if part(c) => run.push(c),
            _ => {
                if !run.is_empty() {
                    out.push_str(if drop(&run) { " " } else { &run });
                    run.clear();
                }
                out.extend(c);
            }
        }
    }
    out
}

/// The line at the end of the chat-context block: the generic rule, naming the message's language when it is clear.
pub fn chat_context_language(message: &str) -> String {
    let text = without_addresses(&without_inline_code(&without_fences(&without_notes(message))));
    let text = without_runs(&text, |c| word(c) || matches!(c, '.' | '-' | '\\' | '/'), |run| run.contains(['\\', '/']));
    let text = without_runs(&text, word, |run| run.as_bytes().windows(2).any(|w| w[0].is_ascii_lowercase() && (w[1].is_ascii_uppercase() || w[1] == b'_')));
    let hebrew = text.chars().filter(|c| ('\u{590}'..='\u{5ff}').contains(c)).count();
    let latin = text.chars().filter(char::is_ascii_alphabetic).count();
    if hebrew == 0 && latin >= 8 {
        format!("{CHAT_CONTEXT_LANGUAGE} The user's message below is in English: reply in English.")
    } else if hebrew >= 4 && latin <= hebrew {
        format!("{CHAT_CONTEXT_LANGUAGE} The user's message below is in Hebrew: reply in Hebrew. Code, file names, commands and tool arguments stay as they are (English); only your explanations are in Hebrew.")
    } else {
        CHAT_CONTEXT_LANGUAGE.to_string()
    }
}

/// Where a paragraph ends: the next empty line, or the end. A note must be one line, so `None` when more lines follow it.
fn line_paragraph(text: &str) -> Option<usize> {
    match text.find('\n') {
        None => Some(text.len()),
        Some(n) => text[n..].starts_with("\n\n").then_some(n),
    }
}

/// A user turn without KesherAI's one-line notes (the date before it, the reminders after it).
pub fn without_notes(text: &str) -> String {
    let mut text = text;
    if text.starts_with("[KesherAI] Now: ") {
        if let Some(n) = text.find('\n').filter(|n| text[*n..].starts_with("\n\n")) {
            text = &text[n + 2..];
        }
    }
    const NOTE: &str = "\n\n[KesherAI]";
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(NOTE) {
        let after = &rest[at + NOTE.len()..];
        match line_paragraph(after) {
            Some(end) => {
                out.push_str(&rest[..at]);
                rest = &after[end..];
            }
            None => {
                out.push_str(&rest[..at + 1]);
                rest = &rest[at + 1..];
            }
        }
    }
    out + rest
}

/// A user turn with its date line moved from the end to the start.
pub fn date_first(content: &str) -> String {
    for (at, _) in content.match_indices("\n\n[KesherAI] Now: ") {
        let line = &content[at + 2..];
        if let Some(end) = line_paragraph(line) {
            return format!("{}\n\n{}{}", &line[..end], &content[..at], &line[end..]);
        }
    }
    content.to_string()
}

/// The date line, from the local date and time (the caller applies the time zone; std has no zone data).
pub fn today_line(weekday: &str, year: i32, month: u32, day: u32, hour: u32, minute: u32, zone: &str) -> String {
    format!("[KesherAI] Now: {weekday}, {year}-{month:02}-{day:02} {hour:02}:{minute:02} ({zone}).")
}

/// The language of a message by its script, when it is not a Latin-script one.
pub fn script_language(text: &str) -> Option<&'static str> {
    static SCRIPTS: OnceLock<Vec<(RegexMatcher, &'static str)>> = OnceLock::new();
    let scripts = SCRIPTS.get_or_init(|| {
        [
            (r"\p{Hebrew}", "Hebrew"),
            (r"\p{Arabic}", "Arabic"),
            (r"\p{Cyrillic}", "Russian (or the Cyrillic-script language they use)"),
            (r"\p{Greek}", "Greek"),
            (r"\p{Hangul}", "Korean"),
            (r"[\p{Hiragana}\p{Katakana}]", "Japanese"),
            (r"\p{Han}", "Chinese"),
            (r"\p{Devanagari}", "Hindi"),
            (r"\p{Thai}", "Thai"),
        ]
        .map(|(source, name)| (pattern(source, false), name))
        .into()
    });
    // Code (fenced or inline) and [bracketed] parts do not count.
    let without = without_fences(text).replace("``", "");
    let mut letters = String::new();
    let mut rest = without.as_str();
    while let Some(open) = rest.find(['`', '[']) {
        let closer = if rest[open..].starts_with('`') { '`' } else { ']' };
        match rest[open + 1..].find(closer) {
            Some(end) => {
                letters.push_str(&rest[..open]);
                rest = &rest[open + 1 + end + 1..];
            }
            None => {
                letters.push_str(&rest[..=open]);
                rest = &rest[open + 1..];
            }
        }
    }
    letters.push_str(rest);
    let others: Vec<String> = letters.chars().filter(|c| !c.is_ascii()).map(String::from).collect();
    scripts.iter().find(|(m, _)| others.iter().filter(|c| found(m, c)).take(3).count() == 3).map(|(_, name)| *name)
}

/// The line for the instructions, or nothing for English and other Latin-script text.
pub fn language_note(text: &str) -> String {
    script_language(text).map_or_else(String::new, |name| format!("The user writes in {name}: write everything you say to them in {name} (code, commands, file names and tool arguments stay as they are)."))
}

/// The reminder at the end of each tool result and user turn.
pub fn language_reminder(language: &str) -> String {
    let short = match language.find(" (") {
        Some(at) if language.ends_with(')') => &language[..at],
        _ => language,
    };
    format!("[KesherAI] Reply to the user in {short}.")
}

/// Copies of the messages with the reminder at the end of every tool result and user message.
pub fn with_language_reminder(messages: &[AgentMessage], language: &str) -> Vec<AgentMessage> {
    let line = language_reminder(language);
    let mut out = messages.to_vec();
    for m in out.iter_mut().filter(|m| matches!(m.role, Role::Tool | Role::User)) {
        m.content = format!("{}\n\n{line}", m.content);
    }
    out
}

/// `.replace(/(["'`]).*?\1/g, "…")`.
fn without_quoted(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(open) = rest.find(['"', '\'', '`']) {
        let quote = &rest[open..open + 1];
        match rest[open + 1..].find(quote) {
            Some(end) => {
                out.push_str(&rest[..open]);
                out.push('…');
                rest = &rest[open + 2 + end..];
            }
            None => {
                out.push_str(&rest[..=open]);
                rest = &rest[open + 1..];
            }
        }
    }
    out + rest
}

fn digits(b: &[u8], from: usize) -> usize {
    b[from.min(b.len())..].iter().take_while(|c| c.is_ascii_digit()).count()
}

/// The length of `\(\d+,\d+\)|:\d+(:\d+)?` at the start, or 0.
fn position(b: &[u8]) -> usize {
    match b.first() {
        Some(b'(') => {
            let a = digits(b, 1);
            let c = digits(b, a + 2);
            if a > 0 && b.get(a + 1) == Some(&b',') && c > 0 && b.get(a + 2 + c) == Some(&b')') {
                a + c + 3
            } else {
                0
            }
        }
        Some(b':') if digits(b, 1) > 0 => {
            let n = 1 + digits(b, 1);
            let more = if b.get(n) == Some(&b':') { digits(b, n + 1) } else { 0 };
            n + if more > 0 { more + 1 } else { 0 }
        }
        _ => 0,
    }
}

/// What makes two tool results "the same failure": the tool and the first line that reads as an error, smoothed.
pub fn failure_key(tool: &str, output: &str) -> Option<String> {
    static ERROR: OnceLock<RegexMatcher> = OnceLock::new();
    let error = ERROR.get_or_init(|| pattern(r"{B}(error|failed|failure|cannot|could not|not found|no such|exception|denied|exit code [1-9]|exited with [1-9]|traceback){B}", true));
    let line = output.split('\n').map(trim).find(|l| !l.is_empty() && found(error, l))?;
    let line = without_quoted(line);
    let mut kept = String::new();
    let mut at = 0;
    while at < line.len() {
        let skip = position(&line.as_bytes()[at..]);
        if skip > 0 {
            at += skip;
            continue;
        }
        let c = line[at..].chars().next().unwrap_or_default();
        kept.push(c);
        at += c.len_utf8();
    }
    let mut norm = String::new();
    for c in kept.chars() {
        if !c.is_ascii_digit() {
            norm.push(c);
        } else if !norm.ends_with('\u{0}') {
            norm.push('\u{0}');
        }
    }
    Some(format!("{tool}|{}", head(&norm.replace('\u{0}', "#"), 160)))
}

/// A trimmed, cut string member, or "".
fn short(value: Option<&Value>, max: usize) -> String {
    value.and_then(Value::as_str).map_or_else(String::new, |s| head(trim(s), max).to_string())
}

/// The questions of an `ask_user` call, checked: 1 to 4, each with a question and 2 to 4 options.
pub fn ask_items(x: &Value) -> Vec<Value> {
    let Value::Arr(items) = x else { return Vec::new() };
    let member = |key: &str, value: Value| (key.to_string(), value);
    let one = |q: &Value| {
        let question = short(q.get("question"), 400);
        let raw: &[Value] = match q.get("options") {
            Some(Value::Arr(a)) => a,
            _ => &[],
        };
        let options: Vec<Value> = raw
            .iter()
            .filter_map(|v| {
                let (label, description) = match v {
                    Value::Str(_) => (short(Some(v), 120), String::new()),
                    _ => (short(v.get("label"), 120), short(v.get("description"), 200)),
                };
                if label.is_empty() {
                    return None;
                }
                let mut option = vec![member("label", Value::text(label))];
                if !description.is_empty() {
                    option.push(member("description", Value::text(description)));
                }
                Some(Value::Obj(option))
            })
            .take(4)
            .collect();
        if question.is_empty() || options.is_empty() {
            return None;
        }
        let mut out = Vec::new();
        let header = short(q.get("header"), 24);
        if !header.is_empty() {
            out.push(member("header", Value::text(header)));
        }
        out.push(member("question", Value::text(question)));
        out.push(member("options", Value::Arr(options)));
        if q.get("multiSelect") == Some(&Value::Bool(true)) {
            out.push(member("multiSelect", Value::Bool(true)));
        }
        Some(Value::Obj(out))
    };
    items.iter().filter_map(one).take(4).collect()
}

/// The user messages of history the gate's model sees.
const GATE_HISTORY_TURNS: usize = 3;

/// The system turn and the messages from the third-last user message on.
pub fn gate_view(messages: &[AgentMessage]) -> Vec<AgentMessage> {
    let users: Vec<usize> = messages.iter().enumerate().filter(|(_, m)| m.role == Role::User).map(|(i, _)| i).collect();
    let from = if users.len() > GATE_HISTORY_TURNS { users[users.len() - GATE_HISTORY_TURNS] } else { 0 };
    messages[..from].iter().filter(|m| m.role == Role::System).chain(&messages[from..]).cloned().collect()
}

/// Tool specs sorted by name, in JavaScript's string order.
pub fn sort_specs(specs: &[ToolSpec]) -> Vec<ToolSpec> {
    let mut out = specs.to_vec();
    out.sort_by(|a, b| a.name.encode_utf16().cmp(b.name.encode_utf16()));
    out
}

/// Lines added and removed between two texts (each line counted as many times as it appears).
pub fn line_delta(before: &str, after: &str) -> (usize, usize) {
    fn lines(t: &str) -> Vec<&str> {
        if t.is_empty() {
            return Vec::new();
        }
        let t = t.strip_suffix('\n').map_or(t, |s| s.strip_suffix('\r').unwrap_or(s));
        let mut all: Vec<&str> = t.split('\n').collect();
        let last = all.len() - 1;
        for line in &mut all[..last] {
            *line = line.strip_suffix('\r').unwrap_or(line);
        }
        all
    }
    let mut count: HashMap<&str, usize> = HashMap::new();
    for line in lines(before) {
        *count.entry(line).or_default() += 1;
    }
    let mut added = 0;
    for line in lines(after) {
        match count.get_mut(line) {
            Some(n) if *n > 0 => *n -= 1,
            _ => added += 1,
        }
    }
    (added, count.values().sum())
}
